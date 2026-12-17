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

const ALIASES: Record<string, string[]> = {
  view: ["view", "world_brief"],
  ask_person: ["ask_person", "world_ask"],
  mark_build_complete: ["mark_build_complete"],
  report_change_live: ["report_change_live"],
};

export class World {
  private names = new Map<string, string>();
  private constructor(private client: Client) {}

  static async connect(mcpUrl: string, token: string): Promise<World> {
    const client = new Client({ name: "delivery-harness", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    const w = new World(client);
    const { tools } = await client.listTools();
    const dir = logDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(`${dir}/world-tools.jsonl`, JSON.stringify({ at: new Date().toISOString(), tools: tools.map(t => t.name) }) + "\n");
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
    const r: any = await this.client.callTool({ name, arguments: args }, undefined, { timeout: Number(process.env.WORLD_CALL_TIMEOUT_MS ?? 120_000) });
    const text = r.content?.find((c: any) => c.type === "text")?.text;
    const out = r.structuredContent ?? (() => { try { return JSON.parse(text); } catch { return text; } })();
    if (r.isError) throw new Error(`${name} failed: ${typeof out === "string" ? out : JSON.stringify(out)}`);
    return out;
  }

  /** Tools this token may call, with JSON schemas (the app token sees the live services). */
  async tools() { return (await this.client.listTools()).tools; }
  /** Call any tool by its exact name. Throws on isError. */
  async callRaw(name: string, args: Obj): Promise<any> {
    const r: any = await this.client.callTool({ name, arguments: args });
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
