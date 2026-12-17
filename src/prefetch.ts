// Read-only context the harness fetches in code so the model does not spend steps (and free-tier requests)
// on it: the client's policy pages, the ticket and the order. Everything is best-effort: if a fetch fails or a
// tool is missing, the model still has the tools and can read it itself.
import { mkdirSync, writeFileSync } from "node:fs";
import type { World } from "./world.js";
import { unwrap } from "./shape.js";
import { dataDir } from "./paths.js";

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

/** Page ids from whatever policy_list returns: an array, or an object holding an array (at any depth, inside the
 *  world's envelope or not); strings or objects. */
export function policyIds(list: any): string[] {
  const queue: any[] = [unwrap(list)];
  let arr: any[] = [];
  for (let n = 0; queue.length && n < 200 && !arr.length; n++) {
    const v = queue.shift();
    if (Array.isArray(v)) { arr = v; break; }
    if (v && typeof v === "object") queue.push(...Object.values(v));
  }
  return arr.map(x => (typeof x === "string" ? x : x?.id ?? x?.page_id ?? x?.slug ?? x?.name ?? x?.page ?? x?.title))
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
const policyPages = new Map<string, Map<string, string>>(); // cache key -> page id -> text
const policyLoading = new Map<string, Promise<string>>();   // one load at a time per key (a burst of tickets must not stampede)
export function clearPolicyCache(productId: string) {
  for (const m of [policyCache, policyPages, policyLoading] as Map<string, unknown>[]) for (const k of [...m.keys()]) if (k.startsWith(`${productId}|`)) m.delete(k);
}

/** The client's policy pages as text, cached per product and per number of live change orders. */
export function loadPolicy(w: World, tools: any[], cacheKey: string): Promise<string> {
  const cached = policyCache.get(cacheKey);
  if (cached !== undefined) return Promise.resolve(cached);
  let p = policyLoading.get(cacheKey);
  if (!p) { p = fetchPolicy(w, tools, cacheKey).finally(() => policyLoading.delete(cacheKey)); policyLoading.set(cacheKey, p); }
  return p;
}

async function fetchPolicy(w: World, tools: any[], cacheKey: string): Promise<string> {
  const list = tools.find(t => t.name === "policy_list"), read = tools.find(t => t.name === "policy_read");
  if (!list || !read) return "";
  try {
    const arg = argName(read, "page");
    const parts: string[] = [], pages = new Map<string, string>();
    let ids = policyIds(await readWithRetry(w, "policy_list", {}));
    if (!ids.length) ids = ["returns"]; // the list had a shape we could not read; "returns" is the page the Halden world serves
    for (const id of ids) {
      const r = await readWithRetry(w, "policy_read", { [arg]: id });
      const text = typeof r === "string" ? r : JSON.stringify(r);
      pages.set(id, text);
      parts.push(`### ${id}\n${text.slice(0, 6000)}`);
    }
    const out = parts.join("\n\n").slice(0, 12000);
    if (out) {
      policyCache.set(cacheKey, out); policyPages.set(cacheKey, pages); // empty or failed reads are not cached
      try { mkdirSync(`${dataDir()}/policy`, { recursive: true }); writeFileSync(`${dataDir()}/policy/${cacheKey.replace(/[^A-Za-z0-9._-]/g, "_")}.md`, [...pages].map(([id, t]) => `### ${id}\n${t}`).join("\n\n")); } catch { /* evidence file only */ }
    }
    return out;
  } catch { return ""; }
}

/** Answer the model's own policy_list / policy_read from what the harness already read, without another world call.
 *  Returns undefined when nothing is cached for that page, so the real tool is called instead. */
export function policyAnswer(cacheKey: string, name: string, args: Obj): unknown | undefined {
  const pages = policyPages.get(cacheKey);
  if (!pages) return undefined;
  if (name === "policy_list") return { pages: [...pages.keys()].map(id => ({ id })) };
  if (name === "policy_read") {
    const id = Object.values(args ?? {}).map(String).find(v => pages.has(v));
    return id !== undefined ? { id, text: pages.get(id) } : undefined;
  }
  return undefined;
}
