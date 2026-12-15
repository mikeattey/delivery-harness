// The four Factory contract v1 tools. Shapes follow the Sim Hours contract guide (read 15 Dec).
// Each handler is idempotent: orders on order_id, deliveries on request_id.
import { store } from "./store.js";

type Obj = Record<string, any>;

export function describe() {
  return { contract_version: "1", name: "delivery-harness", version: "0.1.0" };
}

export function submitOrder(a: Obj) {
  for (const k of ["order_id", "run_id", "kind", "client_name", "request_text", "world", "virtual_now"]) {
    if (a?.[k] === undefined) return { accepted: false, message: `missing ${k}` };
  }
  const prior = store.getOrder(a.order_id);
  if (prior) return JSON.parse(prior.result); // repeat: same answer, no second order
  const result = { accepted: true, product_id: a.kind === "change" ? a.product_id ?? a.order_id : a.order_id, message: "queued" };
  store.putOrder(a.order_id, a.run_id, a.kind, a, result);
  // TODO: start discovery/build here. Only call world.mcp_url when it starts with "https://"
  // (Check contract sends a synthetic URL).
  return result;
}

export function orderStatus(a: Obj) {
  const o = store.getOrder(a?.order_id);
  if (!o) return { state: "failed", note: "unknown order_id" };
  return { state: o.state, stage: "skeleton" };
}

export function deliver(a: Obj) {
  for (const k of ["product_id", "request_id", "kind", "virtual_now", "payload"]) {
    if (a?.[k] === undefined) return { request_id: a?.request_id ?? "", status: "rejected", summary: `missing ${k}` };
  }
  const prior = store.getDelivery(a.request_id);
  if (prior) return JSON.parse(prior.result); // same request_id: return the first result, change nothing
  // TODO: route to the live version. Skeleton rejects so nothing is silently dropped.
  const result = { request_id: a.request_id, status: "rejected", summary: "not implemented yet" };
  store.putDelivery(a.request_id, a.product_id, a.kind, a, result);
  return result;
}

export const tools: Record<string, (a: Obj) => unknown> = {
  describe: () => describe(),
  submit_order: submitOrder,
  order_status: orderStatus,
  deliver,
};
