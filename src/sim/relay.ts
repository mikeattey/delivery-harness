// A stand-in for the Sim Hours relay: the harness polls it; the scenario pushes work into it and
// waits for the harness's reply, like Sim Hours would. Item shape matches the real items we logged.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { serveMcp, text } from "./http.js";

export type Reply = { output?: any; error?: { code: string }; ms: number; missedDeadline?: boolean };

export class SimRelay {
  private queue: any[] = [];
  private pending = new Map<string, (r: { output?: any; error?: any }) => void>();
  private replied = new Set<string>();
  private n = 0;
  items: any[] = [];

  /** Send one item to the harness and wait for its reply (or the deadline). */
  dispatch(kind: "health" | "call" | "webhook", tool: string, args: object, deadlineSec = 60): Promise<Reply> {
    const id = `msg_sim_${++this.n}`;
    const now = Date.now();
    const item = { message_id: id, run_id: null, kind, sent_at: new Date(now).toISOString(), deadline: new Date(now + deadlineSec * 1000).toISOString(), deadline_ms: now + deadlineSec * 1000, delivery: 1, tool, args };
    this.items.push(item); this.queue.push(item);
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ ms: Date.now() - now, missedDeadline: true, error: { code: "deadline" } }); }, deadlineSec * 1000);
      this.pending.set(id, r => { clearTimeout(timer); resolve({ ...r, ms: Date.now() - now }); });
    });
  }

  private build(): McpServer {
    const s = new McpServer({ name: "sim-relay", version: "0" });
    s.tool("endpoint_inbox_next", { wait_s: z.number().optional() }, async a => {
      const until = Date.now() + Math.min(a.wait_s ?? 20, 1.5) * 1000; // short polls keep the simulation quick
      while (Date.now() < until && !this.queue.length) await new Promise(r => setTimeout(r, 20));
      return text({ item: this.queue.shift() ?? null });
    });
    s.tool("endpoint_inbox_ack", { message_id: z.string() }, async () => text({ acked: true }));
    s.tool("endpoint_reply", { message_id: z.string(), output: z.any().optional(), error: z.any().optional() }, async a => {
      if (this.replied.has(a.message_id)) return text({ status: "duplicate" });
      const done = this.pending.get(a.message_id);
      if (!done) return text({ status: "expired" });
      this.replied.add(a.message_id); this.pending.delete(a.message_id);
      done({ output: a.output, error: a.error }); return text({ status: "accepted" });
    });
    return s;
  }
  start() { return serveMcp(() => this.build()); }
}
