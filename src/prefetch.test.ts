import { test } from "node:test";
import assert from "node:assert/strict";
const { argName, policyIds } = await import("./prefetch.js");

test("argName: uses the preferred name when the schema has it, else the single required argument", () => {
  assert.equal(argName({ inputSchema: { properties: { ticket_id: {} } } }, "ticket_id"), "ticket_id");
  assert.equal(argName({ inputSchema: { properties: { id: {} }, required: ["id"] } }, "ticket_id"), "id");
  assert.equal(argName({ inputSchema: { properties: { a: {}, b: {} }, required: ["a", "b"] } }, "ticket_id"), "ticket_id"); // ambiguous: keep preferred
  assert.equal(argName({ inputSchema: { properties: { page: {}, idempotency_key: {} }, required: ["idempotency_key", "page"] } }, "x"), "page");
  assert.equal(argName(undefined, "order_id"), "order_id");
});

test("policyIds: handles arrays, objects holding arrays, strings and objects", () => {
  assert.deepEqual(policyIds(["returns", "shipping"]), ["returns", "shipping"]);
  assert.deepEqual(policyIds({ pages: ["returns"] }), ["returns"]);
  assert.deepEqual(policyIds({ policies: [{ id: "returns", title: "Returns" }, { slug: "gifts" }, { name: "kits" }] }), ["returns", "gifts", "kits"]);
  assert.deepEqual(policyIds({ count: 0 }), []);
  assert.deepEqual(policyIds(null), []);
  assert.equal(policyIds(Array.from({ length: 20 }, (_, i) => `p${i}`)).length, 6); // capped
});
