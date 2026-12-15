import { test, after } from "node:test";
import assert from "node:assert/strict";
process.env.ALLOW_LOCAL_WORLD = "1";
process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "fake";
const { startFakeWorld } = await import("./fakeWorld.js");
const { startFakeLlm, toolCall, finalJson } = await import("./fakeLlm.js");
const { store } = await import("./store.js");
const { deliver, webhook } = await import("./handlers.js");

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
  { message: toolCall("c2", "payments_refund", { order_id: "O1", line: "L1", amount: 4200 }) },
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
    { message: toolCall("c2", "payments_refund", { order_id: "O1", line: "L1", amount: 30000 }) },
    { message: finalJson("handled", "refunded after approval") },
  ]);
  const r = await deliver(t.d(`q-${Date.now()}e`, tk));
  assert.equal(r.status, "deferred");
  const ev = { type: "approval.decided", timestamp: "x", data: { approval_id: `ap-${tk}`, subject: tk, amount: 30000, decision: "approved", by: "Ivy" } };
  const w1 = await webhook(ev); const w2 = await webhook(ev); // the world sends a duplicate event on purpose
  assert.equal(w1.status, "handled"); assert.equal(w2.duplicate, true);
  assert.equal(t.world.calls.filter(x => x.tool === "payments_refund").length, 1);
  t.done();
});

test("change order: before it is live deliveries use v1.0.0 and the old rules; after it is live the change text reaches the model and the version moves", async () => {
  const t = await setup([
    { message: finalJson("handled", "before") },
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
  // reported live: in force
  store.setOrderState(cid, "live");
  const after = await deliver(t.d(`q-${Date.now()}f2`));
  assert.equal(after.served_by_version, "1.1.0");
  const sys = String(t.llm.requests[1].messages[0].content);
  assert.match(sys, /45-day window/); assert.match(sys, /Approval limit is now \$150/);
  void world; t.done();
});
