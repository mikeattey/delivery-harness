// Minimal build path (skeleton): discover, then mark the build complete. No code is generated yet.
// Runs in the background so submit_order can answer inside its 10 s deadline.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { World, isWorldUrl } from "./world.js";
import { store } from "./store.js";
import { personasOf, digestOf, planQuestions, checklistQuestions, askQueue, isCanned, writeRules, rulesMarkdown, TOPICS, type Qa, type Ask } from "./discovery.js";
import { dataDir } from "./paths.js";

type Obj = Record<string, any>;
const MAX_QUESTIONS = Number(process.env.MAX_QUESTIONS ?? 56); // hard cap is 60 per order; keep a few spare
const BUDGET_MS = Number(process.env.DISCOVERY_BUDGET_MS ?? 12 * 60_000);
const ROUNDS = Number(process.env.FOLLOWUP_ROUNDS ?? 2);

const transcript = (orderId: string, rec: Obj) => {
  mkdirSync(`${dataDir()}/conversations`, { recursive: true });
  appendFileSync(`${dataDir()}/conversations/${orderId}.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
};

export async function runOrder(order: Obj): Promise<void> {
  const id: string = order.order_id;
  let w: World | undefined;
  try {
    w = await World.connect(order.world.mcp_url, order.world.factory_token);
    if (order.kind === "change") {
      store.setOrderState(id, "building");
      // Direct-model path: the "new version" is the same service with the change text added to the
      // model's instructions (see agent.ts), so there is nothing to rebuild. A real harness would
      // rebuild the affected parts, gate them and switch blue-green here.
      const version = `1.${store.liveChanges(order.product_id ?? id).length + 1}.0`;
      await w.reportChangeLive(id, version);
      store.setOrderState(id, "live");
      return;
    }
    store.setOrderState(id, "discovering");
    const brief = await w.view();
    transcript(id, { tool: "view", output: brief });
    const people = personasOf(brief);
    const qa: Qa[] = [], seen = new Set<string>();
    const until = Date.now() + BUDGET_MS;
    let tries = 0; // every ask_person call counts against the world's 60, answered or not
    const left = () => MAX_QUESTIONS - tries;
    const ask = async ({ persona_id, question }: Ask): Promise<boolean> => {
      if (left() <= 0) return true; // nothing more may be asked: do not retry
      tries++; seen.add(question.toLowerCase());
      try {
        const answer = await w!.askPerson(persona_id, question);
        qa.push({ persona_id, question, answer });
        transcript(id, { tool: "ask_person", persona_id, question, answer });
        return true;
      } catch (e) { transcript(id, { tool: "ask_person_failed", persona_id, question, error: (e as Error).message }); return false; }
    };
    const opts = { left, until };
    // 1. the people's own suggested questions
    await askQueue(people.flatMap(p => (p.suggested_questions ?? []).map((q: unknown) => ({ persona_id: String(p.id), question: String(q) }))), ask, opts);
    // 2. one short question per requirement area, each to the best-placed person
    await askQueue(checklistQuestions(people, seen), ask, opts);
    // 3. follow-ups on what was heard: edge cases, and areas whose answer was canned or failed
    const answered = (t: { question: string }) => qa.some(r => r.question === t.question && !isCanned(qa, r));
    for (let round = 0; round < ROUNDS && left() > 0 && Date.now() < until; round++) {
      const uncovered = TOPICS.filter(t => !answered(t)).map(t => t.topic);
      const next = await planQuestions(brief, people, qa, seen, uncovered, Math.min(12, left()));
      if (!next.length) break;
      await askQueue(next, ask, opts);
    }
    // 4. write the answers down as rules, each checked against the transcript
    const rules = await writeRules(qa);
    const covered = TOPICS.filter(answered).map(t => t.topic);
    transcript(id, { tool: "rules", rules, covered });
    mkdirSync(`${dataDir()}/rules`, { recursive: true });
    writeFileSync(`${dataDir()}/rules/${id}.json`, JSON.stringify({ order_id: id, asked: tries, answered: qa.length, covered, rules }, null, 2));
    writeFileSync(`${dataDir()}/rules/${id}.md`, rulesMarkdown(id, rules, qa, covered));
    if (!rules.some(r => r.status === "confirmed")) { // no usable ledger: fall back to a free-text digest
      const digest = await digestOf(qa);
      if (digest) transcript(id, { tool: "digest", text: digest });
    }
    transcript(id, { tool: "discovery_done", asked: tries, answered: qa.length, people: people.length });
    store.setOrderState(id, "building");
    await w.markBuildComplete(id, {
      product_id: id, // always set explicitly so deliveries and change orders match
      version: "1.0.0",
      notes: "skeleton build: no generated code yet",
    });
    store.setOrderState(id, "live");
  } catch (e) {
    console.error("order failed", id, (e as Error).message);
    store.setOrderState(id, "failed");
  } finally {
    await w?.close().catch(() => {});
  }
}

export function startOrder(order: Obj): void {
  if (!isWorldUrl(order.world?.mcp_url)) return; // synthetic URL during Check contract: do nothing
  void runOrder(order);
}
