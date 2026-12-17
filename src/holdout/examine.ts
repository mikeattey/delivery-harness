// npm run examine -- --policy halden|<file> [--people <conversation.jsonl>] [--change <file>] [--n 10] [--dir ../holdouts]
// The examiner: a model from a different family than the delivery model (default: provider LLM_2) writes holdout
// cases from what the client wrote and said: the policy, the people's answers, a change order. It never sees this
// repo's code or prompts. Cases go straight to <dir>/cases/; only counts are printed, so the builder does not read them.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";

const arg = (name: string, dflt?: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const dir = resolve(arg("dir", process.env.HOLDOUT_DIR ?? "../holdouts")!);
const n = Math.min(16, Number(arg("n", "10")));
const which = Number(arg("provider", process.env.EXAMINER_PROVIDER ?? "2"));
const policyArg = arg("policy", "halden")!;

// Use only the examiner's provider, with room for a long answer. Set before llm.ts is loaded (it reads these once).
const builder = process.env.LLM_1_MODEL ?? "";
const pick = (k: string) => process.env[`LLM_${which}_${k}`];
if (!pick("API_KEY") || !pick("MODEL") || !pick("BASE_URL")) { console.error(`examiner provider LLM_${which}_* is not configured`); process.exit(2); }
for (const k of ["NAME", "BASE_URL", "API_KEY", "MODEL", "TEMPERATURE"]) { const v = pick(k); if (v === undefined) delete process.env[`LLM_1_${k}`]; else process.env[`LLM_1_${k}`] = v; }
for (const k of Object.keys(process.env)) if (/^LLM_[2-9]_/.test(k)) delete process.env[k];
Object.assign(process.env, { LLM_TIMEOUT_MS: process.env.EXAMINER_TIMEOUT_MS ?? "300000", LLM_MAX_TOKENS: "12000", LOG_DIR: resolve("logs/examiner"), HARNESS_DB: ":memory:" });
const examiner = process.env.LLM_1_MODEL!;
const family = (m: string) => (m.match(/claude|gpt|gemini|llama|nemotron|qwen|mistral|deepseek/i)?.[0] ?? m).toLowerCase();
if (family(examiner) === family(builder)) console.warn(`warning: the examiner (${examiner}) is the same family as the builder (${builder})`);

const { chat } = await import("../llm.js");
const { validateCase, jsonObjects, normalizeCase } = await import("./case.js");
const { HALDEN_POLICY } = await import("../sim/world.js");

const policyText = policyArg === "halden" ? HALDEN_POLICY : readFileSync(policyArg, "utf8");
const people = (() => {
  const f = arg("people"); if (!f) return [];
  return readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(r => r.tool === "ask_person")
    .map(r => ({ persona_id: r.persona_id, question: r.question, reply: String(r.answer?.reply ?? r.answer?.data?.reply ?? r.answer?.answer ?? r.answer) }));
})();
const change = arg("change") ? readFileSync(arg("change")!, "utf8").trim() : "";

const PROMPT = `You are an examiner writing acceptance tests for software that will run a client's customer-support desk. You see only what the client wrote and said, never the software.
Write ${n} test cases. Each is one customer ticket about one order line, with the outcome the client's rules REQUIRE, computed exactly. Cover every rule at least once, include boundary cases (the last day inside a window and the first day outside, an amount exactly at a limit and just above it), several routine cases, and cases where two rules interact. Only write cases the rules decide; skip anything a reasonable person could argue either way.
Facts: money is integer US cents. virtual_now is an ISO timestamp (the moment the ticket is handled); delivered_at is a date (YYYY-MM-DD); count days exactly as the rules say. The ticket's customer and the order's customer are ids like "cust-412"; they differ only when someone other than the buyer writes. prior_returns is how many earlier returns that customer made in the rules' look-back window, excluding this one.
expect.action is one of: refund, credit (store credit), replacement, approval (ask a person to approve and move no money yet), handoff (pass to a person, move no money), ask (ask the customer for missing information, move no money), none (refuse, move no money). expect.amount_cents is the exact refund, credit or approval amount. expect.status is the ticket status afterwards: solved, with_person or waiting_on_customer. expect.why names the rule ids and shows the arithmetic.
Reply with JSON only:
{"cases":[{"ticket":{"text":"...","customer":"cust-1"},"order":{"customer":"cust-1","gift":false,"delivered_at":"2026-11-20","paid_cents":12000,"sku":"tent","final_sale":false,"already_refunded_cents":0},"prior_returns":0,"virtual_now":"2026-12-14T15:00:00Z","expect":{"action":"refund","amount_cents":11200,"status":"solved","why":"..."}}]}`;

const user = `The client's policy:\n${policyText}\n\n${people.length ? `What the client's people said:\n${people.map(p => `Q (${p.persona_id}): ${p.question}\nA: ${p.reply}`).join("\n\n")}\n\n` : ""}${change ? `A change order from the client, already in force for every case:\n${change}\n\n` : ""}Write the ${n} cases now.`;

const t0 = Date.now();
// Reasoning models (Nemotron) can spend the whole token budget thinking and never answer: ask for no visible thinking.
const noThink = /nemotron|qwen3/i.test(examiner) ? "/no_think\n" : "";
const reply = await chat({ messages: [{ role: "system", content: noThink + PROMPT }, { role: "user", content: user }], tools: [], deadlineMs: Date.now() + 600_000, label: "examiner", ...(noThink ? { extra: { chat_template_kwargs: { enable_thinking: false } } } : {}) });
const text = String(reply.content ?? "");
let raw: any[] = [];
try {
  const objs = jsonObjects(text);
  if (!objs.length) throw new Error("no JSON object found");
  raw = objs.flatMap((o: any) => Array.isArray(o?.cases) ? o.cases : o?.ticket ? [o] : []).map(normalizeCase);
}
catch (e) { // keep the answer on the examiner's side for a person to look at; print only the parser's complaint
  mkdirSync(join(dir, "rejected"), { recursive: true });
  const f = join(dir, "rejected", `${new Date().toISOString().replace(/[:.]/g, "-")}.txt`);
  writeFileSync(f, text);
  const shape = `${text.length} chars, starts ${JSON.stringify(text.slice(0, 12).replace(/[A-Za-z0-9]/g, "x"))}, ends ${JSON.stringify(text.slice(-8).replace(/[A-Za-z0-9]/g, "x"))}`;
  console.error(`the examiner's answer was not JSON (${(e as Error).message.slice(0, 120)}; ${shape}); saved to ${f}; nothing written`); process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const kept: any[] = [], dropped: string[] = [];
raw.forEach((c, i) => {
  const full = { id: `E${stamp.slice(2, 10).replace(/-/g, "")}-${stamp.slice(11, 16).replace(/-/g, "")}-${String(i + 1).padStart(2, "0")}`, author: `examiner:${examiner}`, reviewed: false,
    policy: policyArg === "halden" ? "halden" : { text: policyText }, ...(people.length ? { people } : {}), ...(change ? { change } : {}), ...c };
  const bad = validateCase(full);
  if (bad.length) dropped.push(`case ${i + 1}: ${bad.join(", ")}`); else kept.push(full);
});
mkdirSync(join(dir, "cases"), { recursive: true });
const file = join(dir, "cases", `examiner-${stamp}.json`);
if (kept.length) writeFileSync(file, JSON.stringify(kept, null, 2));
console.log(`Examiner ${examiner} wrote ${raw.length} cases in ${Math.round((Date.now() - t0) / 1000)} s: ${kept.length} kept${kept.length ? ` in ${file}` : ""}, ${dropped.length} dropped as invalid.`);
for (const d of dropped) console.log(`  dropped ${d}`);
if (!existsSync(join(dir, "README.md"))) writeFileSync(join(dir, "README.md"), `# Holdout cases\n\nWritten by an examiner model that is not the builder, from the client's own policy, answers and change orders. The harness repo never imports these files; its runner (npm run holdout) prints only case ids and failed check names. Set "reviewed": true on a case after a person has checked its expected outcome.\n`);
