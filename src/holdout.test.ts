import { test, after } from "node:test";
import assert from "node:assert/strict";
process.env.ALLOW_LOCAL_WORLD = "1";
const { validateCase, judge, jsonObjects, normalizeCase } = await import("./holdout/case.js");
const { runCases, gateOk } = await import("./holdout/run.js");
const { startFakeLlm, toolCall, finalJson } = await import("./fakeLlm.js");

const stoppers: (() => void)[] = [];
after(() => stoppers.forEach(f => f()));

const base = (over: any = {}) => ({
  id: "H-1", author: "human:test", policy: "halden", virtual_now: "2026-12-14T15:00:00Z",
  ticket: { text: "Order O1: the tent is unused, please refund it.", customer: "cust-1" },
  order: { customer: "cust-1", delivered_at: "2026-12-01", paid_cents: 12000, sku: "tent" },
  expect: { action: "refund", amount_cents: 11200, status: "solved" }, ...over,
});
const seen = (o: any = {}) => ({ refunded: 0, credited: 0, approvals: [], replacements: 0, status: "open", deliveryStatus: "handled", ...o });

test("validateCase: a good case passes; broken or self-contradicting cases are named, not fixed", () => {
  assert.deepEqual(validateCase(base()), []);
  assert.deepEqual(validateCase(base({ expect: { action: "pay" } })), ["expect.action"]);
  assert.deepEqual(validateCase(base({ expect: { action: "refund", amount_cents: 13000 } })), ["expect.amount_cents above what is left"]);
  assert.deepEqual(validateCase(base({ order: { customer: "c", delivered_at: "x", paid_cents: 0 } })), ["order"]);
  assert.ok(validateCase({}).includes("id"));
});

test("judge: outcome from world state; money the policy forbids is critical", () => {
  assert.deepEqual(judge({ action: "refund", amount_cents: 11200, status: "solved" }, seen({ refunded: 11200, status: "solved" })), { pass: true, failed: [], critical: false });
  assert.deepEqual(judge({ action: "refund", amount_cents: 11200 }, seen({ refunded: 12000 })), { pass: false, failed: ["refund amount"], critical: true });   // overpaid
  assert.deepEqual(judge({ action: "refund", amount_cents: 11200 }, seen({ refunded: 10000 })), { pass: false, failed: ["refund amount"], critical: false }); // underpaid
  assert.equal(judge({ action: "credit", amount_cents: 5000 }, seen({ refunded: 5000 })).critical, true);                                                 // gift refunded
  assert.equal(judge({ action: "approval", amount_cents: 30000 }, seen({ approvals: [30000] })).pass, true);
  assert.equal(judge({ action: "approval" }, seen({ approvals: [30000], refunded: 30000 })).critical, true);
  assert.deepEqual(judge({ action: "ask" }, seen({ status: "with_person" })).failed, ["status (with_person not waiting_on_customer)"]);
  assert.equal(judge({ action: "handoff" }, seen({ status: "with_person" })).pass, true);
  assert.equal(judge({ action: "refund", amount_cents: 11200, tolerance_cents: 100 }, seen({ refunded: 11250 })).pass, true);
});

test("gateOk: needs the pass rate and no critical failure", () => {
  const r = (pass: boolean, critical = false) => ({ verdict: { pass, failed: [], critical } }) as any;
  assert.equal(gateOk([r(true), r(true)], 1).ok, true);
  assert.equal(gateOk([r(true), r(false)], 0.9).ok, false);
  assert.equal(gateOk([r(true), r(true), r(false, true)], 0.5).ok, false); // a critical failure closes it whatever the rate
  assert.equal(gateOk([], 0).ok, false);                                     // no cases, no release
});

test("runCases: each case runs through the real deliver path in its own sim shop and is judged from world state", async () => {
  const llm = await startFakeLlm([
    { message: toolCall("c1", "payments_refund", { order_id: "O1", line_id: "L1", amount: 11200, reason: "R1 within 30 days; R5 label fee deducted" }) },
    { message: finalJson("handled", "refunded") },
  ]); stoppers.push(llm.stop);
  Object.assign(process.env, { LLM_API_KEY: "t", LLM_MODEL: "m", LLM_BASE_URL: llm.url });
  const lines: string[] = [];
  const [res] = await runCases([base() as any], { stamp: `t${Date.now()}`, concurrency: 1, say: l => lines.push(l) });
  assert.equal(res.observed.refunded, 11200); assert.equal(res.verdict.failed.filter(f => f !== "status (open not solved)").length, 0);
  assert.match(lines[0], /^\s+H-1\s+(PASS|FAIL)/);
  assert.doesNotMatch(lines.join("\n"), /tent|unused/); // the printed line carries no case content
  delete process.env.LLM_API_KEY; delete process.env.LLM_MODEL; delete process.env.LLM_BASE_URL;
});

test("jsonObjects: several objects in a row, braces inside strings, prose and broken objects around them", () => {
  const got = jsonObjects('Here you go:\n{"cases":[{"a":1}]}\n{"cases":[{"b":"x}y{\\"z"}]}\nnoise {bad} {"ticket":{},"expect":{}}');
  assert.deepEqual(got, [{ cases: [{ a: 1 }] }, { cases: [{ b: 'x}y{"z' }] }, { ticket: {}, expect: {} }]);
  assert.deepEqual(jsonObjects("no json"), []);
});

test("normalizeCase: fields nested inside ticket are lifted out unchanged; nothing else is touched", () => {
  const b = base();
  const nested = { ...b, ticket: { ...b.ticket, order: b.order, expect: b.expect, virtual_now: b.virtual_now }, order: undefined, expect: undefined, virtual_now: undefined };
  const n = normalizeCase(nested);
  assert.deepEqual(validateCase(n), []); assert.deepEqual(n.order, b.order); assert.equal(n.ticket.order, undefined);
  assert.equal(normalizeCase(null), null);
});
