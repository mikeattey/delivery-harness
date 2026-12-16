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
