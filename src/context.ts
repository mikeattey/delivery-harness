// Client context shared by the delivery agent and the limit extractor.
import { readFileSync, existsSync } from "node:fs";
import { store } from "./store.js";

export function discoveryNotes(productId: string): string {
  const f = `data/conversations/${productId}.jsonl`;
  if (!existsSync(f)) return "(no discovery answers recorded)";
  const lines = readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(r => r.tool === "ask_person");
  return lines.map(r => `Q (${r.persona_id}): ${r.question}\nA: ${typeof r.answer === "string" ? r.answer : JSON.stringify(r.answer)}`).join("\n\n").slice(0, 12000) || "(none)";
}

export function changeNotes(productId: string): string {
  const cs = store.liveChanges(productId);
  if (!cs.length) return "";
  return "\n\nChange orders from the client, already live (their instructions apply to this delivery; a newer one overrides an older one or the policy page where they conflict; follow any dates the text states):\n" +
    cs.map((c, i) => `${i + 1}. (sent at virtual time ${c.virtual_now}) ${c.request_text.slice(0, 4000)}`).join("\n");
}

