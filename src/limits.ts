// Reads the approval limit from the client's own words (discovery answers and live change orders),
// so nothing about one client is hard-coded. One cheap model call per version of those notes, cached.
// The answer is only trusted if its evidence is a verbatim quote from the notes that contains the number.
import { createHash } from "node:crypto";
import { chat } from "./llm.js";
import { store, type Version } from "./store.js";
import { rawDiscovery, changeNotes } from "./context.js";

const PROMPT = `You read a client's notes and extract one number. Reply with JSON only:
{"limit_cents": <integer or null>, "evidence": "<an exact quote from the notes that states it>"}
The limit is the amount above which a refund or credit needs a person's approval before any money moves. Amounts are in cents ($250 -> 25000). If a change order changes the limit, use the newest. If the notes do not state such a limit, use null.`;

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

/** Pure check, exported for tests: is the model's answer backed by the notes? */
export function verifyLimit(answer: any, notes: string): number | null {
  const cents = Number(answer?.limit_cents);
  const evidence = String(answer?.evidence ?? "");
  if (!Number.isInteger(cents) || cents <= 0 || !evidence) return null;
  if (!norm(notes).includes(norm(evidence))) return null; // the quote must really be in the notes
  const dollars = cents / 100;
  const forms = [String(dollars), dollars.toLocaleString("en-US"), String(cents)];
  return forms.some(f => evidence.includes(f)) ? cents : null; // and must contain the number
}

/** The approval limit in cents from what the client's people said and the change orders of the given version (the
 *  policy page's own limit is read in code by clientRules, without a model call). */
export async function approvalLimitCents(productId: string, deadlineMs: number, opts: { version?: Version } = {}): Promise<number | null> {
  const disc = rawDiscovery(productId), changes = changeNotes(productId, opts.version);
  const hasDiscovery = !/^\((no discovery answers recorded|none)\)$/.test(disc.trim());
  if (!hasDiscovery && !changes) return null; // nothing to read a limit from: no model call
  const notes = (hasDiscovery ? disc : "") + changes;
  const key = "limit:" + createHash("sha256").update(productId + "|" + notes).digest("hex").slice(0, 32);
  const cached = store.getConfig(key);
  if (cached !== undefined) return cached === "null" ? null : Number(cached);
  try {
    const reply = await chat({ messages: [{ role: "system", content: PROMPT }, { role: "user", content: notes }], tools: [], deadlineMs, label: "limit-extract" });
    const m = String(reply.content ?? "").match(/\{[\s\S]*\}/);
    const limit = verifyLimit(m ? JSON.parse(m[0]) : null, notes);
    store.putConfig(key, String(limit));
    return limit;
  } catch (e) {
    console.error("approval limit extraction failed:", (e as Error).message); // not cached: try again next time
    return null;
  }
}
