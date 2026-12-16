import { test } from "node:test";
import assert from "node:assert/strict";
const { redact } = await import("./relay.js");

test("redact removes tokens and secrets but keeps ordinary fields", () => {
  const out = JSON.stringify(redact({ args: { world: { mcp_url: "https://x/api/mcp", app_token: "swanrun.v1.abc.def", factory_token: "t", webhook_secret: "s" }, order_id: "o1", note: "see swanrun.v1.zzz here" } }));
  assert.ok(!out.includes("swanrun")); assert.ok(!out.includes('"t"')); assert.ok(!out.includes('"s"'));
  assert.ok(out.includes("o1") && out.includes("https://x/api/mcp"));
});
