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
  const dir = process.env.LOG_DIR ?? "logs";
  mkdirSync(dir, { recursive: true });
  appendFileSync(`${dir}/relay-replies.jsonl`, JSON.stringify(rec) + "\n");
};
const log = (o: unknown) => {
  const dir = process.env.LOG_DIR ?? "logs";
  mkdirSync(dir, { recursive: true });
  appendFileSync(`${dir}/relay-items.jsonl`, JSON.stringify(redact(o)) + "\n");
};

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content?.find((c: any) => c.type === "text")?.text;
  if (r.structuredContent) return r.structuredContent;
  try { return text ? JSON.parse(text) : r; } catch { return text ?? r; }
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
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  }));
  console.log("relay connected");
  while (!signal.aborted) {
    const next: any = await call(client, "endpoint_inbox_next", { wait_s: 20 });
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
        const out = await call(client, "endpoint_reply", { message_id: id, ...reply });
        logReply(replyRecord(item, receivedAt, handledMs, Date.now(), reply, out));
        console.log(item.kind ?? item.type, item.tool ?? "", id, "->", out?.status);
      } catch (e) { console.error("reply failed", id, (e as Error).message); }
    })();
  }
  await client.close();
}
