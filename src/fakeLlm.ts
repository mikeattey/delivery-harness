// Scripted OpenAI-compatible server for tests. Each request pops the next scripted reply.
import { createServer } from "node:http";

export type Scripted = { status?: number; retryAfter?: number; message?: any; delayMs?: number; body?: string };
export function toolCall(id: string, name: string, args: object) {
  return { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}
export const finalJson = (status: string, summary: string) => ({ role: "assistant", content: JSON.stringify({ status, summary }) });

export function startFakeLlm(script: Scripted[]) {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    const next = script.shift() ?? { status: 500 };
    if (next.delayMs) await new Promise(r => setTimeout(r, next.delayMs));
    if (next.status && next.status !== 200) {
      res.writeHead(next.status, next.retryAfter !== undefined ? { "retry-after": String(next.retryAfter) } : {}); return res.end(next.body ?? "{}");
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: next.message }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
  });
  return new Promise<{ url: string; requests: any[]; stop: () => void }>(resolve =>
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}/v1`, requests, stop: () => server.close() })));
}
