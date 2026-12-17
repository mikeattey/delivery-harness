import { test, after } from "node:test";
import assert from "node:assert/strict";
process.env.ALLOW_LOCAL_WORLD = "1";
const { startFakeWorld } = await import("./fakeWorld.js");
const { runOrder } = await import("./build.js");
const { store } = await import("./store.js");
const { submitOrder } = await import("./handlers.js");

const stoppers: (() => void)[] = [];
after(() => stoppers.forEach(f => f())); // stop fake servers even if a test fails
const mk = (url: string, kind: string, id: string) => ({ order_id: id, run_id: "r", kind, client_name: "c", request_text: "t", virtual_now: "2026-12-15T00:00:00Z", product_id: "p", world: { mcp_url: url, factory_token: "tok", app_token: "a" } });

test("new order: view, ask suggested questions, mark_build_complete with explicit product_id", async () => {
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const id = `n-${Date.now()}`; const o = mk(w.url, "new_product", id);
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } }); // registers the order; synthetic URL = no world calls
  await runOrder(o);
  const names = w.calls.map(c => c.tool);
  const { TOPICS } = await import("./discovery.js");
  assert.equal(names[0], "view"); assert.equal(names.at(-1), "mark_build_complete");
  assert.equal(names.filter(n => n === "ask_person").length, 3 + TOPICS.length); // all 3 suggested questions (from data.personas), then the checklist
  assert.deepEqual(w.calls.slice(1, 4).map(c => c.args.question), ["What is the refund window?", "Who approves large refunds?", "extra"]);
  assert.equal(w.calls.at(-1)!.args.release.product_id, id);
  assert.equal(store.getOrder(id)!.state, "live");
  w.stop();
});

test("change order: report_change_live", async () => {
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const id = `c-${Date.now()}`; const o = mk(w.url, "change", id);
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } });
  await runOrder(o);
  assert.deepEqual(w.calls.map(c => c.tool), ["report_change_live"]);
  assert.equal(w.calls[0].args.version, "1.1.0"); // first live change -> 1.1.0
  w.stop();
});

test("unreachable world marks the order failed, does not throw", async () => {
  const id = `f-${Date.now()}`; const o = mk("http://127.0.0.1:9/api/mcp", "new_product", id);
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } });
  await runOrder(o);
  assert.equal(store.getOrder(id)!.state, "failed");
});
