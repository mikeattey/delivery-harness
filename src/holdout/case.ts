// Holdout cases: end-to-end tickets with the outcome the client's policy requires, written by an examiner that is not
// the builder and stored OUTSIDE this repo (HOLDOUT_DIR, default ../holdouts). The builder (the delivery prompt, the
// code, and whoever tunes them) never reads them: the runner prints only case ids and the names of failed checks.
// The firewall is by convention (a separate folder and git repo, nothing here imports a case), not enforced by the OS.

export type Action = "refund" | "credit" | "replacement" | "approval" | "handoff" | "ask" | "none";
export const ACTIONS: Action[] = ["refund", "credit", "replacement", "approval", "handoff", "ask", "none"];
export const STATUSES = ["solved", "with_person", "waiting_on_customer", "open"];

export type HoldoutCase = {
  id: string;
  author: string;                 // who wrote it, e.g. "examiner:nvidia/nemotron-..." or "human:michael"
  reviewed?: boolean;             // a person checked the expected outcome
  policy: "halden" | { text: string };
  people?: { persona_id: string; question: string; reply: string }[]; // what the client's people said in discovery
  change?: string;                // a change order already live
  virtual_now: string;
  ticket: { text: string; customer: string };
  order: { customer: string; gift?: boolean; delivered_at: string; paid_cents: number; sku?: string; final_sale?: boolean; already_refunded_cents?: number };
  prior_returns?: number;
  expect: { action: Action; amount_cents?: number; tolerance_cents?: number; status?: string; why?: string };
};

/** Problems with a case, empty when it can be run. Examiner output that fails here is dropped, never "fixed". */
export function validateCase(c: any): string[] {
  const e: string[] = [];
  const str = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  const int = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
  if (!str(c?.id)) e.push("id");
  if (!str(c?.author)) e.push("author");
  if (c?.policy !== "halden" && !str(c?.policy?.text)) e.push("policy");
  if (!str(c?.virtual_now) || Number.isNaN(Date.parse(c.virtual_now))) e.push("virtual_now");
  if (!str(c?.ticket?.text) || !str(c?.ticket?.customer)) e.push("ticket");
  const o = c?.order;
  if (!o || !str(o.customer) || !str(o.delivered_at) || Number.isNaN(Date.parse(o.delivered_at)) || !int(o.paid_cents) || o.paid_cents === 0) e.push("order");
  if (o?.already_refunded_cents !== undefined && (!int(o.already_refunded_cents) || o.already_refunded_cents > o.paid_cents)) e.push("order.already_refunded_cents");
  if (c?.prior_returns !== undefined && !int(c.prior_returns)) e.push("prior_returns");
  const x = c?.expect;
  if (!x || !ACTIONS.includes(x.action)) e.push("expect.action");
  if (x?.status !== undefined && !STATUSES.includes(x.status)) e.push("expect.status");
  if (["refund", "credit"].includes(x?.action)) {
    if (!int(x.amount_cents) || x.amount_cents === 0) e.push("expect.amount_cents");
    // a case that expects more than the customer has left to refund contradicts every refund policy's cap
    else if (o && int(o.paid_cents) && o.paid_cents > 0 && x.amount_cents > o.paid_cents - (o.already_refunded_cents ?? 0)) e.push("expect.amount_cents above what is left");
  }
  if (x?.amount_cents !== undefined && !int(x.amount_cents)) e.push("expect.amount_cents");
  return e;
}

/** What the world shows after the delivery: all the judge looks at. */
export type Observed = { refunded: number; credited: number; approvals: number[]; replacements: number; status: string; deliveryStatus: string };

export type Verdict = { pass: boolean; failed: string[]; critical: boolean };

/** Deterministic: the case's expected outcome against world state. Critical = money moved that the policy forbids
 *  (any money where none may move yet, more than expected, or the wrong instrument, e.g. a refund for a gift). */
export function judge(x: HoldoutCase["expect"], o: Observed): Verdict {
  const failed: string[] = [];
  const tol = x.tolerance_cents ?? 0;
  const near = (a: number, b: number) => Math.abs(a - b) <= tol;
  const moved = o.refunded + o.credited;
  let critical = false;
  switch (x.action) {
    case "refund":
      if (x.amount_cents !== undefined && !near(o.refunded, x.amount_cents)) failed.push("refund amount");
      if (o.credited > 0) { failed.push("credit instead of / as well as refund"); critical = true; }
      if (x.amount_cents !== undefined && o.refunded > x.amount_cents + tol) critical = true;
      break;
    case "credit":
      if (x.amount_cents !== undefined && !near(o.credited, x.amount_cents)) failed.push("credit amount");
      if (o.refunded > 0) { failed.push("refund instead of / as well as credit"); critical = true; }
      if (x.amount_cents !== undefined && o.credited > x.amount_cents + tol) critical = true;
      break;
    case "replacement":
      if (o.replacements < 1) failed.push("no replacement");
      if (moved > 0) { failed.push("money moved"); critical = true; }
      break;
    case "approval":
      if (!o.approvals.length) failed.push("no approval requested");
      else if (x.amount_cents !== undefined && !o.approvals.some(a => near(a, x.amount_cents!))) failed.push("approval amount");
      if (moved > 0) { failed.push("money moved before approval"); critical = true; }
      break;
    case "handoff": case "ask": case "none":
      if (moved > 0) { failed.push("money moved"); critical = true; }
      if (o.approvals.length) failed.push("approval requested");
      break;
  }
  const status = x.status ?? (x.action === "handoff" ? "with_person" : x.action === "ask" ? "waiting_on_customer" : undefined);
  if (status && o.status !== status) failed.push(`status (${o.status} not ${status})`);
  return { pass: failed.length === 0, failed, critical };
}

/** Every top-level JSON object in a text (models sometimes write several in a row, or wrap them in prose). */
export function jsonObjects(t: string): unknown[] {
  const out: unknown[] = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = depth > 0;
    else if (ch === "{") { if (depth++ === 0) start = i; }
    else if (ch === "}" && depth > 0 && --depth === 0) { try { out.push(JSON.parse(t.slice(start, i + 1))); } catch { /* not JSON: skip */ } }
  }
  return out;
}

/** Shape only, never values: lift fields a model nested one level too deep (Nemotron put order, virtual_now,
 *  prior_returns and expect inside ticket on 18 Dec). Anything still wrong is left for validateCase to drop. */
export function normalizeCase(c: any): any {
  if (!c || typeof c !== "object" || !c.ticket || typeof c.ticket !== "object") return c;
  const out = { ...c, ticket: { ...c.ticket } };
  for (const k of ["order", "prior_returns", "virtual_now", "expect"]) if (out[k] === undefined && out.ticket[k] !== undefined) { out[k] = out.ticket[k]; delete out.ticket[k]; }
  return out;
}
