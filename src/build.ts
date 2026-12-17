// Minimal build path (skeleton): discover, then mark the build complete. No code is generated yet.
// Runs in the background so submit_order can answer inside its 10 s deadline.
import { appendFileSync, mkdirSync } from "node:fs";
import { World, isWorldUrl } from "./world.js";
import { store } from "./store.js";
import { personasOf, followUpQuestions, digestOf, type Qa } from "./discovery.js";
import { dataDir } from "./paths.js";

type Obj = Record<string, any>;
const MAX_QUESTIONS = Number(process.env.MAX_QUESTIONS ?? 30); // hard cap is 60 per order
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
    const ask = async (persona_id: string, question: string) => {
      try {
        const answer = await w!.askPerson(persona_id, question);
        qa.push({ persona_id, question, answer });
        transcript(id, { tool: "ask_person", persona_id, question, answer });
      } catch (e) { transcript(id, { tool: "ask_person_failed", persona_id, question, error: (e as Error).message }); }
    };
    // 1. the people's own suggested questions, each person in parallel
    await Promise.all(people.map(async p => {
      for (const q of (p.suggested_questions ?? [])) {
        if (qa.length >= MAX_QUESTIONS) break;
        seen.add(String(q).toLowerCase());
        await ask(String(p.id), String(q));
      }
    }));
    // 2. follow-ups the model writes from what it has heard so far
    for (let round = 0; round < ROUNDS && qa.length < MAX_QUESTIONS; round++) {
      const next = await followUpQuestions(brief, people, qa, seen, Math.min(12, MAX_QUESTIONS - qa.length));
      if (!next.length) break;
      await Promise.all(next.map(q => ask(q.persona_id, q.question)));
    }
    const digest = await digestOf(qa);
    if (digest) transcript(id, { tool: "digest", text: digest });
    transcript(id, { tool: "discovery_done", asked: qa.length, people: people.length });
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
