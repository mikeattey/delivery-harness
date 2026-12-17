// Client context shared by the delivery agent and the limit extractor.
import { readFileSync, existsSync } from "node:fs";
import { store, type Version } from "./store.js";

import { answerText, rulesText } from "./discovery.js";
import { dataDir } from "./paths.js";

const records = (productId: string): any[] => {
  const f = `${dataDir()}/conversations/${productId}.jsonl`;
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
};

/** Every question and answer, word for word (the limit extractor quotes from this). */
export function rawDiscovery(productId: string): string {
  const qa = records(productId).filter(r => r.tool === "ask_person");
  if (!qa.length) return "(no discovery answers recorded)";
  return qa.map(r => `Q (${r.persona_id}): ${r.question}\nA: ${answerText(r.answer)}`).join("\n\n").slice(0, 16000);
}

/** What the delivery model is told about the client's wishes: the digest if there is one, else the raw answers. */
export function discoveryNotes(productId: string): string {
  const ledger = records(productId).filter(r => r.tool === "rules").at(-1)?.rules;
  const text = Array.isArray(ledger) ? rulesText(ledger) : "";
  if (text) return `(rules the client's people stated in discovery, each with their own words)\n${text}`.slice(0, 9000);
  const d = records(productId).filter(r => r.tool === "digest").at(-1)?.text;
  return d ? `(summary of what the client's people said)\n${d}` : rawDiscovery(productId).slice(0, 8000);
}

/** The change orders in force, as prompt text: those of the given version (pinned at the start of a delivery), else the live one. */
export function changeNotes(productId: string, version?: Version): string {
  const cs = version ? store.changesOf(version) : store.liveChanges(productId);
  if (!cs.length) return "";
  return "\n\nChange orders from the client, already live (their instructions apply to this delivery; a newer one overrides an older one or the policy page where they conflict; follow any dates the text states):\n" +
    cs.map((c, i) => `${i + 1}. (sent at virtual time ${c.virtual_now}) ${c.request_text.slice(0, 4000)}`).join("\n");
}

