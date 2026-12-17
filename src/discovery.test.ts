import { test, after } from "node:test";
import assert from "node:assert/strict";
process.env.ALLOW_LOCAL_WORLD = "1";
const { personasOf, parseFollowUps, answerText, isFocused, isCanned, verifyRules, askQueue, checklistQuestions, routeTo, rulesText, TOPICS } = await import("./discovery.js");
const { readFileSync, existsSync } = await import("node:fs");
const { dataDir } = await import("./paths.js");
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

test("discovery: suggested questions, the topic checklist, follow-ups, then a checked rules ledger the delivery prompt uses", async () => {
  const w = await startFakeWorld(); stoppers.push(w.stop);
  const llm = await startFakeLlm([
    { message: { role: "assistant", content: JSON.stringify({ questions: [{ persona_id: "rosa", question: "What about final-sale items?" }, { persona_id: "rosa", question: "Two things? And another?" }] }) } },
    { message: { role: "assistant", content: JSON.stringify({ questions: [] }) } },
    { message: { role: "assistant", content: JSON.stringify({ rules: [
      { area: "window", rule: "Refunds within 30 days.", source: "rosa", quote: "30 days" },
      { area: "made up", rule: "Final-sale items are never refunded.", source: "rosa", quote: "final sale is never refunded" } ] }) } },
  ]); stoppers.push(llm.stop);
  Object.assign(process.env, { LLM_API_KEY: "t", LLM_MODEL: "m", LLM_BASE_URL: llm.url });
  const id = `d-${Date.now()}`;
  const o = { order_id: id, run_id: "r", kind: "new_product", client_name: "c", request_text: "t", virtual_now: "2026-12-15T00:00:00Z", world: { mcp_url: w.url, factory_token: "tok", app_token: "a" } };
  submitOrder({ ...o, world: { ...o.world, mcp_url: "check-mcp_url" } });
  await runOrder(o);
  const asks = w.calls.filter(c => c.tool === "ask_person").map(c => c.args.question);
  assert.deepEqual(asks.slice(0, 3), ["What is the refund window?", "Who approves large refunds?", "extra"]); // the people's own first
  for (const t of TOPICS) assert.ok(asks.includes(t.question), `checklist asked: ${t.topic}`);              // every requirement area
  assert.equal(asks.at(-1), "What about final-sale items?");                                                 // then follow-ups
  assert.ok(!asks.includes("Two things? And another?"));                                                     // multi-part questions are dropped
  const ledger = JSON.parse(readFileSync(`${dataDir()}/rules/${id}.json`, "utf8"));
  assert.deepEqual(ledger.rules.map((r: any) => r.status), ["confirmed", "unverified"]);                     // nobody said the second
  assert.ok(existsSync(`${dataDir()}/rules/${id}.md`));
  assert.match(discoveryNotes(id), /Refunds within 30 days/);
  assert.doesNotMatch(discoveryNotes(id), /Final-sale/);                                                     // unverified rules stay out
  assert.match(rawDiscovery(id), /What about final-sale items\?/);
  delete process.env.LLM_API_KEY; delete process.env.LLM_MODEL; delete process.env.LLM_BASE_URL;
});

test("isFocused: one short question; long or multi-part questions are rejected (they got canned answers in run 3)", () => {
  assert.ok(isFocused("Which refunds need approval?"));
  assert.ok(!isFocused("Do we ask the customer? Or hand to a person?"));
  assert.ok(!isFocused("x".repeat(170) + "?"));
});

test("isCanned: the same answer from the same person to a different question", () => {
  const qa = [{ persona_id: "rosa", question: "a?", answer: { reply: "R11 Hand to a person." } }, { persona_id: "rosa", question: "b?", answer: { reply: "R11  hand to a person." } }, { persona_id: "ivy", question: "c?", answer: { reply: "R11 Hand to a person." } }];
  assert.ok(isCanned(qa, qa[1])); assert.ok(!isCanned(qa, qa[2]));
});

test("verifyRules: a rule is confirmed only when its quote is what someone actually said", () => {
  const qa = [{ persona_id: "tomas", question: "q?", answer: { reply: "Any single refund above $250 waits for approval in #refund-approvals." } }];
  const r = verifyRules({ rules: [
    { area: "approval", rule: "Above $250 needs approval.", source: "tomas", quote: "above $250 waits for approval" },
    { area: "approval", rule: "Above $100 needs approval.", source: "tomas", quote: "above $100 waits for approval" },
    { area: "x", rule: "no quote", source: "tomas", quote: "" }, { rule: "" } ] }, qa);
  assert.deepEqual(r.map(x => [x.id, x.status]), [["D1", "confirmed"], ["D2", "unverified"], ["D3", "unverified"]]);
  assert.match(rulesText(r), /D1/); assert.doesNotMatch(rulesText(r), /\$100/);
  assert.deepEqual(verifyRules("garbage", qa), []);
});

test("askQueue: one question at a time per person, people in parallel, one retry after a failure, stops at the cap", async () => {
  const inflight = new Map<string, number>(); let most = 0, calls = 0; const failedOnce = new Set<string>();
  const ask = async (q: { persona_id: string; question: string }) => {
    calls++; const n = (inflight.get(q.persona_id) ?? 0) + 1; inflight.set(q.persona_id, n); most = Math.max(most, n);
    await new Promise(r => setTimeout(r, 5)); inflight.set(q.persona_id, n - 1);
    if (q.question === "flaky?" && !failedOnce.has(q.question)) { failedOnce.add(q.question); return false; }
    return true;
  };
  const qs = ["a?", "b?", "flaky?", "c?"].flatMap(q => [{ persona_id: "rosa", question: q }, { persona_id: "ivy", question: q }]);
  const t0 = Date.now();
  await askQueue(qs, ask, { left: () => 100, until: Date.now() + 10_000 });
  assert.equal(most, 1); assert.equal(calls, 9); // 8 questions + 1 retry
  assert.ok(Date.now() - t0 < 5 * 5 * 8);        // people ran in parallel
  let used = 0;
  await askQueue(qs, async () => { used++; return true; }, { left: () => 3 - used, until: Date.now() + 10_000 });
  assert.equal(used, 3);
});

test("checklist: each area goes to the best-placed person by role, and asked questions are skipped", () => {
  const people = [{ id: "rosa", role: "head-of-customer-operations" }, { id: "tomas", role: "finance-lead" }, { id: "ivy", role: "support-team-lead" }, { id: "sam", role: "it-engineer" }];
  const qs = checklistQuestions(people, new Set(["how should replies to customers read?"]));
  const to = (topic: string) => qs.find(q => q.question === TOPICS.find(t => t.topic === topic)!.question)?.persona_id;
  assert.equal(to("approval"), "tomas"); assert.equal(to("errors"), "sam"); assert.equal(to("handoff"), "rosa"); assert.equal(to("gifts"), "ivy");
  assert.equal(to("replies"), undefined);
  assert.equal(routeTo([{ id: "x", role: "chef" }], /finance/), "x");
  assert.deepEqual(checklistQuestions([], new Set()), []);
});
