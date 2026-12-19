// Client for the Sim Hours world MCP door (world.mcp_url), authenticated with a Bearer token.
// Tool names are resolved from tools/list because a classmate saw world_brief/world_ask where the
// contract guide says view/ask_person. The raw tool list is logged for checking.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { appendFileSync, mkdirSync } from "node:fs";
import { logDir } from "./paths.js";

type Obj = Record<string, any>;

/** Only https world URLs (Check contract sends a synthetic "check-mcp_url"). Local http is for tests only. */
export function isWorldUrl(u: unknown): u is string {
  if (typeof u !== "string") return false;
  if (u.startsWith("https://")) return true;
  return process.env.ALLOW_LOCAL_WORLD === "1" && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Back-off between tries when the world is busy (about 13 s in all, well inside a delivery's deadline). */
export const BUSY_DELAYS = (process.env.WORLD_BUSY_DELAYS_MS ?? "1000,2000,4000,6000").split(",").map(Number).filter(n => n >= 0);
/** Read-only tools: safe to repeat even if the first answer was lost on the way back. */
export const isRead = (name: string) => /^(tools\/list|view|world_brief)$|(^|_)(get|find|list|search|lookup|read|customer_returns|policy|page)/.test(name);
/** An error from the door or the network, not from the tool. `dropped` also allows errors where the request may have run. */
export function transient(e: unknown, dropped: boolean): boolean {
  const m = `${(e as Error)?.message ?? e} ${(e as any)?.cause?.code ?? ""}`;
  if (/server is busy|service_unavailable|\b50[234]\b|Bad Gateway|Gateway Time-?out|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|UND_ERR_CONNECT/i.test(m)) return true;
  // A 500 page from the front proxy (Larkspur run 2, 19:46-19:55 EAT) is retried where a repeat is safe: connect and reads.
  return dropped && /MCP error 0\b|ECONNRESET|socket hang up|fetch failed|terminated|other side closed|500 Internal Server Error/i.test(m);
}

const ALIASES: Record<string, string[]> = {
  view: ["view", "world_brief"],
  ask_person: ["ask_person", "world_ask"],
  mark_build_complete: ["mark_build_complete"],
  report_change_live: ["report_change_live"],
};

let lastToolSig = "";

export class World {
  private names = new Map<string, string>();
  /** When set (a delivery's deadline), no call waits past it and no retry starts after it. */
  deadlineMs?: number;
  private timeout(def: number) {
    if (!this.deadlineMs) return def;
    return Math.max(1000, Math.min(def, this.deadlineMs - Date.now() - 2000));
  }
  private constructor(private client: Client) {}

  static async connect(mcpUrl: string, token: string): Promise<World> {
    // Sim Hours under load answers "server is busy; retry shortly" (503) at the door: back off and try a fresh client.
    let client!: Client, tools!: any[];
    for (let i = 0; ; i++) {
      client = new Client({ name: "delivery-harness", version: "0.1.0" });
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }));
        ({ tools } = await client.listTools());
        break;
      } catch (e) {
        await client.close().catch(() => {});
        if (i >= BUSY_DELAYS.length || !transient(e, true)) throw e;
        await sleep(BUSY_DELAYS[i]);
      }
    }
    const w = new World(client);
    w.toolList = tools; // tools/list once per connection, not again for every delivery step
    const dir = logDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(`${dir}/world-tools.jsonl`, JSON.stringify({ at: new Date().toISOString(), tools: tools.map(t => t.name) }) + "\n");
    // Full definitions (input schemas) once per distinct tool set: Larkspur run 1 kept names only, so a wrong argument could not be diagnosed.
    const sig = tools.map(t => t.name).sort().join(",");
    if (sig !== lastToolSig) {
      lastToolSig = sig;
      appendFileSync(`${dir}/world-tool-schemas.jsonl`, JSON.stringify({ at: new Date().toISOString(), tools: tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) }) + "\n");
    }
    for (const [logical, candidates] of Object.entries(ALIASES)) {
      const hit = candidates.find(c => tools.some(t => t.name === c));
      if (hit) w.names.set(logical, hit);
    }
    return w;
  }

  private async call(logical: string, args: Obj): Promise<any> {
    const name = this.names.get(logical);
    if (!name) throw new Error(`world has no tool for ${logical}`);
    // ask_person can take a while: the world answers each person one question at a time (run 3: 22 of 30
    // questions sent 12 at once died at the SDK's 60 s default).
    const r: any = await this.retrying(name, () => this.client.callTool({ name, arguments: args }, undefined, { timeout: this.timeout(Number(process.env.WORLD_CALL_TIMEOUT_MS ?? 120_000)) }));
    const text = r.content?.find((c: any) => c.type === "text")?.text;
    const out = r.structuredContent ?? (() => { try { return JSON.parse(text); } catch { return text; } })();
    if (r.isError) throw new Error(`${name} failed: ${typeof out === "string" ? out : JSON.stringify(out)}`);
    return out;
  }

  /** Tools this token may call, with JSON schemas (the app token sees the live services). */
  async tools() { return this.toolList ?? (this.toolList = (await this.retrying("tools/list", () => this.client.listTools())).tools); }
  private toolList?: any[];

  /** Retries a call the server never took (busy, 502-504, no connection). A dropped answer is retried only for reads:
   *  a write may have happened, and writes already carry idempotency keys but replies and notes do not. */
  private async retrying<T>(name: string, fn: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try { return await fn(); }
      catch (e) {
        if (i >= BUSY_DELAYS.length || !transient(e, isRead(name))) throw e;
        if (this.deadlineMs && Date.now() + BUSY_DELAYS[i] + 3000 > this.deadlineMs) throw e; // no time left to try again
        await sleep(BUSY_DELAYS[i]);
      }
    }
  }
  /** Call any tool by its exact name. Throws on isError. */
  async callRaw(name: string, args: Obj): Promise<any> {
    const r: any = await this.retrying(name, () => this.client.callTool({ name, arguments: args }, undefined, { timeout: this.timeout(60_000) }));
    const text = r.content?.find((c: any) => c.type === "text")?.text;
    const out = r.structuredContent ?? (() => { try { return JSON.parse(text); } catch { return text; } })();
    if (r.isError) throw new Error(`${name} failed: ${typeof out === "string" ? out : JSON.stringify(out)}`);
    return out;
  }

  view() { return this.call("view", {}); }
  askPerson(personaId: string, question: string) {
    return this.call("ask_person", { persona_id: personaId, question: question.slice(0, 500) });
  }
  markBuildComplete(orderId: string, release: Obj) {
    return this.call("mark_build_complete", { order_id: orderId, release });
  }
  reportChangeLive(orderId: string, version: string, extra: Obj = {}) {
    return this.call("report_change_live", { order_id: orderId, version, ...extra });
  }
  close() { return this.client.close(); }
}
