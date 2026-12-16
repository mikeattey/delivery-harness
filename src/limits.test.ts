import { test } from "node:test";
import assert from "node:assert/strict";
const { verifyLimit } = await import("./limits.js");
const { moneyAmount } = await import("./agent.js");

const notes = "Q: Who approves large refunds?\nA: Anything above $250 needs Ivy's approval.";

test("verifyLimit: accepts a verbatim quote that contains the number", () => {
  assert.equal(verifyLimit({ limit_cents: 25000, evidence: "Anything above $250 needs Ivy's approval" }, notes), 25000);
  assert.equal(verifyLimit({ limit_cents: 25000, evidence: "anything above $250 needs ivy's   approval" }, notes), 25000); // case and spacing
});
test("verifyLimit: rejects an invented quote, a missing number, junk and non-positive values", () => {
  assert.equal(verifyLimit({ limit_cents: 10000, evidence: "refunds over $100 need approval" }, notes), null);
  assert.equal(verifyLimit({ limit_cents: 15000, evidence: "Anything above $250 needs Ivy's approval" }, notes), null); // number not in the quote
  assert.equal(verifyLimit({ limit_cents: -5, evidence: "x" }, notes), null);
  assert.equal(verifyLimit({ limit_cents: 25000.5, evidence: "$250" }, notes), null);
  assert.equal(verifyLimit(null, notes), null);
  assert.equal(verifyLimit({ limit_cents: null, evidence: "" }, notes), null);
});
test("moneyAmount reads the usual argument names and ignores the rest", () => {
  assert.equal(moneyAmount({ amount: 4200 }), 4200);
  assert.equal(moneyAmount({ amount_cents: "1500" }), 1500);
  assert.equal(moneyAmount({ order_id: "O1" }), 0);
  assert.equal(moneyAmount({ refund_total: 9900 }), 9900); // unknown but money-like name
  assert.equal(moneyAmount({ line: 2 }), 0); // a line index is not money
  assert.equal(moneyAmount({ amount: -3 }), 0);
});

test("askedCents reads what the customer asked for and ignores ids and dates", async () => {
  const { askedCents } = await import("./agent.js");
  assert.equal(askedCents("Please refund order CKO-1, 10.00."), 1000);
  assert.equal(askedCents("Order O7 damaged. Refund $60."), 6000);
  assert.equal(askedCents("Order O2 was the wrong size. I would like a refund of $300."), 30000);
  assert.equal(askedCents("Refund order O9 please"), null);
  assert.equal(askedCents("ordered on 2026-01-05, refund $12.50"), 1250);
});
