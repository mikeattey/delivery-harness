// Read-only context the harness fetches in code so the model does not spend steps (and free-tier requests)
// on it: the client's policy pages, the ticket and the order. Everything is best-effort: if a fetch fails or a
// tool is missing, the model still has the tools and can read it itself.
import type { World } from "./world.js";

type Obj = Record<string, any>;

/** Gemini 3 rejects a tool call in the history that has no thought signature. This documented dummy value
 *  is accepted for calls the harness makes itself, and other providers ignore the extra field (tested). */
export const SKIP_SIGNATURE = { google: { thought_signature: "skip_thought_signature_validator" } };

/** Name of the argument that carries an id, from the tool's own schema (the real names are unverified). */
export function argName(tool: any, preferred: string): string {
  const props = Object.keys(tool?.inputSchema?.properties ?? {});
  if (props.includes(preferred)) return preferred;
  const required = ((tool?.inputSchema?.required ?? []) as string[]).filter(r => r !== "idempotency_key");
  return required.length === 1 ? required[0] : preferred;
}

/** Page ids from whatever policy_list returns: an array, or an object holding an array; strings or objects. */
export function policyIds(list: any): string[] {
  let arr: any[] = Array.isArray(list) ? list : [];
  if (!arr.length && list && typeof list === "object") { const first = Object.values(list).find(v => Array.isArray(v)); if (first) arr = first as any[]; }
  return arr.map(x => (typeof x === "string" ? x : x?.id ?? x?.slug ?? x?.name ?? x?.page ?? x?.title))
    .filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 6);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A read-only call that retries on errors such as a help-desk 503, so the model never sees a transient outage. */
export async function readWithRetry(w: World, name: string, args: Obj, attempts = 3): Promise<any> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try { return await w.callRaw(name, args); } catch (e) { last = e; await sleep(250 * (i + 1)); }
  }
  throw last;
}

const policyCache = new Map<string, string>();
export function clearPolicyCache(productId: string) { for (const k of [...policyCache.keys()]) if (k.startsWith(`${productId}|`)) policyCache.delete(k); }
/** The client's policy pages as text, cached per product and per number of live change orders. */
export async function loadPolicy(w: World, tools: any[], cacheKey: string): Promise<string> {
  const cached = policyCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const list = tools.find(t => t.name === "policy_list"), read = tools.find(t => t.name === "policy_read");
  if (!list || !read) return "";
  try {
    const arg = argName(read, "page");
    const parts: string[] = [];
    for (const id of policyIds(await readWithRetry(w, "policy_list", {}))) {
      const r = await readWithRetry(w, "policy_read", { [arg]: id });
      parts.push(`### ${id}\n${(typeof r === "string" ? r : JSON.stringify(r)).slice(0, 6000)}`);
    }
    const out = parts.join("\n\n").slice(0, 12000);
    if (out) policyCache.set(cacheKey, out); // empty or failed reads are not cached: try again next time
    return out;
  } catch { return ""; }
}
