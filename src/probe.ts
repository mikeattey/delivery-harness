// Probe every configured model provider once, individually (no failover), before spending a real run.
//   npm run probe
// Checks: (A) a plain reply, (B) a tool call, (C) a second turn that sends the tool result back
// (the step where Gemini's function calling broke in Week 1). Reports latency, truncation and tokens.
// Keys are never printed.
import { pathToFileURL } from "node:url";
import { parseProviders } from "./llm.js";

type P = ReturnType<typeof parseProviders>[number];
export type Step = { ok: boolean; ms: number; note: string };
export type ProbeResult = { name: string; model: string; plain: Step; toolCall: Step; roundTrip: Step };

const MAX_TOKENS = Number(process.env.LLM_MAX_TOKENS ?? 1024);
const SLOW_MS = 20_000;
const TOOL = { type: "function", function: { name: "get_refund_limit", description: "Returns the refund approval limit for an order, in US cents.", parameters: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] } } };

async function post(p: P, body: object, timeoutMs: number) {
  const t0 = Date.now();
  const res = await fetch(`${p.base}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({ model: p.model, temperature: p.temperature, max_tokens: MAX_TOKENS, ...body }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const ms = Date.now() - t0;
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${text.slice(0, 200).replaceAll(p.key, "[key]")}`), { ms });
  return { json: JSON.parse(text), ms };
}

const flags = (j: any, ms: number) => {
  const out: string[] = [];
  if (j.choices?.[0]?.finish_reason === "length") out.push("TRUNCATED at max_tokens (raise LLM_MAX_TOKENS)");
  if (ms > SLOW_MS) out.push(`slow (${Math.round(ms / 1000)} s; deliveries have 60 s)`);
  const u = j.usage; if (u) out.push(`tokens in/out ${u.prompt_tokens ?? "?"}/${u.completion_tokens ?? "?"}`);
  return out.join("; ");
};

export async function probeProvider(p: P, timeoutMs = 30_000): Promise<ProbeResult> {
  const fail = (e: any): Step => ({ ok: false, ms: e.ms ?? 0, note: String(e.message ?? e).replaceAll(p.key, "[key]") });
  const skipped: Step = { ok: false, ms: 0, note: "skipped (earlier step failed)" };
  const r: ProbeResult = { name: p.name, model: p.model, plain: skipped, toolCall: skipped, roundTrip: skipped };

  try {
    const { json, ms } = await post(p, { messages: [{ role: "user", content: "Reply with the single word: ok" }] }, timeoutMs);
    const text = String(json.choices?.[0]?.message?.content ?? "").trim();
    r.plain = { ok: text.length > 0, ms, note: text ? `replied "${text.slice(0, 20)}"; ${flags(json, ms)}` : `empty reply; ${flags(json, ms)}` };
  } catch (e) { r.plain = fail(e); return r; }

  const messages: any[] = [{ role: "user", content: "What is the refund limit for order O-17? Use the tool." }];
  let assistant: any;
  try {
    const { json, ms } = await post(p, { messages, tools: [TOOL] }, timeoutMs);
    assistant = json.choices?.[0]?.message;
    const call = assistant?.tool_calls?.[0];
    let args: any; try { args = JSON.parse(call?.function?.arguments ?? ""); } catch { /* reported below */ }
    r.toolCall = call?.function?.name === "get_refund_limit" && args?.order_id
      ? { ok: true, ms, note: `called ${call.function.name}(${JSON.stringify(args)}); ${flags(json, ms)}` }
      : { ok: false, ms, note: `no valid tool call (got ${call ? JSON.stringify(call).slice(0, 120) : "plain text"}); ${flags(json, ms)}` };
  } catch (e) { r.toolCall = fail(e); return r; }
  if (!r.toolCall.ok) return r;

  try {
    messages.push(assistant, { role: "tool", tool_call_id: assistant.tool_calls[0].id, content: JSON.stringify({ limit_cents: 25000 }) });
    const { json, ms } = await post(p, { messages, tools: [TOOL] }, timeoutMs);
    const text = String(json.choices?.[0]?.message?.content ?? "");
    const mentions = /250|25,?000/.test(text);
    r.roundTrip = { ok: text.length > 0, ms, note: `${mentions ? "answer used the tool result" : "answered, but did not mention the limit"}; ${flags(json, ms)}` };
  } catch (e) { r.roundTrip = fail(e); }
  return r;
}

async function main() {
  const providers = parseProviders(process.env);
  if (!providers.length) { console.error("No provider configured. Fill LLM_1_* (and LLM_2_*) in .env, see .env.example."); process.exit(2); }
  let bad = 0;
  for (const p of providers) {
    console.log(`\n${p.name}  (${p.model})`);
    const r = await probeProvider(p);
    for (const [label, s] of [["plain reply", r.plain], ["tool call", r.toolCall], ["tool result round-trip", r.roundTrip]] as const) {
      console.log(`  ${s.ok ? "PASS" : "FAIL"}  ${label.padEnd(24)} ${String(s.ms).padStart(6)} ms  ${s.note}`);
    }
    if (!(r.plain.ok && r.toolCall.ok && r.roundTrip.ok)) bad++;
  }
  console.log(bad ? `\n${bad} of ${providers.length} provider(s) failed. Do not rely on them until fixed.` : `\nAll ${providers.length} provider(s) passed.`);
  process.exit(bad ? 1 : 0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
