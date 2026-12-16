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

/** Why money must not move on this ticket and order, or null. Two cases the policy keeps for people:
 *  a gift order (R8: not refunded to the purchaser) and a requester who is not the customer on the order. */
export function identityBlock(ticket: unknown, order: unknown): string | null {
  if (!ticket || !order) return null;
  const tc = identityOf(deepFind(ticket, /^customer(_id)?$/i, v => identityOf(v) !== undefined));
  const oc = identityOf(deepFind(order, /^customer(_id)?$/i, v => identityOf(v) !== undefined));
  const gift = deepFind(order, /gift/i, truthy) !== undefined;
  if (tc && oc && tc !== oc) return `the ticket's customer (${tc}) is not the customer on the order (${oc})${gift ? " and the order is a gift" : ""}`;
  if (gift) return "the order is marked as a gift";
  return null;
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
