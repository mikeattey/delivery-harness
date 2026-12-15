// Relay loop: endpoint_inbox_next -> endpoint_inbox_ack -> handle -> endpoint_reply.
// Inbox item shape, verified from real items on 15 Dec (health and contract checks):
//   { message_id, run_id, kind: "health"|"call"|..., sent_at, deadline, deadline_ms,
//     delivery (attempt number), tool, args }
// "webhook" items have not been seen yet; their fields are unverified.
// Every raw item is still appended to logs/relay-items.jsonl.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { appendFileSync } from "node:fs";
import { tools, describe } from "./handlers.js";
import { store } from "./store.js";

const log = (o: unknown) => appendFileSync("logs/relay-items.jsonl", JSON.stringify(o) + "\n");

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content?.find((c: any) => c.type === "text")?.text;
  if (r.structuredContent) return r.structuredContent;
  try { return text ? JSON.parse(text) : r; } catch { return text ?? r; }
}

function handle(item: any): { output?: unknown; error?: { code: string } } {
  const kind = item.kind ?? item.type;
  if (kind === "health" || kind === "probe") return { output: describe() };
  if (kind === "call") {
    const fn = tools[item.tool];
    if (!fn) return { error: { code: "unknown_tool" } };
    return { output: fn(item.args ?? {}) };
  }
  if (kind === "webhook") return { output: { received: true } }; // TODO approval.decided, refund.settled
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
    log({ at: new Date().toISOString(), item });
    const id = item.message_id;
    await call(client, "endpoint_inbox_ack", { message_id: id });
    // Re-offered items (no ack in 30 s) carry the same message_id: reuse the first reply.
    const seen = store.getMessage(id);
    const reply = seen ? JSON.parse(seen.result) : handle(item);
    if (!seen) store.putMessage(id, reply);
    const out = await call(client, "endpoint_reply", { message_id: id, ...reply });
    console.log(item.kind ?? item.type, id, "->", out?.status);
  }
  await client.close();
}
