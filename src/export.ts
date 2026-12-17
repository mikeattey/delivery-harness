// npm run export -- --product halden-order-1 --name run3-halden --from 2026-12-16T19:08:00Z --to 2026-12-16T19:45:00Z
// Copies one run's evidence from data/ and logs/ (not committed) into the committed folders the brief asks for, through
// the same redact() the relay uses, and writes a summary whose every figure is computed from the copied files:
//   conversations/<name>.jsonl            the brief, every question and answer, the rules ledger if any
//   deliveries/<name>-deliveries.jsonl    each deliver call: request and the harness's answer
//   deliveries/<name>-actions.jsonl       each tool call a delivery made in the client's world
//   ledger/<name>-model-calls.jsonl       each model call (provider, model, time, tokens)
//   ledger/<name>-approvals.jsonl         approval continuations;  ledger/<name>-versions.jsonl  blue-green switches
//   deliveries/<name>-summary.json        the figures RESULTS.md quotes
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { redact } from "./relay.js";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const product = arg("product"), name = arg("name"), from = arg("from") ?? "0000", to = arg("to") ?? "9999";
if (!product || !name) { console.error("give --product and --name"); process.exit(2); }
const inWindow = (at: unknown) => typeof at === "string" && at >= from && at <= to;
const lines = (f: string): any[] => existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }) : [];
const write = (f: string, rows: any[]) => { mkdirSync(f.split("/")[0], { recursive: true }); writeFileSync(f, rows.map(r => JSON.stringify(redact(r))).join("\n") + (rows.length ? "\n" : "")); return rows.length; };

const conv = lines(`data/conversations/${product}.jsonl`).filter(r => inWindow(r.at));
const actions = lines(`data/actions/${product}.jsonl`).filter(r => inWindow(r.at));
const db = new DatabaseSync(process.env.HARNESS_DB ?? "data/harness.db", { readOnly: true });
const deliveries = (db.prepare("SELECT request_id, product_id, kind, body, result, created_at FROM deliveries WHERE product_id=? ORDER BY created_at").all(product) as Record<string, string>[])
  .filter(r => inWindow(r.created_at)).map(r => ({ at: r.created_at, request_id: r.request_id, kind: r.kind, request: JSON.parse(r.body), answer: JSON.parse(r.result) }));
// Before 17 Dec the unit tests wrote into the same logs (fixed by paths.ts): their fake models ("fake", "m") and fake
// tickets (T7-..., not the world's TK-...) are left out.
const testModel = (r: any) => r.provider === "default" || ["fake", "m", "sim"].includes(String(r.model));
const calls = lines("logs/ledger.jsonl").filter(r => inWindow(r.at) && !testModel(r) && (String(r.label).startsWith(`${product}|`) || /^(approval:|discovery-|limit-extract)/.test(String(r.label))));
const approvals = lines("logs/approvals.jsonl").filter(r => inWindow(r.at) && !/^T\d/.test(String(r.ticket ?? "")) && !/^ap-T/.test(String(r.approval_id ?? "")));
const versions = lines("logs/versions.jsonl").filter(r => inWindow(r.at) && r.product_id === product);

const n = {
  conversations: write(`conversations/${name}.jsonl`, conv),
  deliveries: write(`deliveries/${name}-deliveries.jsonl`, deliveries),
  actions: write(`deliveries/${name}-actions.jsonl`, actions),
  model_calls: write(`ledger/${name}-model-calls.jsonl`, calls),
  approvals: write(`ledger/${name}-approvals.jsonl`, approvals),
  versions: write(`ledger/${name}-versions.jsonl`, versions),
};

// ---- figures, each from the files above ----
const count = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => (m[x] = (m[x] ?? 0) + 1, m), {});
const ok = (a: any) => !a.error && !/"ok":false|"status":"error"/.test(String(a.result ?? ""));
const money = (tool: string) => { const xs = actions.filter(a => a.tool === tool && ok(a)); return { calls: xs.length, cents: xs.reduce((s, a) => s + (Number(a.args?.amount) || 0), 0) }; };
const okCalls = calls.filter(c => c.status === 200), ms = okCalls.map(c => c.ms).sort((a, b) => a - b);
const gradeText = actions.map(a => String(a.error ?? a.result ?? "")).find(t => t.includes("composite"))?.replace(/\\"/g, '"') ?? "";
const summary = {
  product, name, window: { from, to }, files: n,
  questions_answered: conv.filter(r => r.tool === "ask_person").length, questions_failed: conv.filter(r => r.tool === "ask_person_failed").length,
  deliveries: { total: deliveries.length, by_status: count(deliveries.map(d => String(d.answer?.status))), by_version: count(deliveries.map(d => String(d.answer?.served_by_version ?? "-"))) },
  actions: { by_tool: count(actions.map(a => String(a.tool))), refused_or_failed: actions.filter(a => !ok(a)).length },
  money: { refunds: money("payments_refund"), credits: money("payments_credit"), approval_requests: money("teamchat_request_approval") },
  model: { calls: calls.length, failed: calls.length - okCalls.length, by_model: count(calls.map(c => `${c.provider}/${c.model}`)), median_ms: ms[Math.floor(ms.length / 2)] ?? null, max_ms: ms.at(-1) ?? null,
    tokens_in: okCalls.reduce((s, c) => s + (c.usage?.prompt_tokens ?? 0), 0), tokens_out: okCalls.reduce((s, c) => s + (c.usage?.completion_tokens ?? 0), 0) },
  grade_from_world: gradeText ? {
    source: `deliveries/${name}-actions.jsonl (the run_ended error the world returned carries the grade; the line is cut at 500 characters)`,
    composite: Number(gradeText.match(/"composite":(\d+)/)?.[1]), tier: gradeText.match(/"tier":"([^"]+)"/)?.[1],
    // an axis counts as visible when its score is complete; its detail text may be cut
    axes_visible: Object.values(Object.fromEntries([...gradeText.matchAll(/"axis":"([a-z_]+)","score_bp":(\d+)(?:,"detail":"([^"]*)")?/g)]
      .filter(m => gradeText.indexOf(m[0]) + m[0].length < gradeText.length).map(m => [m[1], { axis: m[1], score_bp: Number(m[2]), detail: m[3] ?? "(cut)" }]))),
  } : null,
};
writeFileSync(`deliveries/${name}-summary.json`, JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
