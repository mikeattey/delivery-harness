import { test, after } from "node:test";
import assert from "node:assert/strict";
process.env.ALLOW_LOCAL_WORLD = "1";
const { personasOf, parseFollowUps, answerText } = await import("./discovery.js");
const { startFakeWorld } = await import("./fakeWorld.js");
const { startFakeLlm } = await import("./fakeLlm.js");
const { runOrder } = await import("./build.js");
const { submitOrder } = await import("./handlers.js");
const { discoveryNotes, rawDiscovery } = await import("./context.js");

const stoppers: (() => void)[] = [];
after(() => stoppers.forEach(f => f()));

test("personasOf reads the real view shape (data.personas) and older shapes", () => {
  assert.equal(personasOf({ ok: true, data: { personas: [{ id: "rosa" }] } })[0].id, "rosa");
  assert.equal(personasOf({ people: [{ id: "a" }] })[0].id, "a");
  assert.deepEqual(personasOf({ ok: true, data: {} }), []);
  assert.deepEqual(personasOf(null), []);
});

test("parseFollowUps keeps only valid, new questions for known people and caps them", () => {
  const asked = new Set(["already asked"]);
  const text = JSON.stringify({ questions: [
    { persona_id: "rosa", question: "What counts as routine?" }, { persona_id: "ghost", question: "Who?" },
    { persona_id: "rosa", question: "Already asked" }, { persona_id: "ivy", question: "Who approves?" }, { persona_id: "ivy", question: "Third one?" } ] });
  const out = parseFollowUps("noise " + text, new Set(["rosa", "ivy"]), asked, 2);
  assert.deepEqual(out.map(q => q.question), ["What counts as routine?", "Who approves?"]);
  assert.deepEqual(parseFollowUps("not json", new Set(["rosa"]), new Set(), 5), []);
});

test("answerText handles the usual wrappers", () => {
  assert.equal(answerText({ ok: true, data: { answer: "30 days" } }), "30 days");
  assert.equal(answerText("plain"), "plain");
});

test("discovery: suggested questions, model follow-ups, then a digest the delivery prompt uses", async () => {
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const llm = await startFakeLlm([
    { message: { role: "assistant", content: JSON.stringify({ questions: [{ persona_id: "rosa", question: "What about final-sale items?" }] }) } },
    { message: { role: "assistant", content: JSON.stringify({ questions: [] }) } },
    { message: { role: "assistant", content: "- Final-sale items are never refunded (Rosa)." } },
  ]); stoppers.push(llm.stop);
  Object.assign(process.env, { LLM_API_KEY: "t", LLM_MODEL: "m", LLM_BASE_URL: llm.url });
  const id = `d-${Date.now()}`;
  const o = { order_id: id, run_id: "r", kind: "new_product", client_name: "c", request_text: "t", virtual_now: "2026-12-15T00:00:00Z", world: { mcp_url: w.url, factory_token: "tok", app_token: "a" } };
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } });
  await runOrder(o);
  const asks = w.calls.filter(c => c.tool === "ask_person").map(c => c.args.question);
  assert.deepEqual(asks, ["What is the refund window?", "Who approves large refunds?", "extra", "What about final-sale items?"]);
  assert.match(discoveryNotes(id), /Final-sale items are never refunded/);   // the digest goes to the delivery prompt
  assert.match(rawDiscovery(id), /What about final-sale items\?/);            // the raw answers stay for the limit extractor
  delete process.env.LLM_API_KEY; delete process.env.LLM_MODEL; delete process.env.LLM_BASE_URL;
});
