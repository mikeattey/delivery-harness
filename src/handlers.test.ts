import { test } from "node:test";
import assert from "node:assert/strict";
import { describe, submitOrder, deliver, orderStatus } from "./handlers.js";

const order = { order_id: `t-${Date.now()}`, run_id: "r1", kind: "new_product", client_name: "x", request_text: "y", world: { mcp_url: "synthetic" }, virtual_now: "2026-12-15T00:00:00Z" };

test("describe", () => assert.equal(describe().contract_version, "1"));
test("submit_order idempotent", () => {
  const a = submitOrder(order), b = submitOrder(order);
  assert.deepEqual(a, b); assert.equal(a.accepted, true);
  assert.equal(orderStatus({ order_id: order.order_id }).state, "queued");
});
test("deliver idempotent on request_id", () => {
  const d = { product_id: "p", request_id: `q-${Date.now()}`, kind: "ticket.created", virtual_now: "x", payload: {} };
  assert.deepEqual(deliver(d), deliver(d));
});
test("deliver rejects missing fields", () => assert.equal(deliver({ request_id: "z" }).status, "rejected"));
