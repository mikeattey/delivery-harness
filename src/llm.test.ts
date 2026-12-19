import { test } from "node:test";
import assert from "node:assert/strict";
const { startFakeLlm, finalJson } = await import("./fakeLlm.js");
const { chat, newSession, parseProviders } = await import("./llm.js");

const ok = (t: string) => ({ message: finalJson("handled", t) });
const use = (...urls: string[]) => {
  for (const k of Object.keys(process.env)) if (k.startsWith("LLM_")) delete process.env[k];
  urls.forEach((u, i) => { process.env[`LLM_${i + 1}_NAME`] = `p${i + 1}`; process.env[`LLM_${i + 1}_BASE_URL`] = u; process.env[`LLM_${i + 1}_API_KEY`] = "k"; process.env[`LLM_${i + 1}_MODEL`] = "m"; });
};
const ask = (s = newSession(), ms = 20000) => chat({ messages: [{ role: "user", content: "x" }], tools: [], deadlineMs: Date.now() + ms, label: "t", session: s });

test("parseProviders: numbered config, legacy fallback", () => {
  assert.equal(parseProviders({ LLM_API_KEY: "k", LLM_MODEL: "m" }).length, 1);
  assert.deepEqual(parseProviders({ LLM_1_BASE_URL: "u", LLM_1_API_KEY: "k", LLM_1_MODEL: "m", LLM_2_BASE_URL: "v", LLM_2_API_KEY: "k", LLM_2_MODEL: "n" }).map(p => p.base), ["u", "v"]);
});

test("429 on the first provider fails over to the second, which then stays pinned", async () => {
  const a = await startFakeLlm([{ status: 429 }]), b = await startFakeLlm([ok("b1"), ok("b2")]);
  use(a.url, b.url);
  const s = newSession();
  assert.match(String((await ask(s)).content), /b1/);
  assert.match(String((await ask(s)).content), /b2/);
  assert.equal(a.requests.length, 1); // still cooling down, not retried
  a.stop(); b.stop();
});

test("401 disables a provider; a later call does not touch it", async () => {
  const a = await startFakeLlm([{ status: 401 }]), b = await startFakeLlm([ok("b1"), ok("b2")]);
  use(a.url, b.url);
  await ask(); await ask();
  assert.equal(a.requests.length, 1);
  a.stop(); b.stop();
});

test("400 skips the provider for this call only", async () => {
  const a = await startFakeLlm([{ status: 400 }]), b = await startFakeLlm([ok("b1")]);
  use(a.url, b.url);
  assert.match(String((await ask()).content), /b1/);
  a.stop(); b.stop();
});

test("every provider cooling down: waits for the soonest, then succeeds", async () => {
  const a = await startFakeLlm([{ status: 429, retryAfter: 1 }, ok("a-again")]), b = await startFakeLlm([{ status: 429, retryAfter: 2 }]);
  use(a.url, b.url);
  const t0 = Date.now();
  assert.match(String((await ask()).content), /a-again/);
  assert.ok(Date.now() - t0 >= 900);
  a.stop(); b.stop();
});

test("all providers fail and no time to wait: throws a readable error", async () => {
  const a = await startFakeLlm([{ status: 500 }]), b = await startFakeLlm([{ status: 500 }]);
  use(a.url, b.url);
  await assert.rejects(ask(newSession(), 6000), /all providers busy|deadline/);
  a.stop(); b.stop();
});

test("temperature: 0 by default, left out for Anthropic's host or when set to none", async () => {
  assert.equal(parseProviders({ LLM_1_BASE_URL: "https://x/v1", LLM_1_API_KEY: "k", LLM_1_MODEL: "m" })[0].temperature, 0);
  assert.equal(parseProviders({ LLM_1_BASE_URL: "https://api.anthropic.com/v1/", LLM_1_API_KEY: "k", LLM_1_MODEL: "m" })[0].temperature, undefined);
  assert.equal(parseProviders({ LLM_1_BASE_URL: "https://x/v1", LLM_1_API_KEY: "k", LLM_1_MODEL: "m", LLM_1_TEMPERATURE: "none" })[0].temperature, undefined);
  const a = await startFakeLlm([ok("a")]);
  use(a.url); process.env.LLM_1_TEMPERATURE = "none";
  await ask();
  assert.ok(!("temperature" in a.requests[0])); // the request body carries no temperature at all
  a.stop();
});

test("out of credit (402, or Anthropic's 400 'credit balance is too low') disables the provider; later calls skip it", async () => {
  // Larkspur run 1: every ticket tried the out-of-credit provider first and lost time to it.
  const credit = '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}';
  for (const first of [{ status: 402 }, { status: 400, body: credit }]) {
    const a = await startFakeLlm([first]), b = await startFakeLlm([ok("b1"), ok("b2")]);
    use(a.url, b.url);
    await ask(); await ask();
    assert.equal(a.requests.length, 1, `status ${first.status}`);
    a.stop(); b.stop();
  }
});

test("a provider with a weekly budget stops being used once its estimated spend reaches it", async () => {
  const a = await startFakeLlm([ok("a1"), ok("a2"), ok("a3")]), b = await startFakeLlm([ok("b1")]);
  use(a.url, b.url);
  process.env.LLM_1_MODEL = `m-budget-${Date.now()}`; // a model name no earlier ledger line has
  process.env.LLM_1_PRICE_IN = "100000"; process.env.LLM_1_PRICE_OUT = "0"; process.env.LLM_1_BUDGET_USD = "1.5"; // the fake reports 10 input tokens: $1 a call
  const s = newSession();
  assert.match(String((await ask(s)).content), /a1/); // $1 spent
  assert.match(String((await ask(s)).content), /a2/); // $2 spent: over the budget
  assert.match(String((await ask(s)).content), /b1/); // the next provider takes over
  assert.equal(a.requests.length, 2);
  a.stop(); b.stop();
});

test("Claude through OpenRouter: system prompt marked cacheable, no temperature; other providers unchanged", async () => {
  const { withCache, temperatureFor, costUsd } = await import("./llm.js");
  const msgs = [{ role: "system" as const, content: "rules" }, { role: "user" as const, content: "x" }];
  const sent: any = withCache("https://openrouter.ai/api/v1", "anthropic/claude-haiku-5.5", msgs);
  assert.deepEqual(sent[0].content, [{ type: "text", text: "rules", cache_control: { type: "ephemeral" } }]);
  assert.equal(sent[1].content, "x");
  assert.equal(withCache("https://integrate.api.nvidia.com/v1", "nvidia/x", msgs), msgs);
  assert.equal(withCache("https://openrouter.ai/api/v1", "deepseek/deepseek-v3.2", msgs), msgs);
  assert.equal(temperatureFor("https://openrouter.ai/api/v1", undefined, "anthropic/claude-haiku-5.5"), undefined);
  assert.equal(temperatureFor("https://integrate.api.nvidia.com/v1", undefined, "nvidia/nemotron"), 0);
  // cached input costs a tenth: 1M prompt tokens of which 800k cached at $0.10/M in, 0 out = $0.028
  assert.equal(Number(costUsd({ prompt_tokens: 1e6, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 8e5 } }, { in: 0.1, out: 0.5 }).toFixed(4)), 0.028);
});
