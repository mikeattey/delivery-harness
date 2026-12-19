import { test } from "node:test";
import assert from "node:assert/strict";
import { describe, submitOrder, deliver, orderStatus } from "./handlers.js";
import { store } from "./store.js";
const require_store = () => ({ store });

const order = { order_id: `t-${Date.now()}`, run_id: "r1", kind: "new_product", client_name: "x", request_text: "y", world: { mcp_url: "synthetic" }, virtual_now: "2026-12-15T00:00:00Z" };

test("describe", () => assert.equal(describe().contract_version, "1"));
test("submit_order idempotent", () => {
  const a = submitOrder(order), b = submitOrder(order);
  assert.deepEqual(a, b); assert.equal(a.accepted, true);
  assert.equal(orderStatus({ order_id: order.order_id }).state, "queued");
});
test("deliver idempotent on request_id", async () => {
  const d = { product_id: "p", request_id: `q-${Date.now()}`, kind: "ticket.created", virtual_now: "x", payload: {} };
  assert.deepEqual(await deliver(d), await deliver(d));
});
test("deliver rejects missing fields", async () => assert.equal((await deliver({ request_id: "z" })).status, "rejected"));

test("a new run reusing an order id is not a repeat; the same run repeating is", () => {
  const id = `reuse-${Date.now()}`;
  const o1 = { ...order, order_id: id, run_id: "runA" };
  const a = submitOrder(o1), b = submitOrder(o1);
  assert.deepEqual(a, b);
  const { store } = require_store();
  store.putDelivery(`d-${id}`, id, "ticket.created", {}, { status: "handled" });
  store.putVersion(id, { version: "1.1.0", changes: [{ id: "old-change", text: "old" }] } as any, "green");
  store.switchTo(id, "1.1.0");
  submitOrder({ ...o1, run_id: "runB" });
  assert.equal(store.liveVersion(id).version, "1.0.0"); // the old run's change order is not live in the new run
  assert.equal(store.getOrder(id)?.run_id, "runB");      // replaced by the new run's order
  assert.equal(store.getDelivery(`d-${id}`), undefined); // the old run's cached results are gone
});

test("a new run forgets the last run's first-seen times and paid notes for that product", () => {
  const id = `notes-${Date.now()}`;
  store.putConfig(`firstseen|${id}|ticket.created|{"ticket_id":"T1"}`, "2026-03-09T07:00:00Z");
  store.putConfig(`paid|${id}|payments_refund|O1|1250`, "T1");
  store.putConfig(`paid|other-${id}|payments_refund|O1|1250`, "T1");
  store.resetProduct(id);
  assert.equal(store.getConfig(`firstseen|${id}|ticket.created|{"ticket_id":"T1"}`), undefined);
  assert.equal(store.getConfig(`paid|${id}|payments_refund|O1|1250`), undefined);
  assert.equal(store.getConfig(`paid|other-${id}|payments_refund|O1|1250`), "T1"); // another product keeps its notes
});

test("an approval id left over from another product is replaced; the same id for the same ticket keeps its state", async () => {
  // Larkspur: ap_1 for LK-5 collided with Halden's ap_1 (TK-102, already decided), so LK-5's approval was ignored.
  const id = `ap_c${Date.now()}`;
  store.putApproval(id, "TK-102", "halden-x", "TK-102");
  assert.ok(store.claimApproval(id));
  store.putApproval(id, "LK-5", "larkspur-x", "LK-5");
  const a = store.getApproval(id)!;
  assert.equal(a.ticket_id, "LK-5"); assert.equal(a.product_id, "larkspur-x"); assert.equal(a.state, "waiting");
  assert.ok(store.claimApproval(id));
  store.putApproval(id, "LK-5", "larkspur-x", "LK-5"); // a replay of the same request must not reopen it
  assert.equal(store.getApproval(id)!.state, "decided");
});
