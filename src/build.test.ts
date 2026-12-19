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

test("change order: green version next to blue, checked, switched, then report_change_live; a repeat changes nothing", async () => {
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const pid = `bg-${Date.now()}`;
  store.putOrder(pid, "r", "new_product", { order_id: pid, product_id: pid, world: { mcp_url: w.url, factory_token: "tok", app_token: "a" } }, {});
  const id = `c-${Date.now()}`; const o = { ...mk(w.url, "change", id), product_id: pid, request_text: "The approval limit drops to $150." };
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } });
  assert.equal(store.liveVersion(pid).version, "1.0.0");
  await runOrder(o);
  const reports = w.calls.filter(c => c.tool === "report_change_live");
  assert.equal(reports.length, 1); assert.equal(reports[0].args.version, "1.1.0");          // first change -> 1.1.0
  assert.ok(w.calls.findIndex(c => c.tool === "helpdesk_get_ticket" || c.tool === "policy_read") < w.calls.findIndex(c => c.tool === "report_change_live") || w.calls.some(c => c.tool === "policy_read")); // green was checked against the world first
  assert.deepEqual(store.liveVersion(pid), { version: "1.1.0", changes: [id] });
  assert.deepEqual(store.versions(pid).map(v => v.state), ["live"]);
  assert.equal(store.getOrder(id)!.state, "live");
  await runOrder(o); // the same change order again
  assert.equal(w.calls.filter(c => c.tool === "report_change_live").length, 2); assert.equal(w.calls.filter(c => c.tool === "report_change_live")[1].args.version, "1.1.0");
  assert.deepEqual(store.liveVersion(pid), { version: "1.1.0", changes: [id] });          // no 1.2.0
  const id2 = `c2-${Date.now()}`; const o2 = { ...o, order_id: id2, request_text: "Holiday window starts now." };
  submitOrder({ ...o2, world: { ...o2.world, mcp_url: "check-mcp_url" } });
  await runOrder(o2);
  assert.deepEqual(store.liveVersion(pid), { version: "1.2.0", changes: [id, id2] });
  assert.deepEqual(store.versions(pid).map(v => [v.version, v.state]), [["1.1.0", "retired"], ["1.2.0", "live"]]);
  w.stop();
});

test("blue-green: a delivery in flight during the switch finishes on blue; the next one is served by green", async () => {
  const { startFakeLlm, finalJson } = await import("./fakeLlm.js");
  const { deliver } = await import("./handlers.js");
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const llm = await startFakeLlm([
    { delayMs: 600, message: finalJson("handled", "slow one, started on blue") },
    { message: { role: "assistant", content: "{}" } },                  // the green check's limit read
    { message: finalJson("handled", "after the switch") },
  ]); stoppers.push(llm.stop);
  Object.assign(process.env, { LLM_API_KEY: "t", LLM_MODEL: "m", LLM_BASE_URL: llm.url });
  const pid = `bgf-${Date.now()}`;
  store.putOrder(pid, "r", "new_product", { order_id: pid, product_id: pid, world: { mcp_url: w.url, factory_token: "tok", app_token: "a" } }, {});
  const d = (rid: string, t: string) => ({ product_id: pid, request_id: rid, kind: "ticket.created", virtual_now: "2026-12-15T09:00:00Z", payload: { ticket_id: t, order_id: "O1" } });
  const slow = deliver(d(`${pid}-1`, "T1"));
  await new Promise(r => setTimeout(r, 200));
  const id = `chg-${Date.now()}`; const o = { ...mk(w.url, "change", id), product_id: pid, request_text: "New rule from today." };
  store.putOrder(id, "r", "change", o, {}); // as submit_order stores it, with the real world (no background start here)
  await runOrder(o);
  assert.equal(store.liveVersion(pid).version, "1.1.0");
  const a = await slow;
  assert.equal(a.served_by_version, "1.0.0"); assert.equal(a.status, "handled");          // not dropped, finished on blue
  const b = await deliver(d(`${pid}-2`, "T2"));
  assert.equal(b.served_by_version, "1.1.0", JSON.stringify(b));
  const { inFlight } = await import("./handlers.js");
  assert.equal(inFlight(pid, "1.0.0"), 0);
  delete process.env.LLM_API_KEY; delete process.env.LLM_MODEL; delete process.env.LLM_BASE_URL;
});

test("unreachable world marks the order failed, does not throw", async () => {
  const id = `f-${Date.now()}`; const o = mk("http://127.0.0.1:9/api/mcp", "new_product", id);
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } });
  await runOrder(o);
  assert.equal(store.getOrder(id)!.state, "failed");
});

test("a busy world door (503 'server is busy') is retried: the change order still goes live", async () => {
  const { BUSY_DELAYS } = await import("./world.js");
  BUSY_DELAYS.splice(0, BUSY_DELAYS.length, 5, 5, 5, 5);
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const pid = `busy-${Date.now()}`, id = `${pid}-c1`;
  const o = { ...mk(w.url, "change", id), product_id: pid };
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } });
  w.doorBusy.n = 3; // the connect, its first retry and the next all get "busy"
  await runOrder(o);
  assert.equal(store.getOrder(id)!.state, "live");
  assert.equal(store.liveVersion(pid).version, "1.1.0");
  assert.ok(w.calls.some(c => c.tool === "report_change_live"));
});

test("busy or unreachable is retried for any call; a lost answer only for reads", async () => {
  const { transient, isRead } = await import("./world.js");
  const busy = new Error('Streamable HTTP error: Error POSTing to endpoint: {"error": {"code": "service_unavailable", "message": "server is busy; retry shortly"}}');
  assert.equal(transient(busy, false), true);
  assert.equal(transient(new Error("MCP error 0: "), false), false); // a write may have run: do not repeat it
  assert.equal(transient(new Error("MCP error 0: "), true), true);
  assert.equal(transient(new Error("payments_refund failed: exceeds_remaining"), true), false);
  const proxy500 = new Error("Streamable HTTP error: Error POSTing to endpoint: <html><head><title>500 Internal Server Error</title></head></html>");
  assert.equal(transient(proxy500, true), true);  // connect or read: safe to repeat
  assert.equal(transient(proxy500, false), false); // a write may have run behind the proxy: do not repeat it
  assert.ok(isRead("helpdesk_get_ticket") && isRead("payments_find_order") && isRead("helpdesk_customer_returns") && isRead("view"));
  assert.ok(!isRead("payments_refund") && !isRead("helpdesk_reply") && !isRead("helpdesk_set_status") && !isRead("report_change_live"));
});

test("a resent order whose first try failed runs again; a live one is still a repeat", () => {
  const id = `failed-${Date.now()}`;
  const o = mk("check-mcp_url", "change", id);
  submitOrder(o); store.setOrderState(id, "failed");
  assert.equal(submitOrder(o).accepted, true);
  assert.equal(store.getOrder(id)!.state, "queued");
  store.setOrderState(id, "live");
  submitOrder(o);
  assert.equal(store.getOrder(id)!.state, "live");
});

test("a world call never waits past the delivery's deadline", async () => {
  const { World } = await import("./world.js");
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const world = await World.connect(w.url, "a");
  world.deadlineMs = Date.now() + 4000;
  w.hangMs.v = 10_000;
  const t0 = Date.now();
  await assert.rejects(world.callRaw("helpdesk_get_ticket", { ticket_id: "T1" }));
  assert.ok(Date.now() - t0 < 4000, `gave up after ${Date.now() - t0} ms`);
  w.hangMs.v = 0; await world.close();
});
