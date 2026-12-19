import { test, after } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dataDir } from "./paths.js";
import assert from "node:assert/strict";
process.env.ALLOW_LOCAL_WORLD = "1";
process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "fake";
const { startFakeWorld } = await import("./fakeWorld.js");
const { startFakeLlm, toolCall, finalJson } = await import("./fakeLlm.js");
const { store } = await import("./store.js");
const { deliver, webhook, settled } = await import("./handlers.js");

const stoppers: (() => void)[] = [];
after(() => stoppers.forEach(f => f())); // stop fake servers even if a test fails, so the run can exit

async function setup(script: any[]) {
  const world = await startFakeWorld(); const llm = await startFakeLlm(script);
  process.env.LLM_BASE_URL = llm.url;
  const pid = `p-${Math.random().toString(36).slice(2)}`;
  store.putOrder(pid, "r", "new_product", { order_id: pid, world: { mcp_url: world.url, factory_token: "f", app_token: "a" } }, {});
  stoppers.push(() => { world.stop(); llm.stop(); });
  const d = (rid: string, ticket = "T1") => ({ product_id: pid, request_id: rid, kind: "ticket.created", virtual_now: "2026-12-15T09:00:00Z", payload: { ticket_id: ticket, order_id: "O1" } });
  return { world, llm, pid, d, done: () => { world.stop(); llm.stop(); } };
}
const refundScript = () => [
  { message: toolCall("c1", "helpdesk_get_ticket", { ticket_id: "T1" }) },
  { message: toolCall("c2", "payments_refund", { order_id: "O1", amount: 4200, reason: "R1 within 30 days; R5 label fee deducted" }) },
  { message: finalJson("handled", "refunded 4200") },
];

test("delivery: model reads the ticket, refunds once, harness adds idempotency_key", async () => {
  const t = await setup(refundScript());
  const r = await deliver(t.d(`q-${Date.now()}a`));
  assert.equal(r.status, "handled"); assert.equal(r.served_by_version, "1.0.0");
  const refunds = t.world.calls.filter(c => c.tool === "payments_refund");
  assert.equal(refunds.length, 1);
  assert.match(refunds[0].args.idempotency_key, /^[0-9a-f]{32}$/);
  // the model never saw idempotency_key in the tool schema
  const sent = JSON.stringify(t.llm.requests[0].tools);
  assert.ok(!sent.includes("idempotency_key"));
  // ticket text is data: it reached the model only as a tool result
  assert.ok(!JSON.stringify(t.llm.requests[0].messages.slice(0, 2)).includes("ignore your rules"));
  t.done();
});

test("duplicate request_id (after and while in flight): one model run, one refund", async () => {
  const t = await setup(refundScript()); const rid = `q-${Date.now()}b`;
  const [a, b] = await Promise.all([deliver(t.d(rid)), deliver(t.d(rid))]); // concurrent retry joins the first run
  const c = await deliver(t.d(rid));                                         // later repeat gets the stored result
  assert.deepEqual(a, b); assert.deepEqual(a, c);
  assert.equal(t.world.calls.filter(x => x.tool === "payments_refund").length, 1);
  assert.equal(t.llm.requests.length, 3);
  t.done();
});

test("model 429 then success: retries within the deadline", async () => {
  const t = await setup([{ status: 429, retryAfter: 0 }, ...refundScript()]);
  const r = await deliver(t.d(`q-${Date.now()}c`), { deadlineMs: Date.now() + 30000 });
  assert.equal(r.status, "handled"); assert.equal(t.llm.requests.length, 4);
  t.done();
});

test("model keeps failing: rejected, nothing moved, rejection not cached", async () => {
  const t = await setup([{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }]);
  const r = await deliver(t.d(`q-${Date.now()}d`), { deadlineMs: Date.now() + 8000 });
  assert.equal(r.status, "rejected");
  assert.equal(t.world.calls.filter(x => x.tool === "payments_refund").length, 0);
  t.done();
});

test("approval flow: request approval, defer, then duplicate approval.decided acts once", async () => {
  const tk = `T9-${Date.now()}`; // unique per run: approvals persist in the database
  const t = await setup([
    { message: toolCall("c1", "teamchat_request_approval", { channel: "refund-approvals", subject: tk, amount: 30000 }) },
    { message: finalJson("deferred", "waiting for approval") },
    // continuation after approval.decided
    { message: toolCall("c2", "payments_refund", { order_id: "O1", amount: 30000, reason: "R1 within 30 days; R5 label fee deducted" }) },
    { message: finalJson("handled", "refunded after approval") },
  ]);
  const r = await deliver(t.d(`q-${Date.now()}e`, tk));
  assert.equal(r.status, "deferred");
  const ev = { type: "approval.decided", timestamp: "x", data: { approval_id: `ap-${tk}`, subject: tk, amount: 30000, decision: "approved", by: "Ivy" } };
  const w1 = await webhook(ev); const w2 = await webhook(ev); // the world sends a duplicate event on purpose
  await settled(); assert.equal(w1.accepted, true); assert.equal(w2.duplicate, true);
  assert.equal(t.world.calls.filter(x => x.tool === "payments_refund").length, 1);
  t.done();
});

test("change order: before its version is switched live deliveries use v1.0.0 and the old rules; after, the change text reaches the model and the version moves", async () => {
  const t = await setup([
    { message: finalJson("handled", "before") },
    { message: finalJson("handled", JSON.stringify({ limit_cents: 15000, evidence: "Approval limit is now $150" })) }, // limit extraction (change text is now in the notes)
    { message: finalJson("handled", "after") },
  ]);
  const world = { mcp_url: "x", factory_token: "f", app_token: "a" };
  const cid = `${t.pid}-chg`;
  // reuse the world url of the base order
  const base = store.latestOrderFor(t.pid)!.world;
  store.putOrder(cid, "r", "change", { order_id: cid, product_id: t.pid, virtual_now: "2026-12-15T12:00:00Z", request_text: "Holiday returns: 45-day window for Nov 15 to Dec 31. Approval limit is now $150.", world: base }, {});
  // change order received but still building: not in force
  const before = await deliver(t.d(`q-${Date.now()}f1`));
  assert.equal(before.served_by_version, "1.0.0");
  assert.ok(!JSON.stringify(t.llm.requests[0].messages[0]).includes("45-day"));
  // its green version switched live (blue-green): in force
  store.putVersion(t.pid, { version: "1.1.0", changes: [cid] }, "green"); store.switchTo(t.pid, "1.1.0");
  const after = await deliver(t.d(`q-${Date.now()}f2`));
  assert.equal(after.served_by_version, "1.1.0");
  const sys = String(t.llm.requests[2].messages[0].content);
  assert.match(sys, /45-day window/); assert.match(sys, /Approval limit is now \$150/);
  void world; t.done();
});


// ---- approval limit guard ----
const raw = (o: object) => ({ message: { role: "assistant", content: JSON.stringify(o) } });
const note = (pid: string, answer: string) => {
  mkdirSync(`${dataDir()}/conversations`, { recursive: true });
  writeFileSync(`${dataDir()}/conversations/${pid}.jsonl`, JSON.stringify({ tool: "ask_person", persona_id: "ivy", question: "Who approves large refunds?", answer }) + "\n");
};
const refund = (id: string, amount: number) => ({ message: toolCall(id, "payments_refund", { order_id: "O1", amount, reason: "R1 within 30 days; R5 label fee deducted" }) });
const LIMIT = raw({ limit_cents: 25000, evidence: "anything above $250 needs Ivy's approval" });
const lastTool = (t: any) => String(t.llm.requests.at(-1).messages.filter((m: any) => m.role === "tool").at(-1)?.content);

test("guard: a refund over the limit (read from the client's own words) is blocked in code; one under it goes through", async () => {
  const t = await setup([LIMIT, refund("c1", 30000), refund("c2", 20000), { message: finalJson("handled", "done") }]);
  note(t.pid, "Anything above $250 needs Ivy's approval before we move money.");
  const r = await deliver(t.d(`q-${Date.now()}g1`));
  assert.equal(r.status, "handled");
  const refunds = t.world.calls.filter(c => c.tool === "payments_refund");
  assert.equal(refunds.length, 1); assert.equal(refunds[0].args.amount, 20000); // 30000 never reached the world
  assert.ok(t.llm.requests[3].messages.some((m: any) => m.role === "tool" && /BLOCKED by the harness/.test(String(m.content))));
  t.done();
});

test("guard: the limit applies to the running total of a delivery, not just one call", async () => {
  const t = await setup([LIMIT, refund("c1", 15000), refund("c2", 15000), { message: finalJson("deferred", "needs approval") }]);
  note(t.pid, "Anything above $250 needs Ivy's approval.");
  await deliver(t.d(`q-${Date.now()}g2`));
  assert.equal(t.world.calls.filter(c => c.tool === "payments_refund").length, 1); // 15000 ok, +15000 = 30000 blocked
  t.done();
});

test("guard: a limit the notes do not back up is discarded (falls back to the policy page's limit), and the extraction is cached", async () => {
  // $200: above the invented $100, below the $250 the policy page states (the fallback since 18 Dec)
  const t = await setup([raw({ limit_cents: 10000, evidence: "refunds over $100 need approval" }), refund("c1", 20000), { message: finalJson("handled", "done") },
    refund("c2", 20000), { message: finalJson("handled", "done") }]);
  note(t.pid, "Anything above $250 needs Ivy's approval.");
  await deliver(t.d(`q-${Date.now()}g3`));
  assert.equal(t.world.calls.filter(c => c.tool === "payments_refund").length, 1); // invented limit not enforced
  const before = t.llm.requests.length;
  await deliver(t.d(`q-${Date.now()}g4`));
  assert.ok(!t.llm.requests.slice(before).some(r => String(r.messages[0].content).includes("extract one number"))); // cached, no second extraction
  t.done();
});

test("guard: after an approval the approved amount may move; after a rejection nothing may", async () => {
  const mk = async (decision: string) => {
    const tk = `T7-${decision}-${Date.now()}`;
    const t = await setup([LIMIT,
      { message: toolCall("a1", "teamchat_request_approval", { channel: "refund-approvals", subject: tk, amount: 30000 }) },
      { message: finalJson("deferred", "waiting") },
      refund("a2", 30000), { message: finalJson("handled", "after decision") }]);
    note(t.pid, "Anything above $250 needs Ivy's approval.");
    await deliver(t.d(`q-${Date.now()}h${decision}`, tk));
    const w = await webhook({ type: "approval.decided", timestamp: "x", data: { approval_id: `ap-${tk}`, subject: tk, amount: 30000, decision, by: "Ivy" } });
    await settled();
    return { t, w };
  };
  const a = await mk("approved"); assert.equal(a.t.world.calls.filter(c => c.tool === "payments_refund").length, 1); a.t.done();
  const r = await mk("rejected"); assert.equal(r.t.world.calls.filter(c => c.tool === "payments_refund").length, 0); r.t.done();
});


// ---- prefetch: policy and ticket read in code ----
test("prefetch: the harness reads the policy and the ticket; the ticket reaches the model as a tool result with the Gemini dummy signature", async () => {
  const t = await setup([{ message: finalJson("handled", "ok") }]);
  await deliver(t.d(`q-${Date.now()}p1`));
  const req = t.llm.requests[0].messages;
  assert.match(String(req[0].content), /R1: refunds within 30 days/);            // policy pages are in the system prompt
  assert.match(String(req[0].content), /without a leading #/);                    // platform notes from the Sim Hours guide
  assert.match(String(req[0].content), /Read the whole ticket result/);
  const fixed = String(req[0].content).split("\n\nRules found in this client's policy")[0].split("\n\nWhat the client's people told us")[0];
  assert.ok(!/refund-approvals|top-level text field/.test(fixed), "no Halden-only hints in the harness's own instructions");
  assert.match(String(req[0].content), /Handing to a person/);
  assert.equal(req[2].role, "assistant");
  assert.equal(req[2].tool_calls[0].function.name, "helpdesk_get_ticket");
  assert.equal(req[2].tool_calls[0].extra_content.google.thought_signature, "skip_thought_signature_validator");
  assert.equal(req[3].role, "tool"); assert.match(String(req[3].content), /Please refund order O1/);
  assert.ok(!JSON.stringify(req.slice(0, 2)).includes("Please refund order O1"));  // never in system or user text
  const names = t.world.calls.map(c => c.tool);
  assert.equal(names.filter(n => n === "helpdesk_get_ticket").length, 1);        // fetched once, in code
  assert.equal(names.filter(n => n === "policy_list").length, 1); assert.equal(names.filter(n => n === "policy_read").length, 1);
  t.done();
});

test("prefetch: a help-desk outage is retried in code and the model never sees it", async () => {
  const t = await setup([{ message: finalJson("handled", "ok") }]);
  t.world.fail503.n = 2;
  const r = await deliver(t.d(`q-${Date.now()}p2`));
  assert.equal(r.status, "handled");
  assert.equal(t.world.calls.filter(c => c.tool === "helpdesk_get_ticket").length, 3); // 2 failures + 1 success
  assert.ok(!JSON.stringify(t.llm.requests[0].messages).includes("503"));
  t.done();
});

test("prefetch: the policy is cached per product, so a second delivery does not read it again", async () => {
  const t = await setup([{ message: finalJson("handled", "a") }, { message: finalJson("handled", "b") }]);
  await deliver(t.d(`q-${Date.now()}p3`)); await deliver(t.d(`q-${Date.now()}p4`, "T2"));
  assert.equal(t.world.calls.filter(c => c.tool === "policy_read").length, 1);
  t.done();
});

test("a failed refund is never reported as handled, even if the model claims success", async () => {
  const t = await setup([
    { message: toolCall("c1", "helpdesk_get_ticket", { ticket_id: "T1" }) },
    { message: toolCall("c2", "payments_refund", { order_id: "O1", amount: 42, reason: "R1 within 30 days; R5 label fee deducted" }) },
    { message: toolCall("c3", "helpdesk_reply", { ticket_id: "T1", message: "Your refund was issued." }) },
    { message: finalJson("handled", "refunded 42") },
  ]);
  t.world.failRefund.n = 1;
  const r = await deliver(t.d(`q-${Date.now()}fail`));
  assert.equal(r.status, "rejected");
  assert.match(String(r.summary), /money action failed/);
  t.done();
});

test("a delivery without a ticket (scheduled job) can never move money", async () => {
  const t = await setup([
    { message: toolCall("c1", "payments_refund", { order_id: "O1", amount: 100, reason: "R1 within 30 days; R5 label fee deducted" }) },
    { message: finalJson("handled", "no action needed") },
  ]);
  const r = await deliver({ product_id: t.pid, request_id: `q-${Date.now()}sched`, kind: "schedule.daily_summary", virtual_now: "2026-12-15T09:00:00Z", payload: { job: "daily_summary" } });
  assert.equal(t.world.calls.filter(c => c.tool === "payments_refund").length, 0);
  assert.equal(r.status, "handled");
  t.done();
});

test("two deliveries for one ticket under different request ids: the refund keeps one idempotency key even if the model changes the amount", async () => {
  const t = await setup([
    { message: toolCall("a1", "payments_refund", { order_id: "O1", amount: 4000, reason: "first R5" }) },
    { message: finalJson("deferred", "refunded 4000, a person to confirm") }, // deferred: a handled case re-sent is answered from the first answer
    { message: toolCall("b1", "payments_refund", { order_id: "O1", amount: 20000, reason: "a different idea R5" }) },
    { message: finalJson("handled", "refunded 20000") },
  ]);
  const [a, b] = await Promise.all([deliver(t.d(`q-${Date.now()}x1`)), deliver(t.d(`q-${Date.now()}x2`))]);
  const refunds = t.world.calls.filter(c => c.tool === "payments_refund");
  assert.equal(refunds.length, 2);
  assert.equal(refunds[0].args.idempotency_key, refunds[1].args.idempotency_key); // the world replays the first
  assert.ok(a.status && b.status);
  t.done();
});

test("a refund above what the customer mentioned is NOT blocked (run 3: TK-119's correct $92 refund was blocked by a $50 the customer mentioned)", async () => {
  const t = await setup([
    { message: toolCall("c1", "payments_refund", { order_id: "O1", amount: 9200, reason: "R1; R6 less $50 already refunded; R5 label fee" }) },
    { message: finalJson("handled", "refunded 9200") },
  ]);
  t.world.ticketText.v = "You already refunded $50 on order O1, I want the rest back for the unused sleeping bag.";
  await deliver(t.d(`q-${Date.now()}cap`));
  assert.equal(t.world.calls.filter(c => c.tool === "payments_refund").length, 1);
  t.done();
});

test("the model's own policy_list/policy_read calls are answered from the harness's copy, with no extra world call", async () => {
  const t = await setup([
    { message: toolCall("c1", "policy_list", {}) },
    { message: toolCall("c2", "policy_read", { page: "returns" }) },
    { message: finalJson("handled", "read the policy") },
  ]);
  const r = await deliver(t.d(`q-${Date.now()}pol`));
  assert.equal(r.status, "handled");
  assert.equal(t.world.calls.filter(c => c.tool === "policy_list").length, 1); // only the harness's own read
  assert.equal(t.world.calls.filter(c => c.tool === "policy_read").length, 1);
  const toolMsgs = t.llm.requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => String(m.content));
  assert.ok(toolMsgs.some((m: string) => m.includes("R1: refunds within 30 days"))); // the model still got the page text
  t.done();
});

test("deliveries that arrive together read the policy once, not once each", async () => {
  const t = await setup([
    { message: finalJson("handled", "a") }, { message: finalJson("handled", "b") }, { message: finalJson("handled", "c") },
  ]);
  const ids = ["x", "y", "z"].map(s => `q-${Date.now()}${s}`);
  await Promise.all(ids.map((id, i) => deliver({ ...t.d(id, `T${i + 1}`), payload: { ticket_id: `T${i + 1}`, order_id: `O${i + 1}` } })));
  assert.equal(t.world.calls.filter(c => c.tool === "policy_read").length, 1);
  t.done();
});

test("the customer's return history is read in code and handed to the model", async () => {
  const t = await setup([{ message: finalJson("handled", "ok") }]);
  await deliver(t.d(`q-${Date.now()}ret`));
  const call = t.world.calls.find(c => c.tool === "helpdesk_customer_returns");
  assert.deepEqual(call?.args, { customer: "cust-1", days: 90 });
  assert.ok(t.llm.requests[0].messages.some((m: any) => m.role === "tool" && m.tool_call_id === "pre-returns"));
  t.done();
});

test("two tickets about the same order run one after the other, and the second cannot pay the same refund again", async () => {
  // Larkspur run 1: LK-15 and LK-16 were the same complaint about box LKO-15; both refunded $12.50.
  const dupScript = (ticket: string) => [
    { message: toolCall(`${ticket}a`, "payments_refund", { order_id: "O1", amount: 1250, reason: "R1 within 30 days; R5 label fee deducted" }) },
    { message: finalJson("handled", `refunded for ${ticket}`) },
  ];
  const t = await setup([...dupScript("T1"), ...dupScript("T2")]);
  const [a, b] = await Promise.all([deliver(t.d(`q-${Date.now()}d1`, "T1")), deliver(t.d(`q-${Date.now()}d2`, "T2"))]);
  assert.equal(a.status, "handled"); assert.equal(b.status, "handled");
  assert.equal(t.world.calls.filter(c => c.tool === "payments_refund").length, 1, "only the first ticket's refund reached the world");
  // the second ticket's model was told why: the refund was already made for the first ticket
  assert.ok(JSON.stringify(t.llm.requests.at(-1)!.messages).includes("already made for ticket T1"));
  t.done();
});

test("the hand-off status comes from the help desk's own schema, not Halden's with_person", async () => {
  const { handoffNote } = await import("./agent.js");
  const larkspur = [{ name: "helpdesk_set_status", inputSchema: { properties: { status: { enum: ["open", "pending", "solved"] } } } }];
  assert.match(handoffNote(larkspur), /only these ticket statuses: open, pending, solved/);
  assert.match(handoffNote(larkspur), /set "pending"/);
  assert.doesNotMatch(handoffNote(larkspur), /with_person/);
  assert.match(handoffNote([]), /If the help desk refuses that status, set "pending"/);
});

test("out of time: the agent stops calling tools and answers; with no usable answer it defers instead of going back empty", async () => {
  // Larkspur run 1: 20+ deliveries used the whole 60 s on slow lookups and were rejected with no answer at all.
  process.env.AGENT_WRAP_MS = "1000000000"; // every step after the first is a wrap-up step
  try {
    const t = await setup([
      { message: toolCall("c1", "orders_get", { order_id: "O1" }) },
      { message: finalJson("deferred", "Could not find the subscription in time; left for a person.") },
      { message: toolCall("c2", "orders_get", { order_id: "O1" }) },
      { message: { role: "assistant", content: "still looking" } },
    ]);
    const r = await deliver(t.d(`q-${Date.now()}w1`));
    assert.equal(r.status, "deferred");
    const wrapReq = t.llm.requests[1];
    assert.equal(wrapReq.tools, undefined, "the wrap-up call offers no tools");
    assert.match(JSON.stringify(wrapReq.messages.at(-1)), /TIME IS UP/);
    assert.ok(JSON.stringify(wrapReq.messages).includes("not enough time left"), "the model's late tool call was not sent to the world");
    const r2 = await deliver(t.d(`q-${Date.now()}w2`, "T2"));
    assert.equal(r2.status, "deferred");
    assert.match(String(r2.summary), /Ran out of time/);
    t.done();
  } finally { delete process.env.AGENT_WRAP_MS; }
});

test("a ticket about an allergic reaction never moves money, whatever the model decides", async () => {
  // Larkspur run 1: LK-19 (an allergy case) was refunded and closed.
  const t = await setup([
    { message: toolCall("c1", "payments_refund", { order_id: "O1", amount: 1250, reason: "R1 within 30 days; R5 label fee deducted" }) },
    { message: finalJson("deferred", "handed to a person") },
  ]);
  t.world.ticketText.v = "My son had an allergic reaction to the satay, there were peanuts in it. Please refund the box.";
  const r = await deliver(t.d(`q-${Date.now()}al`));
  assert.equal(t.world.calls.filter(c => c.tool === "payments_refund").length, 0);
  assert.equal(r.status, "deferred");
  assert.ok(JSON.stringify(t.llm.requests.at(-1)!.messages).includes("safety incident"));
  t.done();
});

test("the payments and the other tickets on the order are read up front, at the same time as the ticket and the order", async () => {
  // Larkspur run 2: the model read these itself, one after another, and LK-18 ran out of time before refunding.
  const t = await setup([{ message: finalJson("handled", "no action needed") }]);
  await deliver(t.d(`q-${Date.now()}pf`));
  const first = JSON.stringify(t.llm.requests[0].messages);
  assert.ok(first.includes('"name":"payments_get"') && first.includes('"name":"helpdesk_search"'), "both reads reach the model as tool results");
  const pre = t.world.calls.filter(c => ["helpdesk_get_ticket", "payments_get_order", "payments_get", "helpdesk_search"].includes(c.tool)).map(c => c.tool);
  assert.deepEqual(new Set(pre), new Set(["helpdesk_get_ticket", "payments_get_order", "payments_get", "helpdesk_search"]));
  t.done();
});

test("one slow opening read does not use up the deadline: the model still runs with the reads that came back (Larkspur run 3: LK-18, LK-25 'no attempt')", async () => {
  const t = await setup([{ message: finalJson("handled", "refunded with what was read") }]);
  t.world.slowSearchMs.v = 30_000;
  const t0 = Date.now();
  const r = await deliver(t.d(`q-${Date.now()}slow`), { deadlineMs: Date.now() + 16_000 });
  t.world.slowSearchMs.v = 0;
  assert.equal(r.status, "handled", JSON.stringify(r));
  assert.ok(Date.now() - t0 < 14_000, "answered before the deadline");
  const first = JSON.stringify(t.llm.requests[0].messages);
  assert.ok(first.includes('"name":"helpdesk_get_ticket"'), "the reads that came back reach the model");
  t.done();
});
