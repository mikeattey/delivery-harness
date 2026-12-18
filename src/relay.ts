// Relay loop: endpoint_inbox_next -> endpoint_inbox_ack -> handle -> endpoint_reply.
// Inbox item shape, verified from real items on 15 Dec (health and contract checks):
//   { message_id, run_id, kind: "health"|"call"|..., sent_at, deadline, deadline_ms,
//     delivery (attempt number), tool, args }
// "webhook" items have not been seen yet; their fields are unverified.
// Every raw item is still appended to logs/relay-items.jsonl.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { appendFileSync, mkdirSync } from "node:fs";
import { tools, describe, webhook } from "./handlers.js";
import { store } from "./store.js";
import { logDir } from "./paths.js";

// Never write world tokens or secrets to disk: redact by key name and by token shape.
export function redact(v: any): any {
  if (typeof v === "string") return v.replace(/swanrun\.[A-Za-z0-9._-]+/g, "<redacted>");
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /token|secret|key|authorization/i.test(k) && typeof x === "string" ? "<redacted>" : redact(x)]));
  return v;
}
/** One line per item with the timings that decide the availability score: how long it sat in the inbox before the
 *  harness picked it up, how long the work took, and how much of the deadline was left when the reply went out. */
export function replyRecord(item: any, receivedAt: number, handledMs: number, repliedAt: number, reply: any, sent: any) {
  const sentAt = Date.parse(item.sent_at), deadline = Number(item.deadline_ms) || Date.parse(item.deadline);
  const a = item.args ?? {}, out = reply?.output ?? {};
  return {
    at: new Date(repliedAt).toISOString(), message_id: item.message_id, kind: item.kind, tool: item.tool ?? item.type,
    subject: a.payload?.ticket_id ?? a.order_id ?? item.body?.data?.subject ?? "",
    pickup_lag_ms: Number.isFinite(sentAt) ? receivedAt - sentAt : null, handled_ms: handledMs,
    since_sent_ms: Number.isFinite(sentAt) ? repliedAt - sentAt : null,
    deadline_margin_ms: Number.isFinite(deadline) ? deadline - repliedAt : null,
    outcome: reply?.error ? `error:${reply.error.code}` : out.status ?? (out.accepted === false ? "not_accepted" : "ok"),
    summary: String(out.summary ?? out.message ?? "").slice(0, 200), reply_result: sent?.status ?? sent?.error ?? null,
  };
}
const logReply = (rec: unknown) => {
  const dir = logDir();
  mkdirSync(dir, { recursive: true });
  appendFileSync(`${dir}/relay-replies.jsonl`, JSON.stringify(rec) + "\n");
};
const log = (o: unknown) => {
  const dir = logDir();
  mkdirSync(dir, { recursive: true });
  appendFileSync(`${dir}/relay-items.jsonl`, JSON.stringify(redact(o)) + "\n");
};

// Debug log: one line per relay call with its duration and outcome, always written to logs/relay-debug.jsonl;
// also printed when RELAY_DEBUG=1. Arguments are not logged (they can hold tokens); only the message id.
const DEBUG = process.env.RELAY_DEBUG === "1";
/** "fetch failed" hides the network error; its cause says which (connect timeout, reset, DNS). */
export const why = (e: unknown) => { const x = e as any; return [x?.message, x?.cause?.code, x?.cause?.message].filter(Boolean).join(" | "); };
export function dbg(rec: Record<string, unknown>) {
  const line = { at: new Date().toISOString(), ...rec };
  try { const dir = logDir(); mkdirSync(dir, { recursive: true }); appendFileSync(`${dir}/relay-debug.jsonl`, JSON.stringify(redact(line)) + "\n"); } catch { /* never let logging break the relay */ }
  if (DEBUG) console.log("[relay]", line.at.slice(11, 23), Object.entries(rec).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" "));
}

/** Per-call timeouts. The SDK default is 60 s for every request; a long poll of wait_s needs more than wait_s. */
export const timeoutFor = (name: string, args: Record<string, unknown>) =>
  name === "endpoint_inbox_next" ? (Number(args.wait_s ?? 20) + 25) * 1000 : Number(process.env.RELAY_CALL_TIMEOUT_MS ?? 30000);

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const t0 = Date.now(), mid = args.message_id;
  try {
    const r: any = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutFor(name, args) });
    const text = r.content?.find((c: any) => c.type === "text")?.text;
    let out: any;
    if (r.structuredContent) out = r.structuredContent;
    else { try { out = text ? JSON.parse(text) : r; } catch { out = text ?? r; } }
    dbg({ call: name, ms: Date.now() - t0, ok: true, ...(mid ? { message_id: mid } : {}), ...(name === "endpoint_inbox_next" ? { got: out?.item ? (out.item.tool ?? out.item.kind) : "empty" } : { status: out?.status }) });
    return out;
  } catch (e) {
    dbg({ call: name, ms: Date.now() - t0, ok: false, ...(mid ? { message_id: mid } : {}), error: why(e) });
    throw e;
  }
}

/** A reply is the one call that must not be lost: retry it on the newest connection. */
let current: Client | undefined;
async function replyWithRetry(client: Client, args: Record<string, unknown>) {
  let last: unknown;
  for (let i = 0; i < 4; i++) {
    try { return await call(current ?? client, "endpoint_reply", args); }
    catch (e) { last = e; await new Promise(r => setTimeout(r, 1000 * 2 ** i)); }
  }
  throw last;
}

async function handle(item: any): Promise<{ output?: unknown; error?: { code: string } }> {
  const ctx = { deadlineMs: Number(item.deadline_ms) || undefined };
  const kind = item.kind ?? item.type;
  if (kind === "health" || kind === "probe") return { output: describe() };
  if (kind === "call") {
    const fn = tools[item.tool];
    if (!fn) return { error: { code: "unknown_tool" } };
    return { output: await fn(item.args ?? {}, ctx) };
  }
  // Webhook item fields are unverified: accept the envelope in args or body.
  if (kind === "webhook") return { output: await webhook(item.args?.body ?? item.args ?? item.body ?? {}, ctx) };
  return { error: { code: "unsupported_kind" } };
}

export async function runRelay(url: string, key: string, signal: AbortSignal) {
  const client = new Client({ name: "delivery-harness", version: "0.1.0" });
  const t0 = Date.now();
  // The handshake gets 15 s, not the SDK's 60 s: when Sim Hours drops a connection, trying again is faster than waiting.
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  }), { timeout: Number(process.env.RELAY_CONNECT_TIMEOUT_MS ?? 15000) });
  current = client;
  dbg({ event: "connected", ms: Date.now() - t0 });
  console.log(new Date().toISOString().slice(11, 19), "relay connected");
  // A timed-out poll is not a dead connection: poll again, and reconnect only after several failures in a row.
  let failures = 0;
  while (!signal.aborted) {
    let next: any;
    try { next = await call(client, "endpoint_inbox_next", { wait_s: 20 }); failures = 0; }
    catch (e) {
      if (++failures >= 3) throw e;
      console.error(new Date().toISOString().slice(11, 19), "inbox poll failed", `(${failures}/3)`, why(e));
      await new Promise(r => setTimeout(r, 1000 * failures));
      continue;
    }
    const item = next?.item;
    if (!item) continue;
    const receivedAt = Date.now();
    log({ at: new Date().toISOString(), item });
    const id = item.message_id;
    // Ack in the background: waiting for it would delay picking up the next item (items queued for up to 31 s on 16 Dec).
    void call(client, "endpoint_inbox_ack", { message_id: id }).catch(e => console.error("ack failed", id, (e as Error).message));
    // Handle in the background so a slow delivery never blocks the next item (deadlines run from sent time).
    void (async () => {
      try {
        // Re-offered items (no ack in 30 s) carry the same message_id: reuse the first reply.
        const seen = store.getMessage(id);
        let reply = seen ? JSON.parse(seen.result) : undefined;
        let handledMs = 0;
        if (!reply) {
          const t0 = Date.now();
          try { reply = await handle(item); } catch (e) { reply = { error: { code: "internal_error" } }; log({ id, error: (e as Error).message }); }
          handledMs = Date.now() - t0;
          store.putMessage(id, reply);
        }
        const out = await replyWithRetry(client, { message_id: id, ...reply });
        logReply(replyRecord(item, receivedAt, handledMs, Date.now(), reply, out));
        console.log(item.kind ?? item.type, item.tool ?? "", id, "->", out?.status);
      } catch (e) { console.error("reply failed", id, (e as Error).message); }
    })();
  }
  await client.close();
}
