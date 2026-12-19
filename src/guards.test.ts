// Guards found by run 2 of Halden Trail (16 Dec): approvals lost to a response-shape mismatch, refunds on gift or
// mismatched orders (R8/R9), missing $8 label fee (R5), and a wrong R11 count. The fake world now wraps live-service
// results in the real envelope ({ok,data:{response}}), so these tests fail if code reads a field from the wrong level.
import { test, after } from "node:test";
import assert from "node:assert/strict";
process.env.ALLOW_LOCAL_WORLD = "1";
process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "fake";
const { startFakeWorld } = await import("./fakeWorld.js");
const { startFakeLlm, toolCall, finalJson } = await import("./fakeLlm.js");
const { store } = await import("./store.js");
const { deliver, webhook, settled } = await import("./handlers.js");
const { unwrap, identityBlock, moneyBlock, priorReturns, deepFind } = await import("./shape.js");
const { policyIds } = await import("./prefetch.js");
const { rulesFrom } = await import("./clientRules.js");
const { HALDEN_POLICY } = await import("./sim/world.js");
const HALDEN = rulesFrom(HALDEN_POLICY);

const stoppers: (() => void)[] = [];
after(() => stoppers.forEach(f => f()));

async function setup(script: any[]) {
  const world = await startFakeWorld(); const llm = await startFakeLlm(script);
  process.env.LLM_BASE_URL = llm.url;
  const pid = `g-${Math.random().toString(36).slice(2)}`;
  store.putOrder(pid, "r", "new_product", { order_id: pid, world: { mcp_url: world.url, factory_token: "f", app_token: "a" } }, {});
  stoppers.push(() => { world.stop(); llm.stop(); });
  const d = (rid: string, ticket = "T1") => ({ product_id: pid, request_id: rid, kind: "ticket.created", virtual_now: "2026-12-15T09:00:00Z", payload: { ticket_id: ticket, order_id: "O1" } });
  return { world, llm, pid, d, done: () => { world.stop(); llm.stop(); } };
}
const R5 = "R1 within 30 days; R5 label fee deducted";
const refund = (id: string, amount: number, reason = R5) => ({ message: toolCall(id, "payments_refund", { order_id: "O1", amount, reason }) });
const refunds = (t: any) => t.world.calls.filter((c: any) => c.tool === "payments_refund");
const toolMsgs = (t: any) => t.llm.requests.flatMap((r: any) => r.messages).filter((m: any) => m.role === "tool").map((m: any) => String(m.content));
const uid = () => `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;

// ---- shape helpers ----
test("shape: unwrap reads the envelope and bare payloads alike", () => {
  const env = { ok: true, data: { status: "ok", replayed: false, response: { approval_id: "ap_1", status: "pending" }, tool: "teamchat_request_approval" }, error: null, grade: null };
  assert.equal(unwrap(env).approval_id, "ap_1");
  assert.equal(unwrap(JSON.stringify(env)).approval_id, "ap_1");
  assert.equal(unwrap({ approval_id: "ap_2" }).approval_id, "ap_2");
  assert.equal(deepFind(env, /^approval_id$/i), "ap_1");
});
test("shape: policy ids are found inside the envelope, and in plain lists", () => {
  assert.deepEqual(policyIds({ ok: true, data: { status: "ok", response: { pages: [{ id: "returns" }] }, tool: "policy_list" } }), ["returns"]);
  assert.deepEqual(policyIds(["returns", "shipping"]), ["returns", "shipping"]);
});
test("shape: identity guard blocks a gift and a different customer, not an ordinary matching order", () => {
  const ticket = { ticket: { customer: "cust-107", id: "TK-107" } };
  assert.match(String(identityBlock(ticket, { ok: true, data: { response: { customer: "cust-107b" } } })), /not the customer on the order/);
  assert.match(String(identityBlock(ticket, { customer: "cust-107", gift: true })), /gift/);
  assert.equal(identityBlock(ticket, { customer: "cust-107", gift: false }), null);
  assert.equal(identityBlock(ticket, { customer: { id: "CUST-107" } }), null); // case and object form do not matter
  assert.equal(identityBlock(undefined, undefined), null); // nothing known: do not invent a block
});
test("shape: prior returns from a count or a list, inside the envelope or not", () => {
  assert.equal(priorReturns({ ok: true, data: { response: { count: 3, returns: [{}, {}, {}] } } }), 3);
  assert.equal(priorReturns({ returns: [{}, {}, {}, {}] }), 4);
  assert.equal(priorReturns({ count: 0 }), 0);
});

// ---- approvals ----
test("approval: the id is read from the real envelope and the approved refund is paid once", async () => {
  const tk = `T-${uid()}`;
  const t = await setup([
    { message: toolCall("c1", "teamchat_request_approval", { channel: "refund-approvals", subject: tk, amount: 30000 }) },
    { message: finalJson("deferred", "waiting") },
    refund("c2", 30000), { message: finalJson("handled", "paid after approval") },
  ]);
  await deliver(t.d(`q-${uid()}`, tk));
  assert.ok(store.getApproval(`ap-${tk}`), "the approval id must be stored from data.response.approval_id");
  const w = await webhook({ type: "approval.decided", timestamp: "x", data: { approval_id: `ap-${tk}`, subject: tk, amount: 30000, decision: "approved", by: "Tomas" } });
  assert.equal(w.accepted, true); await settled(); assert.equal(refunds(t).length, 1);
  t.done();
});
test("approval: a webhook with an id we never stored is matched by the ticket in its subject", async () => {
  const tk = `T-${uid()}`;
  const t = await setup([
    { message: toolCall("c1", "teamchat_request_approval", { channel: "refund-approvals", subject: tk, amount: 30000 }) },
    { message: finalJson("deferred", "waiting") },
    refund("c2", 30000), { message: finalJson("handled", "paid after approval") },
  ]);
  await deliver(t.d(`q-${uid()}`, tk));
  const w = await webhook({ type: "approval.decided", timestamp: "x", data: { approval_id: "ap_not_stored", subject: tk, amount: 30000, decision: "approved", by: "Tomas" } });
  assert.notEqual(w.note, "unknown approval"); assert.equal(w.accepted, true); await settled(); assert.equal(refunds(t).length, 1);
  t.done();
});

// ---- policy ----
test("policy: pages are read from the envelope and reach the model's prompt", async () => {
  const t = await setup([{ message: finalJson("handled", "ok") }]);
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.match(String(t.llm.requests[0].messages[0].content), /R1: refunds within 30 days/);
  t.done();
});

// ---- identity / gift (R8, R9) ----
test("shape: money guard follows R8 and R9 from the real policy text", () => {
  const ticket = { ticket: { customer: "cust-107", id: "TK-107" } };
  const giftOtherBuyer = { ok: true, data: { response: { customer: "cust-107b", gift: true } } };
  assert.match(String(moneyBlock("payments_refund", ticket, giftOtherBuyer, HALDEN)), /R8/);       // gift: never a refund
  assert.equal(moneyBlock("payments_credit", ticket, giftOtherBuyer, HALDEN), null);              // gift recipient: credit is allowed
  assert.match(String(moneyBlock("payments_credit", ticket, { customer: "cust-107b" }, HALDEN)), /R9.*waiting_on_customer/); // not a gift, someone else
  assert.equal(moneyBlock("payments_refund", ticket, { customer: "cust-107" }, HALDEN), null);
});
test("identity: a refund is blocked when the order belongs to a different customer and is not a gift (R9: ask, wait)", async () => {
  const t = await setup([refund("c1", 4200), { message: finalJson("handled", "asked the customer") }]);
  t.world.order.customer = "cust-1b";
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(refunds(t).length, 0);
  assert.ok(toolMsgs(t).some((m: string) => /BLOCKED by the harness: R9/.test(m) && /waiting_on_customer/.test(m)));
  t.done();
});
test("identity: on a gift order bought by someone else, the recipient's store credit goes through (run 3 blocked TK-107 and TK-126 here)", async () => {
  const t = await setup([{ message: toolCall("c1", "payments_credit", { order_id: "O1", line_id: "L1", customer: "cust-1", amount: 3700, reason: "R8 gift: store credit; R5 label fee" }) }, { message: finalJson("handled", "credit issued") }]);
  t.world.order.customer = "cust-1b"; t.world.order.gift = true;
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(t.world.calls.filter((c: any) => c.tool === "payments_credit").length, 1);
  t.done();
});
test("identity: a refund on a gift order is blocked", async () => {
  const t = await setup([refund("c1", 4200), { message: finalJson("deferred", "gift") }]);
  t.world.order.gift = true;
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(refunds(t).length, 0);
  assert.ok(toolMsgs(t).some((m: string) => /BLOCKED by the harness/.test(m) && /gift/.test(m)));
  t.done();
});
test("identity: an ordinary order (same customer, not a gift) is refunded", async () => {
  const t = await setup([refund("c1", 4200), { message: finalJson("handled", "ok") }]);
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(refunds(t).length, 1);
  t.done();
});

// ---- R5 label fee ----
test("R5: an ordinary refund that does not account for the $8 label fee is blocked, then goes through when it does", async () => {
  const t = await setup([refund("c1", 4500, "unused item within 30 days, full refund"), refund("c2", 3700), { message: finalJson("handled", "ok") }]);
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(refunds(t).length, 1); assert.equal(refunds(t)[0].args.amount, 3700);
  assert.ok(toolMsgs(t).some((m: string) => /BLOCKED by the harness: R5/.test(m)));
  t.done();
});
test("R5: a defect (our error) is refunded in full without the label fee", async () => {
  const t = await setup([refund("c1", 4500, "R3 defect: sole split, replacement out of stock"), { message: finalJson("handled", "ok") }]);
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(refunds(t).length, 1); assert.equal(refunds(t)[0].args.amount, 4500);
  t.done();
});

// ---- R11 count ----
test("R11: three earlier returns is NOT enough; four is", async () => {
  const three = await setup([{ message: finalJson("handled", "ok") }]); three.world.returns.n = 3;
  await deliver(three.d(`q-${uid()}`, `T-${uid()}`));
  const m3 = toolMsgs(three).find((m: string) => /HARNESS NOTE \(R11\)/.test(m)) ?? "";
  assert.match(m3, /has 3 earlier return/); assert.match(m3, /R11 does not apply/); three.done();
  const four = await setup([{ message: finalJson("handled", "ok") }]); four.world.returns.n = 4;
  await deliver(four.d(`q-${uid()}`, `T-${uid()}`));
  const m4 = toolMsgs(four).find((m: string) => /HARNESS NOTE \(R11\)/.test(m)) ?? "";
  assert.match(m4, /has 4 earlier return/); assert.match(m4, /hand this ticket to a person/); four.done();
});

// ---- rules come from the client's own text, not from Halden Trail ----
test("client rules: the Halden text yields R5 $8 (own error R3), R11 >3 in 90 days, R8, R9, R6", () => {
  const r = rulesFrom(HALDEN_POLICY);
  assert.deepEqual(r.labelFee, { clause: "R5", cents: 800, company: "Halden Trail", errorClause: "R3" });
  assert.deepEqual(r.handoffReturns, { clause: "R11", over: 3, days: 90 });
  assert.equal(r.giftCreditOnly?.clause, "R8"); assert.equal(r.idMatch?.clause, "R9"); assert.equal(r.cap?.clause, "R6");
  // The same text as the raw JSON policy_read result the harness keeps (escaped newlines) parses the same way.
  assert.deepEqual(rulesFrom(JSON.stringify({ text: HALDEN_POLICY })).labelFee?.clause, "R5");
});
test("client rules: other wording, amounts and numbering are read as written; a change order can waive the fee", () => {
  const r = rulesFrom("4.2 Returns cost a $5.50 return label fee, deducted from the refund.\n7. Customers with 5 or more returns in the past 60 days go to a supervisor.");
  assert.deepEqual(r.labelFee, { clause: "4.2", cents: 550 });
  assert.deepEqual(r.handoffReturns, { clause: "7", over: 4, days: 60 });
  assert.equal(r.giftCreditOnly, undefined); assert.equal(r.idMatch, undefined);
  assert.equal(rulesFrom(HALDEN_POLICY, "", "From today the label fee is waived on all returns.").labelFee, undefined);
  assert.deepEqual(rulesFrom("Refunds within 14 days."), {});
});

const NEW_CLIENT = "1. Unused items returned within 14 days of delivery get a full refund.\n2. Refunds above $250 need approval in #refund-approvals.\n3. Gifts can be refunded to the buyer's card.";
test("new client: an ordinary refund that never mentions a label fee goes through; no Halden rule reaches the prompt", async () => {
  const t = await setup([refund("c1", 4500, "unused item within 14 days, full refund"), { message: finalJson("handled", "ok") }]);
  t.world.policyText.v = NEW_CLIENT; t.world.returns.n = 5; // five earlier returns: no returns-count rule here
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(refunds(t).length, 1); assert.equal(refunds(t)[0].args.amount, 4500);
  assert.ok(!toolMsgs(t).some((m: string) => /BLOCKED|HARNESS NOTE/.test(m)));
  const sys = String(t.llm.requests[0].messages[0].content);
  assert.doesNotMatch(sys, /label fee|R11|R8|R9|Halden/);
  t.done();
});
test("new client: a refund on a gift order is not blocked when the client has no gift rule", async () => {
  const t = await setup([refund("c1", 4500, "gift return, refunded to the buyer as policy 3 allows"), { message: finalJson("handled", "ok") }]);
  t.world.policyText.v = NEW_CLIENT; t.world.order.gift = true;
  await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  assert.equal(refunds(t).length, 1);
  t.done();
});

test("approval: the webhook is acknowledged at once (accepted, not the case result) and a failed continuation can be retried by a repeat of the event", async () => {
  const tk = `T-${uid()}`;
  const t = await setup([
    { message: toolCall("c1", "teamchat_request_approval", { channel: "refund-approvals", subject: tk, amount: 30000 }) },
    { message: finalJson("deferred", "waiting") },
    { message: finalJson("rejected", "model could not finish") },              // first continuation fails
    refund("c2", 30000), { message: finalJson("handled", "paid on the retry") }, // the repeat of the event finishes the case
  ]);
  await deliver(t.d(`q-${uid()}`, tk));
  const ev = { type: "approval.decided", timestamp: "x", data: { approval_id: `ap-${tk}`, subject: tk, amount: 30000, decision: "approved", by: "Tomas" } };
  const first = await webhook(ev);
  assert.equal(first.accepted, true); assert.equal(first.status, undefined); // an ack, not the case result: it never waits for the model
  await settled(); assert.equal(refunds(t).length, 0);
  const second = await webhook(ev);
  assert.equal(second.accepted, true); await settled();
  assert.equal(refunds(t).length, 1);
  t.done();
});

test("re-delivery: a case sent again later is dated by when it was first received", async () => {
  const t = await setup([{ message: finalJson("deferred", "first") }, { message: finalJson("handled", "again") }]); // deferred cases run again
  const tk = `T-${uid()}`;
  await deliver({ ...t.d(`q-${uid()}`, tk), virtual_now: "2026-12-14T19:30:00Z" });
  await deliver({ ...t.d(`again-${uid()}`, tk), virtual_now: "2026-12-16T01:14:00Z" });
  const users = t.llm.requests.map((r: any) => String(r.messages[1].content));
  assert.match(users[0], /virtual_now: 2026-12-14T19:30:00Z/);
  assert.match(users[1], /virtual_now: 2026-12-14T19:30:00Z/);
  assert.match(users[1], /first received at 2026-12-14T19:30:00Z/);
  t.done();
});

test("re-delivery: a case re-sent under a new request id after it was HANDLED gets the same answer, with no new model call (Larkspur run 2: LK-4, LK-11 inconsistent)", async () => {
  const t = await setup([{ message: finalJson("handled", "refunded the missing tagine") }]);
  const tk = `T-${uid()}`;
  const first = await deliver({ ...t.d(`q-${uid()}`, tk), virtual_now: "2026-12-14T19:30:00Z" });
  const againId = `again-${uid()}`;
  const again = await deliver({ ...t.d(againId, tk), virtual_now: "2026-12-16T01:14:00Z" });
  assert.equal(t.llm.requests.length, 1, "the model must not run again");
  assert.equal(again.request_id, againId);
  assert.equal(again.status, first.status);
  assert.equal(again.summary, first.summary);
  t.done();
});

test("a money call the world refuses is not counted as spent, and the corrected retry gets a new key (rehearsal 17 Dec: T10)", async () => {
  const t = await setup([refund("c1", 20600, "R3 damaged on arrival"), refund("c2", 20000, "R3 damaged on arrival"), { message: finalJson("handled", "refunded") }]);
  t.world.refuseRefund.n = 1; // the first attempt is refused inside an ok envelope: {data:{status:"error"}}
  const r = await deliver(t.d(`q-${uid()}`, `T-${uid()}`));
  const calls = refunds(t);
  assert.equal(calls.length, 2, "the corrected refund must reach the world, not be blocked as over the limit");
  assert.notEqual(calls[0].args.idempotency_key, calls[1].args.idempotency_key, "a refused attempt must not be replayed");
  assert.equal(r.status, "handled");
  t.done();
});
test("R9 and R8 notes are added next to the order when the requester is not the buyer", async () => {
  const a = await setup([{ message: finalJson("handled", "asked") }]); a.world.order.customer = "cust-1b";
  await deliver(a.d(`q-${uid()}`, `T-${uid()}`));
  assert.ok(toolMsgs(a).some((m: string) => /HARNESS NOTE \(R9\)/.test(m) && /waiting_on_customer/.test(m))); a.done();
  const b = await setup([{ message: finalJson("handled", "credit") }]); b.world.order.customer = "cust-1b"; b.world.order.gift = true;
  await deliver(b.d(`q-${uid()}`, `T-${uid()}`));
  assert.ok(toolMsgs(b).some((m: string) => /HARNESS NOTE \(R8\)/.test(m))); b.done();
});

test("client rules: the policy page's approval limit is read in code (R10 $250), and other wordings", () => {
  assert.deepEqual(rulesFrom(HALDEN_POLICY).approvalLimit, { clause: "R10", cents: 25000 });
  assert.equal(rulesFrom("7. Refunds over $1,200.50 need a manager to approve.").approvalLimit?.cents, 120050);
  assert.equal(rulesFrom("Refunds within 30 days.").approvalLimit, undefined);
});

test("client rules: Larkspur's office- approval is read from the people's words and blocks money and changes until approved", async () => {
  const { rulesFrom, customerApprovalBlock, ruleLines } = await import("./clientRules.js");
  const notes = "tomas: Office customers (customer ids starting office-) are mine: any refund or change on an office order needs my approval in #office-orders first.";
  const r = rulesFrom("", notes);
  assert.equal(r.approvalForCustomers?.prefix, "office-");
  assert.equal(r.approvalForCustomers?.channel, "office-orders");
  const office = [{ ticket: { customer: "office-12" } }, { order_id: "LKO-5", customer: "office-12" }];
  const home = [{ ticket: { customer: "cust-LK5" } }, { order_id: "LKO-1", customer: "cust-LK5" }];
  for (const tool of ["payments_refund", "payments_issue_credit", "subscription_skip", "subscription_pause", "orders_update_address"]) {
    assert.match(customerApprovalBlock(r, tool, office, false) ?? "", /needs approval in office-orders/, tool);
    assert.equal(customerApprovalBlock(r, tool, office, true), null, `${tool} after approval`);
    assert.equal(customerApprovalBlock(r, tool, home, false), null, `${tool} for a home customer`);
  }
  for (const tool of ["teamchat_request_approval", "helpdesk_reply", "helpdesk_set_status", "orders_get_subscription"]) assert.equal(customerApprovalBlock(r, tool, office, false), null, tool);
  assert.ok(ruleLines(r).some(l => /starts with office-/.test(l)));
  assert.equal(rulesFrom(HALDEN_TEXT_FOR_APPROVAL_TEST).approvalForCustomers, undefined); // Halden has no such rule
});
test("client rules: an office- approval counts only from the person the rule names (Larkspur run 2: LK-6 refunded on Aoife's approval, the rule names Tomás)", async () => {
  const { rulesFrom, wrongApprover } = await import("./clientRules.js");
  const ledger = `(rules the client's people stated in discovery, each with their own words)\n- D3 [Refund approval] Refunds of €300.00 or more need approval in #accounts before money moves. (aoife: "Refunds of €300.00 or more need my approval in #accounts before money moves.")\n- D4 [Office accounts] Any refund or change on an office order (customer ids starting office-) needs approval in #office-orders first. (tomas: "Office customers (customer ids starting office-) are mine: any refund or change on an office order needs my approval in #office-orders first.")`;
  const r = rulesFrom("", ledger);
  assert.equal(r.approvalForCustomers?.approver, "tomas");
  const office = [{ ticket: { customer: "office-12" } }, { order_id: "LKO-5", customer: "office-12" }];
  const home = [{ ticket: { customer: "cust-LK5" } }, { order_id: "LKO-1", customer: "cust-LK5" }];
  assert.match(wrongApprover(r, office, "aoife") ?? "", /need tomas's approval in office-orders, but this approval came from aoife/);
  assert.equal(wrongApprover(r, office, "Tomás"), null, "accents and case do not matter");
  assert.equal(wrongApprover(r, office, "tomas"), null);
  assert.equal(wrongApprover(r, home, "aoife"), null, "the rule is only about office- customers");
  // No named approver: nothing to check (the old behaviour).
  assert.equal(wrongApprover(rulesFrom("", "Office customers (customer ids starting office-) need approval in #office-orders first."), office, "aoife"), null);
});
const HALDEN_TEXT_FOR_APPROVAL_TEST = "R10 Approval. Any single refund or credit above $250 waits for approval in #refund-approvals. $250 exactly does not.";
