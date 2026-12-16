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
  assert.deepEqual(names, ["view", "ask_person", "ask_person", "ask_person", "mark_build_complete"]); // all 3 suggested questions, read from data.personas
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
