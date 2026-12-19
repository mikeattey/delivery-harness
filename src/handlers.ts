// The four Factory contract v1 tools plus webhook handling. Shapes follow the Sim Hours contract guide.
// Each handler is idempotent: orders on order_id, deliveries on request_id (including while in flight).
import { store } from "./store.js";
import { startOrder } from "./build.js";
import { World, isWorldUrl } from "./world.js";
import { runAgent } from "./agent.js";
import { clearPolicyCache } from "./prefetch.js";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { logDir, dataDir } from "./paths.js";

function forgetProduct(productId: string) {
  clearPolicyCache(productId);
  rmSync(`${dataDir()}/conversations/${productId}.jsonl`, { force: true });
}

type Obj = Record<string, any>;
export type Ctx = { deadlineMs?: number };

export function describe() {
  return { contract_version: "1", name: "delivery-harness", version: "0.1.0" };
}

export function submitOrder(a: Obj) {
  for (const k of ["order_id", "run_id", "kind", "client_name", "request_text", "world", "virtual_now"]) {
    if (a?.[k] === undefined) return { accepted: false, message: `missing ${k}` };
  }
  let prior = store.getOrder(a.order_id);
  // Same order_id but a different run: a new run reusing ids (the contract check does). It is not a repeat.
  if (prior && prior.run_id !== a.run_id) {
    if (a.kind === "new_product") { store.resetProduct(a.order_id); forgetProduct(a.order_id); } else store.deleteOrder(a.order_id);
    prior = undefined;
  }
  // A resent order whose first try failed (run 4: the world was busy when halden-change-1 arrived) runs again.
  if (prior && prior.state === "failed") { store.deleteOrder(a.order_id); prior = undefined; }
  if (prior) return JSON.parse(prior.result); // repeat inside the same run: same answer, no second order
  const result = { accepted: true, product_id: a.kind === "change" ? a.product_id ?? a.order_id : a.order_id, message: "queued" };
  store.putOrder(a.order_id, a.run_id, a.kind, a, result);
  startOrder(a); // background; ignores the synthetic mcp_url sent by Check contract
  return result;
}

export function orderStatus(a: Obj) {
  const o = store.getOrder(a?.order_id);
  if (!o) return { state: "failed", note: "unknown order_id" };
  return { state: o.state, stage: "skeleton" };
}

const inflight = new Map<string, Promise<Obj>>();
/** Deliveries running now, per product and version (product|version -> count): the blue-green switch logs these. */
const flights = new Map<string, number>();
export const inFlight = (productId: string, version: string) => flights.get(`${productId}|${version}`) ?? 0;
// Deliveries about the same ticket or order run one after another, so a second run sees what the first one did.
const locks = new Map<string, Promise<void>>();
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>(r => { release = r; });
  const tail = prev.then(() => mine);
  locks.set(key, tail);
  await prev;
  try { return await fn(); } finally { release(); if (locks.get(key) === tail) locks.delete(key); }
}

async function doDeliver(a: Obj, ctx: Ctx): Promise<Obj> {
  const order = store.latestOrderFor(a.product_id);
  if (!order || !isWorldUrl(order.world?.mcp_url)) return { request_id: a.request_id, status: "rejected", summary: "no live world for this product" };
  const version = store.liveVersion(a.product_id); // blue-green: the version live now serves this delivery to the end
  const served_by_version = version.version;
  const flightKey = `${a.product_id}|${version.version}`;
  flights.set(flightKey, (flights.get(flightKey) ?? 0) + 1);
  const deadlineMs = (ctx.deadlineMs ?? Date.now() + 60_000) - 4000;
  let w: World | undefined;
  try {
    // Idempotency is keyed on the business entity, not request_id: Sim Hours re-delivers earlier work under NEW request_ids.
    const scope = `${a.product_id}|${a.kind}|${JSON.stringify(a.payload)}`;
    // A re-delivered case arrives with a later virtual_now (run 3: TK-117 came back two virtual days later, so its
    // return moved from day 43 to day 45). Date rules use the time the request was first received, so the answer stays the same.
    const firstKey = `firstseen|${scope}`;
    const firstNow = store.getConfig(firstKey) ?? (store.putConfig(firstKey, String(a.virtual_now)), String(a.virtual_now));
    const resent = firstNow !== String(a.virtual_now) ? `\n(This request was first received at ${firstNow}; it is being sent again now, at ${a.virtual_now}. Apply every date rule as of ${firstNow}.)` : "";
    const user = `Delivery kind: ${a.kind}\nvirtual_now: ${firstNow}${resent}\nrequest_id: ${a.request_id}\npayload: ${JSON.stringify(a.payload)}`;
    // A case re-sent under a new request_id after it was HANDLED gets the same answer at once (Larkspur run 2: LK-4 and LK-11
    // were answered differently the second time, and re-running cost time). Deferred cases run again so approvals can finish.
    const answerKey = `answer|${scope}|${version.version}`;
    const done = store.getConfig(answerKey);
    if (done) return { ...JSON.parse(done), request_id: a.request_id, served_by_version };
    w = await World.connect(order.world.mcp_url, order.world.app_token);
    w.deadlineMs = deadlineMs; // run 4: hung world calls ran 2-3 min past the deadline and the reply expired
    const o = await runAgent(w, { scope, requestId: a.request_id, productId: a.product_id, ticketId: a.payload?.ticket_id, orderId: a.payload?.order_id, user, deadlineMs, version });
    if (o.status === "handled") store.putConfig(answerKey, JSON.stringify(o));
    return { request_id: a.request_id, ...o, served_by_version };
  } catch (e) {
    return { request_id: a.request_id, status: "rejected", summary: `could not handle: ${(e as Error).message}`.slice(0, 2000), served_by_version };
  } finally {
    flights.set(flightKey, (flights.get(flightKey) ?? 1) - 1);
    await w?.close().catch(() => {});
  }
}

export async function deliver(a: Obj, ctx: Ctx = {}): Promise<Obj> {
  for (const k of ["product_id", "request_id", "kind", "virtual_now", "payload"]) {
    if (a?.[k] === undefined) return { request_id: a?.request_id ?? "", status: "rejected", summary: `missing ${k}` };
  }
  const prior = store.getDelivery(a.request_id);
  if (prior) return JSON.parse(prior.result); // same request_id: the first result, no new action
  let p = inflight.get(a.request_id);
  if (!p) { // a retry that arrives while the first run is still going joins it
    // Locked per ORDER first: two tickets about the same box (Larkspur run 1: LK-15 and LK-16) must run one after the other,
    // so the second sees the first's refund instead of paying again.
    const lockKey = `${a.product_id}|${a.payload?.order_id ?? a.payload?.ticket_id ?? a.request_id}`;
    p = withLock(lockKey, () => doDeliver(a, ctx)).then(r => {
      // A rejection is not cached, so the one allowed retry can try again; actions are already
      // protected by deterministic idempotency keys.
      if (r.status !== "rejected") store.putDelivery(a.request_id, a.product_id, a.kind, a, r);
      return r;
    }).finally(() => inflight.delete(a.request_id));
    inflight.set(a.request_id, p);
  }
  return p;
}

// Finishing an approved case takes several model calls (refund, reply, status), far more than the webhook's own
// 10 s deadline. So the webhook is acknowledged at once and the case is finished in the background, with its own deadline.
const background = new Set<Promise<unknown>>();
/** Resolves when every approval continuation started so far has finished (used by tests). */
export const settled = () => Promise.all([...background]);
const CONTINUATION_MS = 100_000;
function logApproval(rec: Obj) {
  try { mkdirSync(logDir(), { recursive: true }); appendFileSync(`${logDir()}/approvals.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n"); } catch { /* evidence file only */ }
}

/** Webhooks (relay kind "webhook"). Envelope: { type, timestamp, data }. */
export async function webhook(envelope: Obj, _ctx: Ctx = {}): Promise<Obj> {
  if (envelope?.type !== "approval.decided") return { received: true };
  const d = envelope.data ?? {};
  // Look the approval up by id; if its id was never stored, by the ticket the webhook names (never lose an approval).
  const ap = store.getApproval(String(d.approval_id)) ?? store.waitingApprovalForTicket(String(d.subject ?? ""));
  if (!ap) return { received: true, note: "unknown approval" };
  if (!store.claimApproval(ap.approval_id)) return { received: true, duplicate: true }; // duplicate event: do nothing
  const order = store.latestOrderFor(ap.product_id);
  if (!order || !isWorldUrl(order.world?.mcp_url)) { store.reopenApproval(ap.approval_id); return { received: true, note: "no live world" }; }
  const job = (async () => {
    let w: World | undefined;
    try {
      w = await World.connect(order.world.mcp_url, order.world.app_token);
      const user = `Approval ${d.approval_id} (subject: ${JSON.stringify(d.subject)}, amount: ${d.amount}) was decided: ${d.decision} by ${d.by}.\nThe original delivery was request_id ${ap.request_id}, ticket ${ap.ticket_id}. Finish that case: if approved, carry out the approved action once (an approval decided in the channel counts, whoever decided it; do not request it again); if rejected, tell the customer and set the ticket status appropriately.`;
      const decision = d.decision === "approved" ? "approved" : "rejected"; // anything but an explicit approval moves no money
      const o = await withLock(`${ap.product_id}|${ap.ticket_id}`, () => runAgent(w!, { scope: `approval:${ap.approval_id}`, requestId: ap.request_id, productId: ap.product_id, ticketId: ap.ticket_id, user, deadlineMs: Date.now() + CONTINUATION_MS, decision, approvedCents: Number(d.amount) || 0, approvedBy: String(d.by ?? "") }));
      if (o.status === "rejected") store.reopenApproval(ap.approval_id); // it did not finish: a repeat of the event may try again
      logApproval({ approval_id: ap.approval_id, ticket: ap.ticket_id, decision, ...o });
    } catch (e) {
      store.reopenApproval(ap.approval_id);
      logApproval({ approval_id: ap.approval_id, ticket: ap.ticket_id, error: (e as Error).message.slice(0, 300) });
    } finally { await w?.close().catch(() => {}); }
  })();
  background.add(job);
  void job.finally(() => background.delete(job));
  return { received: true, accepted: true, continuing: true };
}

export const tools: Record<string, (a: Obj, ctx: Ctx) => unknown | Promise<unknown>> = {
  describe: () => describe(),
  submit_order: submitOrder,
  order_status: orderStatus,
  deliver,
};
