// Minimal build path (skeleton): discover, then mark the build complete. No code is generated yet.
// Runs in the background so submit_order can answer inside its 10 s deadline.
import { appendFileSync, mkdirSync } from "node:fs";
import { World, isWorldUrl } from "./world.js";
import { store } from "./store.js";

type Obj = Record<string, any>;
const MAX_QUESTIONS = Number(process.env.MAX_QUESTIONS ?? 8); // hard cap is 60 per order

const transcript = (orderId: string, rec: Obj) => {
  mkdirSync("data/conversations", { recursive: true });
  appendFileSync(`data/conversations/${orderId}.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
};

export async function runOrder(order: Obj): Promise<void> {
  const id: string = order.order_id;
  let w: World | undefined;
  try {
    w = await World.connect(order.world.mcp_url, order.world.factory_token);
    if (order.kind === "change") {
      store.setOrderState(id, "building");
      // TODO: rebuild the affected parts, gate, switch blue-green. Skeleton only reports.
      await w.reportChangeLive(id, "1.1.0");
      store.setOrderState(id, "live");
      return;
    }
    store.setOrderState(id, "discovering");
    const brief = await w.view();
    transcript(id, { tool: "view", output: brief });
    let asked = 0;
    for (const p of brief?.people ?? []) {
      for (const q of (p.suggested_questions ?? []).slice(0, 2)) {
        if (asked >= MAX_QUESTIONS) break;
        const answer = await w.askPerson(p.id, q);
        transcript(id, { tool: "ask_person", persona_id: p.id, question: q, answer });
        asked++;
      }
    }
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
