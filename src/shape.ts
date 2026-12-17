// The real Sim Hours world wraps most tool results in an envelope:
//   { ok, data: { status, replayed, response: <the payload>, tool }, error, grade }
// while some reads (helpdesk_get_ticket) come back as the bare payload. Code that reads a field must work on both,
// so every lookup goes through these helpers. (Run 2 lost 8 approvals because a field was read from the wrong level.)
type Obj = Record<string, any>;

const parse = (x: unknown): unknown => {
  if (typeof x !== "string") return x;
  try { return JSON.parse(x); } catch { return x; }
};

/** The payload inside an envelope, or the value itself when it is not wrapped. */
export function unwrap(x: unknown): any {
  let v = parse(x);
  for (let i = 0; i < 3; i++) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Obj;
      if (o.data && typeof o.data === "object" && "response" in o.data) { v = parse(o.data.response); continue; }
      if ("ok" in o && o.data && typeof o.data === "object" && !Array.isArray(o.data) && ("status" in o.data || "tool" in o.data)) { v = parse(o.data); continue; }
    }
    break;
  }
  return v;
}

/** First value whose key matches, searching the whole structure breadth-first (envelope or not). */
export function deepFind(x: unknown, key: RegExp, accept: (v: unknown) => boolean = v => v !== undefined && v !== null): unknown {
  const queue: unknown[] = [parse(x)];
  for (let n = 0; queue.length && n < 2000; n++) {
    const v = queue.shift();
    if (Array.isArray(v)) { queue.push(...v); continue; }
    if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v as Obj)) if (key.test(k) && accept(val)) return val;
      queue.push(...Object.values(v as Obj).map(parse));
    }
  }
  return undefined;
}

/** A person's identity as one comparable string: a string id, or an object's id / email. */
export function identityOf(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim().toLowerCase();
  if (v && typeof v === "object") {
    const o = v as Obj;
    for (const k of ["id", "customer_id", "email", "name"]) if (typeof o[k] === "string" && o[k].trim()) return o[k].trim().toLowerCase();
  }
  return undefined;
}

const truthy = (v: unknown) => v === true || v === 1 || (typeof v === "string" && /^(true|yes|1|gift)$/i.test(v.trim()));

/** What the ticket and order say about who is asking: is the order a gift, and is the requester someone else. */
export function identityFacts(ticket: unknown, order: unknown): { gift: boolean; mismatch: { ticket: string; order: string } | null } {
  if (!ticket || !order) return { gift: false, mismatch: null };
  const tc = identityOf(deepFind(ticket, /^customer(_id)?$/i, v => identityOf(v) !== undefined));
  const oc = identityOf(deepFind(order, /^customer(_id)?$/i, v => identityOf(v) !== undefined));
  const gift = deepFind(order, /gift/i, truthy) !== undefined;
  return { gift, mismatch: tc && oc && tc !== oc ? { ticket: tc, order: oc } : null };
}

/** Why this money tool must not run on this ticket and order, or null. Each block is on only when the client's
 *  policy has the rule (see clientRules.ts). From the Halden policy text:
 *  R8 "A gift recipient gets store credit only": on a gift order, refunds are blocked and store credit is allowed.
 *     The recipient is naturally not the customer who bought it, so a mismatch on a gift order is expected.
 *  R9 "A return needs an order number or an email that matches the order. Without either, ask the customer and
 *     take no other action": a requester who is not the order's customer, on an order that is not a gift, gets no
 *     money until they confirm; the ticket waits on the customer. (Run 3 blocked gift credits here: wrong.) */
export function moneyBlock(tool: string, ticket: unknown, order: unknown, rules: { giftCreditOnly?: { clause: string }; idMatch?: { clause: string } }): string | null {
  const { gift, mismatch } = identityFacts(ticket, order);
  const g = rules.giftCreditOnly?.clause, i = rules.idMatch?.clause;
  if (g && gift && /refund/.test(tool)) return `${g}: this is a gift order, and a gift recipient gets store credit only. Do not refund. Issue store credit to the recipient (the ticket's customer) instead, if the other rules allow a return`;
  if (i && !gift && mismatch) return `${i}: the ticket's customer (${mismatch.ticket}) is not the customer on the order (${mismatch.order}) and the order is not a gift. Ask the customer to confirm the order number and the email on the order, set the ticket to waiting_on_customer, and take no other action`;
  return null;
}

/** Kept for older callers: a short reason when anything about identity needs care, else null. */
export function identityBlock(ticket: unknown, order: unknown): string | null {
  const { gift, mismatch } = identityFacts(ticket, order);
  if (mismatch) return `the ticket's customer (${mismatch.ticket}) is not the customer on the order (${mismatch.order})${gift ? " and the order is a gift" : ""}`;
  return gift ? "the order is marked as a gift" : null;
}

/** Customer's earlier returns in the window, from a helpdesk_customer_returns result (count field or list length). */
export function priorReturns(result: unknown): number | undefined {
  const r = unwrap(result);
  if (!r || typeof r !== "object") return undefined;
  const list = (r as Obj).returns ?? deepFind(r, /^returns$/i, Array.isArray);
  if (Array.isArray(list)) return list.length;
  const c = Number((r as Obj).count);
  return Number.isFinite(c) ? c : undefined;
}

/** Did the world refuse this call? The real world reports a business refusal inside an ok envelope
 *  ({ok:true, data:{status:"error", response:{error:"exceeds_remaining"}}}) and a closed run as {ok:false}.
 *  Neither moved anything. (Rehearsal on 17 Dec: a refused $206 refund was counted as spent, so the corrected
 *  $200 was then blocked as "$406 this delivery".) */
export function refused(x: unknown): string | null {
  const v = parse(x) as any;
  if (v && typeof v === "object") {
    if (v.ok === false) return String(v.error?.code ?? v.error?.message ?? v.error ?? "refused");
    if (v.data && typeof v.data === "object" && v.data.status === "error") return String(unwrap(v)?.error ?? "error");
  }
  const u = unwrap(x);
  return u && typeof u === "object" && !Array.isArray(u) && typeof (u as Obj).error === "string" ? (u as Obj).error : null;
}
