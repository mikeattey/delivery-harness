// Client-specific rules, read from the client's own words (policy pages, what their people said, change orders).
// Each guard and prompt line that came from the Halden Trail policy is switched on only when this client's text
// contains that rule, with the amounts and clause names the text uses. A new client without a label fee, a gift rule
// or a returns-count rule gets none of them. (Before 18 Dec the Halden rules were hard-coded: the label-fee guard alone
// would have blocked every ordinary refund on a client that has no label fee.)

export type Clause = { clause: string }; // "R5", or a plain name when the text numbers nothing
export type ClientRules = {
  /** A fee deducted from ordinary returns (Halden R5: "$8 label fee is deducted once per return"). */
  labelFee?: Clause & { cents: number; company?: string; errorClause?: string };
  /** Hand to a person above N earlier returns (Halden R11: "more than 3 returns ... in the last 90 days"). */
  handoffReturns?: Clause & { over: number; days: number };
  /** Gift recipients get store credit only (Halden R8). */
  giftCreditOnly?: Clause;
  /** A return needs an order number or an email that matches the order (Halden R9). */
  idMatch?: Clause;
  /** A refund or credit never exceeds what was paid (Halden R6). */
  cap?: Clause;
  /** Money above this waits for approval (Halden R10: "above $250 waits for approval"). Read from the policy page only. */
  approvalLimit?: Clause & { cents: number };
  /** Some customers need a named person's approval before ANY money or change (Larkspur: "customer ids starting office-
   *  ... any refund or change on an office order needs my approval in #office-orders first"). */
  approvalForCustomers?: Clause & { prefix: string; channel?: string; approver?: string };
};

/** The text as lines, with JSON-escaped newlines undone (the harness keeps raw policy_read results). */
const linesOf = (text: string) => text.replace(/\\n/g, "\n").replace(/\\"/g, '"').split(/\n+/);

/** The clause a line belongs to: its own leading id ("R5 Shipping.", "5.", "§5"), or the nearest one above it. */
function clauseFor(lines: string[], i: number, fallback: string): string {
  const id = (l: string) => l.match(/^\W*(?:"text":")?\s*(?:[-*#>]+\s*)?\**\s*((?:[A-Z]{1,3}-?)?\d+(?:\.\d+)?|§\s*\d+)\b/)?.[1];
  for (let j = i; j >= Math.max(0, i - 3); j--) { const c = id(lines[j]); if (c) return c.replace(/\s+/g, ""); }
  // Inline ids inside a long line: "... R5 Shipping. When ..." -> the last id before the match on that line.
  return fallback;
}

/** Find the first line matching re; return its clause (inline id just before the match if the line holds several). */
function find(lines: string[], re: RegExp, fallback: string): { clause: string; m: RegExpMatchArray } | undefined {
  for (const [i, l] of lines.entries()) {
    const m = l.match(re);
    if (!m) continue;
    const before = l.slice(0, m.index);
    const inline = [...before.matchAll(/\b([A-Z]{1,3}-?\d+)\b/g)].at(-1)?.[1];
    return { clause: inline ?? clauseFor(lines, i, fallback), m };
  }
  return undefined;
}

const cents = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);

export function rulesFrom(policy: string, notes = "", changes = ""): ClientRules {
  const all = linesOf([policy, notes, changes].filter(Boolean).join("\n"));
  const r: ClientRules = {};

  const fee = find(all, /\$\s?(\d+(?:\.\d{1,2})?)\s+(?:return\s+)?(?:shipping\s+)?label fee|label fee (?:of|is) \$\s?(\d+(?:\.\d{1,2})?)/i, "the label-fee rule");
  const waived = /label fee[^.\n]*\b(?:waived|no longer|removed|dropped|is free for all)|(?:waive[sd]?|drop(?:s|ped)?|remove[sd]?|no more)\b[^.\n]*label fee/i.test(changes);
  if (fee && !waived) {
    const line = all.find(l => fee.m.input === l) ?? "";
    const company = line.match(/when the return is ([^.,()]+?)'s error/i)?.[1]?.trim();
    const errorClause = find(all, /\bdefect/i, "")?.clause || undefined;
    r.labelFee = { clause: fee.clause, cents: cents(fee.m[1] ?? fee.m[2]), ...(company ? { company } : {}), ...(errorClause && errorClause !== fee.clause ? { errorClause } : {}) };
  }

  const many = find(all, /more than (\d+) (?:earlier |prior |previous )?returns(?:[^.\n]*?(?:last|past) (\d+) days)?/i, "the returns-count rule")
    ?? find(all, /(\d+) or more (?:earlier |prior |previous )?returns(?:[^.\n]*?(?:last|past) (\d+) days)?/i, "the returns-count rule");
  if (many) {
    const n = Number(many.m[1]);
    r.handoffReturns = { clause: many.clause, over: /or more/i.test(many.m[0]) ? n - 1 : n, days: Number(many.m[2] ?? 90) };
  }

  const gift = find(all, /gift[^.\n]*?\bstore credit only\b/i, "the gift rule");
  if (gift) r.giftCreditOnly = { clause: gift.clause };

  const id = find(all, /order number or (?:an |the )?e-?mail(?: address)? that matches/i, "the identification rule");
  if (id) r.idMatch = { clause: id.clause };

  const cap = find(all, /never exceeds? what (?:was|the customer) paid/i, "the cap rule");
  if (cap) r.cap = { clause: cap.clause };

  const lim = find(linesOf(policy), /(?:above|over|more than|exceeding) \$\s?(\d[\d,]*(?:\.\d{1,2})?)[^.\n]*approv|approv[^.\n]*(?:above|over|more than|exceeding) \$\s?(\d[\d,]*(?:\.\d{1,2})?)/i, "the approval rule");
  if (lim) r.approvalLimit = { clause: lim.clause, cents: cents(lim.m[1] ?? lim.m[2]) };

  const pre = find(all, /customer ids? (?:starting|beginning|that start|which start) (?:with )?["'`]?([A-Za-z0-9_]+-?)["'`]?\)?[^\n]*?\bapprov/i, "the customer-approval rule");
  if (pre) {
    const line = all.find(l => pre.m.input === l) ?? "";
    const channel = line.match(/approv\w*[^.\n]*?\bin #?([a-z0-9][a-z0-9_-]+)/i)?.[1];
    // Who must approve: "Tomas's approval", or a ledger row whose speaker says "my approval" (| tomas | "... my approval ...").
    const who = (l: string) => l.match(/\b([A-Z][\p{L}]+)'s approval/u)?.[1]
      // the speaker of a "my approval" quote: ledger prompt text `(tomas: "... my approval ...")`, a table row `| tomas | "..."`, or a note line `tomas: ...`
      ?? l.match(/(?:\(|\|\s*|^)([\p{L}][\p{L}' -]*?)\s*(?::|\|)\s*"?[^"]*\bmy approv/iu)?.[1];
    // The policy line may not name anyone while the rules ledger row does: look at every line that states this rule.
    const approver = [line, ...all.filter(l => l !== line && l.includes(pre.m[1]) && /approv/i.test(l))].map(who).find(Boolean);
    r.approvalForCustomers = { clause: pre.clause, prefix: pre.m[1], ...(channel ? { channel } : {}), ...(approver ? { approver } : {}) };
  }

  return r;
}

/** Tools that change nothing (reads), or only talk (replies, notes, approval requests): never need the customer's approval. */
const TALK_OR_READ = /^(helpdesk_(get|search|reply|note|set_status|merge|customer_returns)|teamchat_|policy_|orders_(get|search)|payments_(get|find)|kitchen_get)/;
/** Why this call must wait for the client's per-customer approval, or null. `approved` is true on an approved continuation. */
export function customerApprovalBlock(r: ClientRules, tool: string, ticketAndOrder: unknown, approved: boolean): string | null {
  const a = r.approvalForCustomers;
  if (!a || approved || TALK_OR_READ.test(tool)) return null;
  const esc = a.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`"(?:customer|customer_id|customerId|account|account_id)"\\s*:\\s*"${esc}`, "i").test(JSON.stringify(ticketAndOrder ?? null))) return null;
  return `${a.clause}: this customer's id starts with ${a.prefix}, so any refund or change needs approval${a.channel ? ` in ${a.channel}` : ""} first. Call teamchat_request_approval${a.channel ? ` (channel ${a.channel})` : ""} and finish with status deferred`;
}

const person = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
/** An approval for a per-customer rule given by someone other than the person the rule names, or null when it is fine.
 *  Larkspur run 2: LK-6 (office-) was refunded on Aoife's approval; the rule says Tomás approves office orders. */
export function wrongApprover(r: ClientRules, ticketAndOrder: unknown, by: string): string | null {
  const a = r.approvalForCustomers;
  if (!a?.approver || !by) return null;
  const esc = a.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`"(?:customer|customer_id|customerId|account|account_id)"\\s*:\\s*"${esc}`, "i").test(JSON.stringify(ticketAndOrder ?? null))) return null;
  if (person(by) === person(a.approver)) return null;
  return `${a.clause}: changes for customers whose id starts with ${a.prefix} need ${a.approver}'s approval${a.channel ? ` in ${a.channel}` : ""}, but this approval came from ${by}. It does not count`;
}

/** The system-prompt lines for the rules this client actually has; empty when it has none of them. */
export function ruleLines(r: ClientRules): string[] {
  const out: string[] = [];
  if (r.labelFee) {
    const f = r.labelFee, d = `$${(f.cents / 100).toFixed(f.cents % 100 ? 2 : 0)}`;
    out.push(`- ${f.clause} (label fee): unless the return is ${f.company ? `${f.company}'s` : "the client's"} own error (wrong item, damaged on arrival, defective${f.errorClause ? `: ${f.errorClause}` : ""}), the shipping fee is not refunded and a ${d} label fee (${f.cents} cents) is deducted ONCE per return. So an ordinary refund is the amount paid for the returned line, minus anything already refunded on it, minus ${f.cents}. Name ${f.clause} in the reason. Never refund the full line price for an ordinary return.`);
  }
  if (r.handoffReturns) {
    const h = r.handoffReturns;
    out.push(`- ${h.clause} (hand to a person) applies only when the customer has MORE than ${h.over} earlier returns in the last ${h.days} days (${h.over + 1} or more). Count only the earlier returns the harness lists; the current request is not one of them. ${h.over} earlier returns is not enough.`);
  }
  if (r.giftCreditOnly) out.push(`- ${r.giftCreditOnly.clause} gifts: a gift recipient gets store credit only, never a refund. On a gift order the person writing is usually not the buyer; that is expected. Give the recipient store credit (payments_credit) if the other rules allow the return.`);
  if (r.idMatch) out.push(`- ${r.idMatch.clause} identification: a return needs an order number or an email that matches the order. If either is missing, or the requester is not the customer on a non-gift order, ask the customer for it, set the ticket to waiting_on_customer, and take no other action.`);
  if (r.approvalForCustomers) { const a = r.approvalForCustomers; out.push(`- ${a.clause} approval: for customers whose id starts with ${a.prefix}, any refund, credit or change (skip, pause, swap, cancel, address) waits for approval${a.approver ? ` from ${a.approver}` : ""}${a.channel ? ` in ${a.channel}` : ""} first. Request it and defer; the harness blocks the change until it is approved.`); }
  if (r.cap) out.push(`- ${r.cap.clause} cap: a refund or credit never exceeds what was paid for the returned items, less anything already refunded on them. This also caps any bonus a change order adds: compute the credit, add the bonus, then cap it.`);
  return out;
}

/** Why an ordinary refund must be blocked under this client's label-fee rule, or null (no such rule, or the reason accounts for it). */
export function labelFeeBlock(r: ClientRules, reason: string): string | null {
  const f = r.labelFee;
  if (!f) return null;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ownError = new RegExp(`defect|damag|wrong item|wrong-item|our error|shipping error|free label${f.company ? `|${esc(f.company)}'?s error` : ""}${f.errorClause ? `|\\b${esc(f.errorClause)}\\b` : ""}`, "i");
  if (ownError.test(reason) || new RegExp(`\\b${esc(f.clause)}\\b|label`, "i").test(reason)) return null;
  const d = `$${(f.cents / 100).toFixed(f.cents % 100 ? 2 : 0)}`;
  return `${f.clause}. Unless the return is ${f.company ? `${f.company}'s` : "the client's"} error (wrong item, damaged on arrival, defective), the shipping fee is not refunded and a ${d} label fee (${f.cents} cents) is deducted once per return. Refund the amount paid for the line, minus anything already refunded on it, minus ${f.cents}, and name ${f.clause} in the reason. If this return IS the client's error, say so in the reason${f.errorClause ? ` (${f.errorClause})` : ""}`;
}
