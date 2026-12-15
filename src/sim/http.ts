// Tiny helpers for stateless MCP-over-HTTP fake servers used by the simulator.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export const text = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }] });
export const fail = (msg: string) => ({ isError: true, content: [{ type: "text" as const, text: msg }] });

export function serveMcp(build: (req: IncomingMessage) => McpServer | undefined): Promise<{ url: string; server: Server; stop: () => void }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const mcp = build(req);
    if (!mcp) { res.writeHead(401).end(); return; }
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => t.close());
    await mcp.connect(t); await t.handleRequest(req, res, body);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () =>
    resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, server, stop: () => { server.closeAllConnections?.(); server.close(); } })));
}
