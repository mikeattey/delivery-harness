import { test, after } from "node:test";
import assert from "node:assert/strict";
const { startFakeLlm, toolCall, finalJson } = await import("./fakeLlm.js");
const { probeProvider } = await import("./probe.js");

const stoppers: (() => void)[] = [];
after(() => stoppers.forEach(f => f()));
const prov = async (script: any[]) => {
  const llm = await startFakeLlm(script); stoppers.push(llm.stop);
  return { name: "fake", base: llm.url, key: "secret-key-123", model: "m" };
};
const text = (t: string) => ({ message: { role: "assistant", content: t } });

test("healthy provider: all three steps pass", async () => {
  const r = await probeProvider(await prov([text("ok"), { message: toolCall("c1", "get_refund_limit", { order_id: "O-17" }) }, text("The limit is 25000 cents ($250).")]));
  assert.ok(r.plain.ok && r.toolCall.ok && r.roundTrip.ok);
  assert.match(r.roundTrip.note, /used the tool result/);
});

test("provider that answers in prose instead of calling the tool fails step B and skips C", async () => {
  const r = await probeProvider(await prov([text("ok"), text("I think it is $250.")]));
  assert.ok(r.plain.ok); assert.equal(r.toolCall.ok, false); assert.match(r.roundTrip.note, /skipped/);
});

test("bad key (401) fails step A and never prints the key", async () => {
  const r = await probeProvider(await prov([{ status: 401 }]));
  assert.equal(r.plain.ok, false);
  assert.ok(!JSON.stringify(r).includes("secret-key-123"));
});

test("round-trip rejected by the provider (e.g. 400 on tool history) is reported as a step C failure", async () => {
  const r = await probeProvider(await prov([text("ok"), { message: toolCall("c1", "get_refund_limit", { order_id: "O-17" }) }, { status: 400 }]));
  assert.ok(r.toolCall.ok); assert.equal(r.roundTrip.ok, false); assert.match(r.roundTrip.note, /400/);
});
