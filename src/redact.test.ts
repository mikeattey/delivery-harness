import { test } from "node:test";
import assert from "node:assert/strict";
const { redact } = await import("./relay.js");

test("redact removes tokens and secrets but keeps ordinary fields", () => {
  const out = JSON.stringify(redact({ args: { world: { mcp_url: "https://x/api/mcp", app_token: "swanrun.v1.abc.def", factory_token: "t", webhook_secret: "s" }, order_id: "o1", note: "see swanrun.v1.zzz here" } }));
  assert.ok(!out.includes("swanrun")); assert.ok(!out.includes('"t"')); assert.ok(!out.includes('"s"'));
  assert.ok(out.includes("o1") && out.includes("https://x/api/mcp"));
});

test("replyRecord measures pickup lag, handling time and deadline margin", async () => {
  const { replyRecord } = await import("./relay.js");
  const sent = Date.parse("2026-12-16T16:00:00Z");
  const item = { message_id: "m1", kind: "call", tool: "deliver", sent_at: new Date(sent).toISOString(), deadline_ms: sent + 120_000, args: { payload: { ticket_id: "TK-1" } } };
  const r = replyRecord(item, sent + 5_000, 40_000, sent + 50_000, { output: { status: "handled", summary: "ok" } }, { status: "ok" });
  assert.equal(r.subject, "TK-1"); assert.equal(r.pickup_lag_ms, 5000); assert.equal(r.handled_ms, 40000);
  assert.equal(r.since_sent_ms, 50000); assert.equal(r.deadline_margin_ms, 70000); assert.equal(r.outcome, "handled");
  assert.equal(replyRecord(item, sent, 0, sent + 1, { error: { code: "internal_error" } }, null).outcome, "error:internal_error");
});

test("relay long poll gets more time than its wait; other calls the default", async () => {
  const { timeoutFor } = await import("./relay.js");
  assert.equal(timeoutFor("endpoint_inbox_next", { wait_s: 20 }), 45000);
  assert.equal(timeoutFor("endpoint_reply", {}), 30000);
});
