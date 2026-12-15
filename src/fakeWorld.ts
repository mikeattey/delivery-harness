// A local stand-in for the Sim Hours world door, for offline tests. Shapes follow the contract guide.
import { createServer, type Server } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

export function startFakeWorld(): Promise<{ url: string; calls: { tool: string; args: any }[]; stop: () => void; server: Server }> {
  const calls: { tool: string; args: any }[] = [];
  const text = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }] });
  const build = () => {
    const s = new McpServer({ name: "fake-world", version: "0" });
    s.tool("view", {}, async () => { calls.push({ tool: "view", args: {} });
      return text({ brief: "refund desk", people: [{ id: "rosa", display_name: "Rosa", role: "ops", suggested_questions: ["What is the refund window?", "Who approves large refunds?", "extra"] }], phase: "order" }); });
    s.tool("ask_person", { persona_id: z.string(), question: z.string().max(500) }, async (args) => { calls.push({ tool: "ask_person", args });
      return text({ answer: "30 days" }); });
    s.tool("mark_build_complete", { order_id: z.string(), release: z.object({ version: z.string() }).passthrough() }, async (args) => { calls.push({ tool: "mark_build_complete", args });
      return text({ order_id: args.order_id, version: args.release.version, seq: 1, repeat: false }); });
    s.tool("report_change_live", { order_id: z.string(), version: z.string() }, async (args) => { calls.push({ tool: "report_change_live", args });
      return text({ order_id: args.order_id, version: args.version, seq: 2 }); });
    return s;
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => t.close());
    await build().connect(t); await t.handleRequest(req, res, body);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as any).port;
    resolve({ url: `http://127.0.0.1:${port}/api/mcp`, calls, server, stop: () => server.close() });
  }));
}
