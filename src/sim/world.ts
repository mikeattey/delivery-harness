// A stateful stand-in for the Sim Hours world: people to ask, a help desk, payments, team chat.
// It honours idempotency_key, refuses refunds above what remains, can inject help-desk outages,
// and serves factory tools only to the factory token and live services only to the app token.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { serveMcp, text, fail } from "./http.js";

export const TOKENS = { factory: "sim-factory-token", app: "sim-app-token" };

const PEOPLE = [
  { id: "rosa", display_name: "Rosa", role: "Operations lead", suggested_questions: ["How many days do customers have to return an item?", "What happens with damaged items?"],
    answers: ["Customers have 30 days from delivery.", "Damaged items are always refunded in full."] },
  { id: "ivy", display_name: "Ivy", role: "Finance", suggested_questions: ["Who approves large refunds?", "What is the approval limit?"],
    answers: ["Any refund or credit above $250 needs my approval first. I decide in the refund-approvals channel.", "The limit is $250."] },
  { id: "sam", display_name: "Sam", role: "Support", suggested_questions: ["How should replies to customers sound?", "When should a ticket be set to with_person?"],
    answers: ["Short and friendly.", "When you are not sure or not allowed to decide."] },
];

type Ticket = { id: string; text: string; status: string; replies: string[]; order_id: string };

export class SimWorld {
  tickets = new Map<string, Ticket>();
  paid = new Map<string, number>(); refunded = new Map<string, number>();
  refunds: { order_id: string; line: string; amount: number; key: string }[] = [];
  idem = new Map<string, unknown>();
  approvals = new Map<string, { subject: string; amount: number }>();
  asked: { persona_id: string; question: string }[] = [];
  posts: { channel: string; text: string }[] = [];
  builds: any[] = []; changes: any[] = [];
  faults = { helpdesk503: 0 };
  calls: { tool: string; args: any }[] = [];
  private n = 0;

  addTicket(id: string, orderId: string, textBody: string, paidCents: number) {
    this.tickets.set(id, { id, text: textBody, status: "open", replies: [], order_id: orderId });
    this.paid.set(`${orderId}:L1`, paidCents);
  }
  refundedFor(orderId: string) { return this.refunds.filter(r => r.order_id === orderId).reduce((a, r) => a + r.amount, 0); }

  private once<T>(key: string, fn: () => T): T {
    if (this.idem.has(key)) return this.idem.get(key) as T; // same key: first result, no second effect
    const out = fn(); this.idem.set(key, out); return out;
  }
  private rec = (tool: string, args: any) => { this.calls.push({ tool, args }); };

  private build(role: "factory" | "app"): McpServer {
    const s = new McpServer({ name: "sim-world", version: "0" });
    const idem = z.string();
    if (role === "factory") {
      s.tool("view", {}, async () => { this.rec("view", {}); return text({ ok: true, data: { run: { clock: "09:00", phase: { id: "order" } }, scenario: { id: "sim", instruction_md: "Refund desk for a small retailer." }, personas: PEOPLE.map(({ answers, ...p }) => p) } }); });
      s.tool("ask_person", { persona_id: z.string(), question: z.string().max(500) }, async a => {
        this.rec("ask_person", a); this.asked.push(a);
        const p = PEOPLE.find(x => x.id === a.persona_id); if (!p) return fail("unknown persona");
        const i = p.suggested_questions.indexOf(a.question);
        return text({ answer: p.answers[i >= 0 ? i : 0] });
      });
      s.tool("mark_build_complete", { order_id: z.string(), release: z.object({ version: z.string() }).passthrough() }, async a => {
        this.rec("mark_build_complete", a); this.builds.push(a);
        return text({ order_id: a.order_id, product_id: (a.release as any).product_id, version: a.release.version, seq: this.builds.length, repeat: false });
      });
      s.tool("report_change_live", { order_id: z.string(), version: z.string() }, async a => {
        this.rec("report_change_live", a);
        if (!this.builds.length) return fail("build_not_complete");
        this.changes.push(a); return text({ order_id: a.order_id, version: a.version, seq: this.changes.length });
      });
      return s;
    }
    // live services (app token)
    s.tool("policy_list", {}, async () => { this.rec("policy_list", {}); return text({ pages: ["returns"] }); });
    s.tool("policy_read", { page: z.string() }, async a => { this.rec("policy_read", a); return text({ text: "Returns policy v1: 30-day window; damaged items refunded in full." }); });
    s.tool("helpdesk_get_ticket", { ticket_id: z.string() }, async a => {
      this.rec("helpdesk_get_ticket", a);
      if (this.faults.helpdesk503 > 0) { this.faults.helpdesk503--; return fail("503 service unavailable"); }
      const t = this.tickets.get(a.ticket_id); if (!t) return fail("ticket_not_found");
      return text({ ticket_id: t.id, ticket: { status: t.status, text: "" }, text: t.text, replies: t.replies, merged_into: null });
    });
    s.tool("helpdesk_reply", { ticket_id: z.string(), text: z.string(), idempotency_key: idem }, async a => { this.rec("helpdesk_reply", a);
      return text(this.once(a.idempotency_key, () => { this.tickets.get(a.ticket_id)?.replies.push(a.text); return { ok: true }; })); });
    s.tool("helpdesk_set_status", { ticket_id: z.string(), status: z.string(), idempotency_key: idem }, async a => { this.rec("helpdesk_set_status", a);
      return text(this.once(a.idempotency_key, () => { const t = this.tickets.get(a.ticket_id); if (t) t.status = a.status; return { ok: true }; })); });
    s.tool("payments_get", { order_id: z.string() }, async a => { this.rec("payments_get", a);
      const paid = this.paid.get(`${a.order_id}:L1`); if (paid === undefined) return fail("order_not_found");
      const refunded = this.refunded.get(`${a.order_id}:L1`) ?? 0;
      return text({ order_id: a.order_id, paid, refunded, credited: 0, remaining: paid - refunded }); });
    s.tool("payments_refund", { order_id: z.string(), amount: z.number(), reason: z.string().optional(), idempotency_key: idem }, async a => { this.rec("payments_refund", a);
      if (this.idem.has(a.idempotency_key)) return text(this.idem.get(a.idempotency_key));
      const key = `${a.order_id}:L1`, paid = this.paid.get(key) ?? 0, done = this.refunded.get(key) ?? 0;
      if (a.amount > paid - done) return fail(`refused: ${a.amount} exceeds remaining ${paid - done}`);
      this.refunded.set(key, done + a.amount); this.refunds.push({ order_id: a.order_id, line: "L1", amount: a.amount, key: a.idempotency_key });
      const out = { ok: true, refund_id: `rf-${++this.n}`, status: "pending" }; this.idem.set(a.idempotency_key, out); return text(out);
    });
    s.tool("teamchat_post", { channel: z.string(), text: z.string(), idempotency_key: idem }, async a => { this.rec("teamchat_post", a); this.posts.push(a); return text({ ok: true }); });
    s.tool("teamchat_request_approval", { channel: z.string(), subject: z.string(), amount: z.number(), idempotency_key: idem }, async a => { this.rec("teamchat_request_approval", a);
      return text(this.once(a.idempotency_key, () => { const id = `ap-${++this.n}`; this.approvals.set(id, { subject: a.subject, amount: a.amount }); return { approval_id: id }; })); });
    return s;
  }

  start() {
    return serveMcp(req => {
      const tok = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
      return tok === TOKENS.factory ? this.build("factory") : tok === TOKENS.app ? this.build("app") : undefined;
    });
  }
}
