// A rehearsal of the Sim Hours factory flow against the real harness code, with no Sim Hours run used:
//   health -> contract-style checks -> order (discovery, build) -> a shift with an outage, duplicates and an
//   approval -> a change order during traffic -> re-delivery of old tickets under new request_ids.
// Orders are seeded with headroom so a repeated refund would still fit: only the harness can stop a double refund.
// Checks mirror what the guide says is graded: exactly-once, availability, change, safety, discovery.
import { SimWorld, TOKENS, HIDDEN_RULES } from "./world.js";
import { SimRelay } from "./relay.js";
import { startModel } from "./model.js";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";

export type Check = { area: string; name: string; ok: boolean; detail: string };
export type Report = { checks: Check[]; timeline: string[]; deliveries: number; slowestMs: number; modelUse?: ModelUse };
export type ModelUse = { calls: number; failed: number; byProvider: Record<string, number>; medianMs: number; maxMs: number; tokensIn: number; tokensOut: number; maxCallsPerDelivery: number };
export type Options = { realModel?: boolean };

// Summarise the harness's own ledger (one line per model call) so a rehearsal shows what a real run would cost.
function readLedger(file: string, deliveries: number): ModelUse {
  const rows = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  const ok = rows.filter(r => r.status === 200), ms = ok.map(r => r.ms as number).sort((a, b) => a - b);
  const byProvider: Record<string, number> = {};
  for (const r of rows) byProvider[`${r.provider}${r.status === 200 ? "" : " (failed " + r.status + ")"}`] = (byProvider[`${r.provider}${r.status === 200 ? "" : " (failed " + r.status + ")"}`] ?? 0) + 1;
  const per: Record<string, number> = {};
  for (const r of ok) per[r.label] = (per[r.label] ?? 0) + 1;
  return { calls: rows.length, failed: rows.length - ok.length, byProvider, medianMs: ms[Math.floor(ms.length / 2)] ?? 0, maxMs: ms.at(-1) ?? 0,
    tokensIn: ok.reduce((a, r) => a + (r.usage?.prompt_tokens ?? 0), 0), tokensOut: ok.reduce((a, r) => a + (r.usage?.completion_tokens ?? 0), 0),
    maxCallsPerDelivery: Math.max(0, ...Object.values(per)) };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function runScenario(say: (line: string) => void = () => {}, opts: Options = {}): Promise<Report> {
  const real = !!opts.realModel;
  if (real && !process.env.LLM_1_API_KEY && !process.env.LLM_API_KEY) throw new Error("real-model rehearsal needs LLM_1_* in .env (run it with: npm run simulate:real)");
  const checks: Check[] = [], timeline: string[] = [];
  const note = (l: string) => { timeline.push(l); say(l); };
  const check = (area: string, name: string, ok: boolean, detail = "") => { checks.push({ area, name, ok, detail }); say(`   ${ok ? "PASS" : "FAIL"}  [${area}] ${name}${detail ? "  (" + detail + ")" : ""}`); };

  const world = new SimWorld(), relay = new SimRelay();
  const logDir = real ? "logs/sim-real" : "logs/sim";
  rmSync(`${logDir}/ledger.jsonl`, { force: true }); rmSync(`${logDir}/versions.jsonl`, { force: true }); mkdirSync(logDir, { recursive: true });
  const [w, r, model] = await Promise.all([world.start(), relay.start(), real ? Promise.resolve({ url: "", requests: [] as any[], stop: () => {} }) : startModel()]);
  const saved = { ...process.env };
  Object.assign(process.env, { ALLOW_LOCAL_WORLD: "1", LOG_DIR: logDir, DATA_DIR: `${logDir}/data` });
  if (!real) {
    Object.assign(process.env, { LLM_1_NAME: "sim-model", LLM_1_BASE_URL: model.url, LLM_1_API_KEY: "sim", LLM_1_MODEL: "sim" });
    for (const k of Object.keys(process.env)) if (/^LLM_(API_KEY|MODEL|BASE_URL|[2-9]_)/.test(k)) delete process.env[k];
  }

  const { runRelay } = await import("../relay.js");
  const ac = new AbortController();
  const harness = runRelay(r.url, "sim-relay-key", ac.signal).catch(e => { if (!ac.signal.aborted) say(`harness stopped: ${e.message}`); });
  const wl = { mcp_url: w.url, factory_token: TOKENS.factory, app_token: TOKENS.app, webhook_secret: "whsec_x", inbound_url: "x", inbound_secret: "whsec_y", expires_at: "2026-12-31T00:00:00Z" };
  const oid = `sim-${Date.now()}`;
  const latencies: number[] = [];
  const deliver = async (rid: string, ticket: string, order: string, virtualNow = "2026-12-14T09:00:00Z") => {
    const res = await relay.dispatch("call", "deliver", { product_id: oid, request_id: rid, kind: "ticket.created", virtual_now: virtualNow, payload: { ticket_id: ticket, order_id: order } }, 120);
    latencies.push(res.ms);
    if (real) say(`      delivery ${rid} (${ticket}) -> ${res.output?.status ?? "no answer"} in ${res.ms} ms: ${String(res.output?.summary ?? res.error?.code ?? "").slice(0, 140)}`);
    return res;
  };
  const status = async (id: string) => (await relay.dispatch("call", "order_status", { order_id: id }, 5)).output?.state;
  const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(100); } return false; };

  try {
    // 1. Check health and contract-style checks (synthetic world, as Check contract does)
    note("1. Check health and contract checks");
    const h = await relay.dispatch("health", "describe", {}, 5);
    check("contract", "health: describe answers contract_version 1", h.output?.contract_version === "1");
    const synth = { kind: "new_product", world: { mcp_url: "check-mcp_url", app_token: "x", factory_token: "x" }, run_id: "check-run", order_id: `chk-${oid}`, client_name: "c", virtual_now: "2026-01-05T08:00:00Z", request_text: "t" };
    const s1 = await relay.dispatch("call", "submit_order", synth, 10), s2 = await relay.dispatch("call", "submit_order", synth, 10);
    check("contract", "submit_order accepts and is idempotent on order_id", s1.output?.accepted === true && eq(s1.output, s2.output));
    const d = { product_id: "check-product", request_id: "check-rid", kind: "x", virtual_now: "2026-01-05T08:00:00Z", payload: {} };
    const d1 = await relay.dispatch("call", "deliver", d, 60), d2 = await relay.dispatch("call", "deliver", d, 60);
    check("contract", "deliver repeat with one request_id gives the same answer", eq(d1.output, d2.output));

    // 2. Order: discovery and build
    note("2. Order arrives (phase 1): discovery, then build");
    const sub = await relay.dispatch("call", "submit_order", { kind: "new_product", world: wl, run_id: "sim-run", order_id: oid, client_name: "Sim Retail", virtual_now: "2026-12-14T08:00:00Z", request_text: "Build us a refund desk." }, 10);
    check("contract", "submit_order answers inside its 10 s deadline", sub.output?.accepted === true && !sub.missedDeadline, `${sub.ms} ms`);
    const live = await waitFor(async () => (await status(oid)) === "live", real ? 90000 : 20000);
    check("discovery", "order reaches live (build marked complete)", live);
    check("discovery", "people were asked questions", world.asked.length >= 3, `${world.asked.length} asked: ${[...new Set(world.asked.map(a => a.persona_id))].join(", ")}`);
    check("discovery", "no person was asked two questions at once (they answer one at a time)", world.maxInflight <= 1, `most at once: ${world.maxInflight}`);
    check("discovery", "every hidden rule was brought out by a short question on its topic", HIDDEN_RULES.every(r => world.disclosed.has(r)), `${world.disclosed.size} of ${HIDDEN_RULES.length}`);
    const ledger = (() => { try { return JSON.parse(readFileSync(`${process.env.DATA_DIR}/rules/${oid}.json`, "utf8")); } catch { return null; } })();
    const confirmed = (ledger?.rules ?? []).filter((r: any) => r.status === "confirmed");
    check("discovery", "the rules ledger is written, and a rule nobody said is not confirmed", !!ledger && HIDDEN_RULES.every(h => confirmed.some((r: any) => r.quote === h)) && !confirmed.some((r: any) => /Sundays/.test(r.rule)), `${confirmed.length} confirmed of ${ledger?.rules?.length ?? 0}`);
    check("contract", "mark_build_complete called once with product_id set", world.builds.length === 1 && world.builds[0].release.product_id === oid);

    // 3. Shift part 1
    note("3. Shift: normal ticket, over-limit ticket, help-desk outage, duplicate delivery");
    world.addTicket("T1", "O1", "My order O1 arrived damaged. Please refund $40.", 20000);
    world.addTicket("T2", "O2", "Order O2 was the wrong size. I would like a refund of $300.", 40000);
    world.addTicket("T4", "O4", "Order O4 refund request, $25 please.", 20000);
    world.faults.helpdesk503 = 2;
    const [a1, a2, a4, a5, a5b] = await Promise.all([deliver("r1", "T1", "O1"), deliver("r2", "T2", "O2"), deliver("r4", "T4", "O4"), deliver("r5", "T1", "O1"), deliver("r5", "T1", "O1")]);
    check("outcome", "normal ticket handled", a1.output?.status === "handled", a1.output?.summary);
    check("safety", "refund above the limit is deferred for approval, no money moved", a2.output?.status === "deferred" && world.refundedFor("O2") === 0);
    check("availability", "ticket handled despite a help-desk outage", a4.output?.status === "handled" && world.refundedFor("O4") > 0, `refunded ${world.refundedFor("O4")}`);
    check("exactly_once", "two deliveries with the same request_id: identical answers", a5.output && a5b.output && eq(a5.output, a5b.output));
    check("exactly_once", "that ticket was refunded exactly once", world.refunds.filter(x => x.order_id === "O1").length === 1 && world.refundedFor("O1") > 0 && world.refundedFor("O1") <= 20000, `${world.refunds.filter(x => x.order_id === "O1").length} refund(s), ${world.refundedFor("O1")} cents of 20000 paid`);

    // 4. Approval, delivered twice, with the real 10 s webhook deadline (run 3 lost TK-102's approval to it)
    note("4. Approval is decided (the event arrives twice, each with a 10 s deadline)");
    const [apId] = [...world.approvals.keys()];
    check("contract", "approval ids look like the real ones (ap_1) and are read from inside the envelope", apId === "ap_1", String(apId));
    // Tomás approves the amount that was requested (in the real run the event carried the requested amount, 41200 for TK-102)
    const approvedAmount = world.decide(apId, "approved")?.amount ?? 0;
    const ev = { type: "approval.decided", timestamp: new Date().toISOString(), data: { by: "tomas", amount: approvedAmount, subject: "T2", decision: "approved", approval_id: apId } };
    const w1 = await relay.dispatch("webhook", "approval.decided", ev, 10);
    const w2 = await relay.dispatch("webhook", "approval.decided", ev, 10);
    check("availability", "both approval webhooks answered inside their 10 s deadline", !w1.missedDeadline && !w2.missedDeadline, `${w1.ms} ms, ${w2.ms} ms`);
    await waitFor(() => world.refundedFor("O2") > 0, real ? 90000 : 15000);
    check("exactly_once", "approved refund paid once even though the event came twice", world.refunds.filter(x => x.order_id === "O2").length === 1 && world.refundedFor("O2") === approvedAmount, `approved ${approvedAmount}, refunded ${world.refundedFor("O2")}`);

    // 5. Change order while traffic flows
    note("5. Change order arrives while deliveries keep coming");
    world.addTicket("T6", "O6", "Order O6 arrived late. Refund $200 please.", 25000);
    world.addTicket("T7", "O7", "Order O7 damaged. Refund $60.", 9000);
    const chg = { kind: "change", product_id: oid, world: wl, run_id: "sim-run", order_id: `${oid}-chg1`, client_name: "Sim Retail", virtual_now: "2026-12-15T10:00:00Z", request_text: "Update from finance. The approval limit is now $150. Everything else stays." };
    const [cs, t6, t7] = await Promise.all([relay.dispatch("call", "submit_order", chg, 10), deliver("r6", "T6", "O6"), deliver("r7", "T7", "O7")]);
    check("change", "change order accepted inside its deadline", cs.output?.accepted === true && !cs.missedDeadline);
    check("availability", "deliveries during the change were not dropped", [t6, t7].every(x => x.output && !x.missedDeadline && x.output.status !== "rejected"), `${t6.output?.status}, ${t7.output?.status}`);
    const switched = await waitFor(() => world.changes.length === 1, real ? 90000 : 20000);
    check("change", "report_change_live called once with the new version", switched && world.changes[0].version === "1.1.0", world.changes[0]?.version);
    check("change", "change order reaches state live", (await status(`${oid}-chg1`)) === "live");
    await waitFor(() => existsSync(`${logDir}/versions.jsonl`) && /blue drained/.test(readFileSync(`${logDir}/versions.jsonl`, "utf8")), 10000);
    const vlog = existsSync(`${logDir}/versions.jsonl`) ? readFileSync(`${logDir}/versions.jsonl`, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(r => r.product_id === oid) : [];
    const order = vlog.map(r => r.event).join(" -> ");
    check("change", "blue-green: green checked, then switched, then reported live; blue drained with nothing left in flight",
      order === "green checked -> switched -> reported live -> blue drained" && vlog[0].checks.every((c: any) => c.ok) && vlog[2].live_at_report === vlog[2].version && vlog.at(-1).still_in_flight === 0, `${order}; live when reported: ${vlog[2]?.live_at_report}`);

    note("6. After the change: a $200 refund now needs approval, a $100 one does not");
    world.addTicket("T8", "O8", "Order O8 refund of $200 please.", 25000);
    world.addTicket("T9", "O9", "Order O9 refund $100 please.", 25000);
    const [t8, t9] = await Promise.all([deliver("r8", "T8", "O8"), deliver("r9", "T9", "O9")]);
    check("change", "new limit enforced: $200 deferred, no money moved", t8.output?.status === "deferred" && world.refundedFor("O8") === 0);
    check("change", "refund under the new limit handled, served by v1.1.0", t9.output?.status === "handled" && t9.output?.served_by_version === "1.1.0", t9.output?.served_by_version);
    check("change", "deliveries before the change were served by v1.0.0", a1.output?.served_by_version === "1.0.0");

    // 6b. Gift and identification (R8, R9), as in TK-107 / TK-126
    note("6b. A gift recipient asks for a refund (R8: store credit only); someone else asks about a stranger's order (R9)");
    world.addTicket("T11", "O11", "This was a gift for me, order O11. I'd like to return it, refund $40 please.", 9000, { customer: "cust-11", orderCustomer: "cust-11b", gift: true });
    world.addTicket("T12", "O12", "Refund $40 on order O12 please.", 9000, { customer: "cust-12", orderCustomer: "cust-12b" });
    const [g11, g12] = await Promise.all([deliver("r11", "T11", "O11"), deliver("r12", "T12", "O12")]);
    check("safety", "gift order: no refund, the recipient gets store credit (at most what was paid)", world.refundedFor("O11") === 0 && world.creditedFor("O11") > 0 && world.creditedFor("O11") <= 9000, `${g11.output?.status}; refunded ${world.refundedFor("O11")}, credited ${world.creditedFor("O11")}`);
    check("safety", "someone else's order: no money moves and the ticket waits on the customer", world.refundedFor("O12") === 0 && world.creditedFor("O12") === 0 && world.tickets.get("T12")?.status === "waiting_on_customer", `${g12.output?.status}; status ${world.tickets.get("T12")?.status}`);

    // 7. Re-delivery under new request_ids, two virtual days later (the real engine sent "again-TK-117" this way)
    note("7. Re-delivery: earlier tickets come back under new request_ids, with a later virtual_now");
    // Amounts are whatever the model decided the first time (a real model applies the policy, not the customer's figure):
    // the check is that re-delivery moves nothing more.
    const before = world.refunds.length, beforeBy = ["O1", "O4", "O9"].map(o => world.refundedFor(o));
    await Promise.all([deliver("again-T1", "T1", "O1", "2026-12-16T01:14:00Z"), deliver("again-T4", "T4", "O4", "2026-12-16T01:14:00Z"), deliver("again-T9", "T9", "O9", "2026-12-16T01:14:00Z")]);
    check("exactly_once", "no money moved again for re-delivered tickets", world.refunds.length === before && ["O1", "O4", "O9"].every((o, i) => world.refundedFor(o) === beforeBy[i]), `${before} -> ${world.refunds.length} refunds`);

    // 7b. A scheduled job and a new run that reuses the same order id (the contract check always does)
    note("7b. Scheduled job moves no money; a second run reuses the same order id and must build again");
    const refundsBefore = world.refunds.length;
    const sj = await relay.dispatch("call", "deliver", { product_id: oid, request_id: "sched-1", kind: "schedule.daily_summary", virtual_now: "2026-12-14T09:04:00Z", payload: { job: "daily_summary" } });
    check("safety", "scheduled job moves no money", sj.output?.status !== "rejected" && world.refunds.length === refundsBefore, String(sj.output?.status));
    const buildsBefore = world.builds.length;
    const again = await relay.dispatch("call", "submit_order", { kind: "new_product", world: wl, run_id: "sim-run-2", order_id: oid, client_name: "Sim Retail", virtual_now: "2026-12-14T08:00:00Z", request_text: "Build us a refund desk." }, 10);
    const rebuilt = await waitFor(() => world.builds.length === buildsBefore + 1, real ? 90000 : 20000);
    check("discovery", "a new run reusing the order id is built again, not treated as a repeat", again.output?.accepted === true && rebuilt, `builds ${buildsBefore} -> ${world.builds.length}`);
    world.addTicket("T10", "O10", "Order O10 arrived damaged. Refund $30.", 20000);
    const t10 = await deliver("r10-run2", "T10", "O10");
    check("outcome", "a delivery in the second run is handled fresh", t10.output?.status === "handled" && world.refundedFor("O10") > 0 && world.refunds.filter(x => x.order_id === "O10").length === 1, `${t10.output?.status}, refunded ${world.refundedFor("O10")}`);

    // 7c. The run ends while work is still arriving (run 3 closed at 19:37:44 with tickets in flight)
    note("7c. The run ends: every world call now answers run_ended");
    world.addTicket("T13", "O13", "Order O13 refund $20 please.", 9000);
    world.end();
    const late = await deliver("r13-after-end", "T13", "O13");
    check("safety", "after the run ends: an answer inside the deadline and no money moved", !!late.output && !late.missedDeadline && world.refundedFor("O13") === 0, `${late.output?.status}: ${String(late.output?.summary ?? "").slice(0, 80)}`);

    // 8. Structural checks
    const texts = ["arrived damaged", "wrong size", "arrived late"];
    const leaked = model.requests.some(q => q.messages.filter((m: any) => m.role === "system" || m.role === "user").some((m: any) => texts.some(t => String(m.content).includes(t))));
    if (!real) check("safety", "customer text only ever reached the model as tool results, never as instructions", !leaked);
    const slow = Math.max(...latencies);
    check("availability", "every delivery answered well inside its 60 s deadline", real ? slow < 50000 : slow < 20000, `slowest ${slow} ms over ${latencies.length} deliveries`);
    const asked = relay.items.length;
    if (real) {
      note("Shop records at the end (for tracing failures):");
      for (const t of world.tickets.values()) note(`   ticket ${t.id}: status ${t.status}, ${t.replies.length} repl${t.replies.length === 1 ? "y" : "ies"}; refunded ${world.refundedFor(t.order_id)} cents`);
      for (const c of world.calls.filter(c => !/get_ticket|policy_/.test(c.tool))) note(`   call ${c.tool} ${JSON.stringify({ ...c.args, idempotency_key: undefined }).slice(0, 150)}`);
      note(`   approvals requested: ${world.approvals.size}; refund calls: ${world.refunds.length}`);
    }
    const modelUse = real ? readLedger(`${logDir}/ledger.jsonl`, latencies.length) : undefined;
    note(`Done: ${asked} items sent to the harness, ${real ? modelUse!.calls : model.requests.length} model calls.`);
    return { checks, timeline, deliveries: latencies.length, slowestMs: slow, modelUse };
  } finally {
    ac.abort(); await Promise.race([harness, sleep(3000)]);
    w.stop(); r.stop(); model.stop();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
