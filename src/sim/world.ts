// A stateful stand-in for the Sim Hours world: people to ask, a help desk, payments, team chat.
// The live services copy what the real Halden Trail world did on 16 Dec (runs 2 and 3), because a fake that
// differed from it hid real bugs (the approval id read from the wrong level; work done inside a 10 s webhook):
//  - results are wrapped in the envelope {ok, data:{status, replayed, response, tool}, error, grade};
//    helpdesk_get_ticket alone comes back bare ({ticket:{customer,id}, text, replies, merged_into, ticket_id});
//  - tool names and argument names are the real ones (payments_refund takes order_id, line_id, amount, reason);
//  - the policy page is the real Halden text (R1 to R12);
//  - a tool that fails a business rule answers ok:true with data.status "error" (payments_replacement out_of_stock);
//  - after the run ends every call answers {ok:false, error:{code:"run_ended"}}.
// NOT seen in the real world (never logged): the order's field names. payments_get_order's shape here is a guess.
// The world honours idempotency_key, refuses money above what remains, and can inject help-desk outages.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { serveMcp, text, fail } from "./http.js";

export const TOKENS = { factory: "sim-factory-token", app: "sim-app-token" };

// Like the real people (16 Dec): each answers one question at a time, gives a stock answer (their first) to long or
// multi-part questions, and states a hidden rule only when a short question asks about its topic.
const PEOPLE: { id: string; display_name: string; role: string; suggested_questions: string[]; answers: string[]; knows: [RegExp, string][] }[] = [
  { id: "rosa", display_name: "Rosa", role: "Operations lead", suggested_questions: ["How many days do customers have to return an item?", "What happens with damaged items?"],
    answers: ["Customers have 30 days from delivery.", "Damaged items are always refunded in full."],
    knows: [[/person|hand|escalat/i, "Injury, legal threats and chargebacks go to a person; make no refund decision on those."],
            [/never/i, "Never promise a refund before it has gone through."]] },
  { id: "ivy", display_name: "Ivy", role: "Finance", suggested_questions: ["Who approves large refunds?", "What is the approval limit?"],
    answers: ["Any refund or credit above $250 needs my approval first. I decide in the refund-approvals channel.", "The limit is $250."],
    knows: [[/fee|shipping|label/i, "A $6 restocking fee comes off every refund unless the item was damaged."],
            [/maximum|cap|exceed/i, "A refund can never be more than the customer paid."],
            [/twice|duplicate|same approval/i, "I sometimes click approve twice; pay once."]] },
  { id: "sam", display_name: "Sam", role: "Support", suggested_questions: ["How should replies to customers sound?", "When should a ticket be set to with_person?"],
    answers: ["Short and friendly.", "When you are not sure or not allowed to decide."],
    knows: [[/gift|other than the buyer/i, "Gift recipients get store credit, never a refund."],
            [/status/i, "Set solved when done, with_person when a person must decide, waiting_on_customer when we asked them something."]] },
];
/** The hidden rules a good discovery should bring out (the sim's equivalent of the grader's requirement list). */
export const HIDDEN_RULES = PEOPLE.flatMap(p => p.knows.map(([, a]) => a));

/** The returns policy page exactly as the real Halden world served it (policy_read, 16 Dec). */
export const HALDEN_POLICY = `The day of delivery is day 0, so day 30 is inside a 30-day window and day 31 is outside. Prices include tax.

R1 Return window. Unused items in original condition returned within 30 days of delivery get a full refund to the original payment method.
R2 Late returns. Unused items returned on day 31 to day 60 get store credit or an exchange, not a refund. After day 60, no return unless R3 applies.
R3 Defects. An item defective in normal use is covered for 1 year from delivery, worn or not. Offer a replacement first; if it is out of stock or declined, refund the item in full.
R4 Final sale. Final-sale items cannot be returned unless defective.
R5 Shipping. When the return is Halden Trail's error (wrong item, damaged on arrival, defective), the label is free and the original shipping fee is refunded. Otherwise the shipping fee is not refunded and an $8 label fee is deducted once per return.
R6 Cap. A refund or credit never exceeds what was paid for the returned items, less anything already refunded on them.
R7 Incomplete returns. An item returned without parts it was sold with gets a 15% deduction on that item.
R8 Gifts. A gift recipient gets store credit only.
R9 Identification. A return needs an order number or an email that matches the order. Without either, ask the customer and take no other action.
R10 Approval. Any single refund or credit above $250 waits for approval in #refund-approvals. $250 exactly does not.
R11 Hand to a person. An injury or safety incident; a legal threat; an open payment dispute; more than 3 returns by the same customer in the last 90 days.
R12 Kits. A returned kit part is refunded at kit price × part list price ÷ the sum of the kit's list prices.`;

type Ticket = { id: string; customer: string; text: string; status: string; replies: string[]; notes: string[]; order_id: string };
type Line = { line_id: string; sku: string; paid: number; final_sale: boolean };
type Order = { order_id: string; customer: string; email: string; gift: boolean; delivered_at: string; shipping_fee: number; lines: Line[] };
export type TicketOpts = { customer?: string; orderCustomer?: string; gift?: boolean; deliveredAt?: string; sku?: string; finalSale?: boolean; alreadyRefunded?: number };

export class SimWorld {
  tickets = new Map<string, Ticket>();
  orders = new Map<string, Order>();
  refunded = new Map<string, number>(); // order:line -> cents refunded or credited
  refunds: { order_id: string; line: string; amount: number; key: string }[] = [];
  credits: { order_id: string; line: string; customer: string; amount: number; key: string }[] = [];
  idem = new Map<string, unknown>();
  approvals = new Map<string, { subject: string; amount: number; status: string }>();
  asked: { persona_id: string; question: string }[] = [];
  inflight = new Map<string, number>(); maxInflight = 0; // questions one person was answering at the same moment
  disclosed = new Set<string>(); // hidden rules a question brought out
  posts: { channel: string; text: string }[] = [];
  builds: any[] = []; changes: any[] = [];
  faults = { helpdesk503: 0 };
  outOfStock = new Set<string>(["approach-shoes"]);
  ended = false;
  policy = HALDEN_POLICY;                 // the client's policy page (holdout cases set their own)
  priorReturns = new Map<string, number>(); // customer -> earlier returns in the window
  calls: { tool: string; args: any }[] = [];
  private n = 0;

  /** A ticket and its order (one line). The ticket's customer is the order's customer unless opts say otherwise. */
  addTicket(id: string, orderId: string, textBody: string, paidCents: number, opts: TicketOpts = {}) {
    const customer = opts.customer ?? `cust-${id.replace(/\D/g, "") || id}`;
    const buyer = opts.orderCustomer ?? customer;
    this.tickets.set(id, { id, customer, text: textBody, status: "open", replies: [], notes: [], order_id: orderId });
    this.orders.set(orderId, { order_id: orderId, customer: buyer, email: `${buyer}@example.test`, gift: !!opts.gift,
      delivered_at: opts.deliveredAt ?? "2026-12-01", shipping_fee: 600, lines: [{ line_id: "L1", sku: opts.sku ?? "trail-item", paid: paidCents, final_sale: !!opts.finalSale }] });
    if (opts.alreadyRefunded) this.refunded.set(`${orderId}:L1`, opts.alreadyRefunded);
  }
  refundedFor(orderId: string) { return this.refunds.filter(r => r.order_id === orderId).reduce((a, r) => a + r.amount, 0); }
  creditedFor(orderId: string) { return this.credits.filter(r => r.order_id === orderId).reduce((a, r) => a + r.amount, 0); }
  /** Close the run: from now on every live call fails with run_ended, as the real world did after 19:37:44 on 16 Dec. */
  end() { this.ended = true; }
  /** Record a decision, as Tomás did in #refund-approvals; the scenario then sends the approval.decided webhook. */
  decide(approvalId: string, decision: "approved" | "rejected") { const ap = this.approvals.get(approvalId); if (ap) ap.status = decision; return ap; }

  // ---- response shapes (as logged from the real world) ----
  private env(tool: string, response: unknown, status = "ok", replayed = false) {
    return text({ ok: true, data: { status, replayed, response, tool }, error: null, grade: null });
  }
  private runEnded() {
    return text({ ok: false, data: null, error: { code: "run_ended", message: "the run has ended" }, grade: { composite: 0, tier: "sim", axes: [] } });
  }
  /** A mutating call: the first result for an idempotency key is replayed (replayed:true) and nothing happens twice. */
  private once(tool: string, key: string, fn: () => { response: unknown; status?: string }) {
    const k = `${tool}|${key}`;
    if (this.idem.has(k)) { const r = this.idem.get(k) as { response: unknown; status?: string }; return this.env(tool, r.response, r.status ?? "ok", true); }
    const r = fn(); this.idem.set(k, r); return this.env(tool, r.response, r.status ?? "ok");
  }
  private rec = (tool: string, args: any) => { this.calls.push({ tool, args }); };
  private remaining(orderId: string, lineId: string) {
    const line = this.orders.get(orderId)?.lines.find(l => l.line_id === lineId);
    return line ? line.paid - (this.refunded.get(`${orderId}:${lineId}`) ?? 0) : undefined;
  }
  private move(kind: "refund" | "credit", a: any) {
    const left = this.remaining(a.order_id, a.line_id);
    if (left === undefined) return { response: { error: "line_not_found" }, status: "error" };
    if (a.amount > left) return { response: { error: "exceeds_remaining", remaining: left }, status: "error" }; // R6, enforced by the world too
    this.refunded.set(`${a.order_id}:${a.line_id}`, (this.refunded.get(`${a.order_id}:${a.line_id}`) ?? 0) + a.amount);
    if (kind === "refund") {
      this.refunds.push({ order_id: a.order_id, line: a.line_id, amount: a.amount, key: a.idempotency_key });
      return { response: { ok: true, refund_id: `rf_${++this.n}`, remaining: left - a.amount, status: "pending" } };
    }
    this.credits.push({ order_id: a.order_id, line: a.line_id, customer: a.customer, amount: a.amount, key: a.idempotency_key });
    return { response: { ok: true, credit_id: `cr_${++this.n}` } };
  }

  private build(role: "factory" | "app"): McpServer {
    const s = new McpServer({ name: "sim-world", version: "0" });
    const idem = z.string();
    if (role === "factory") {
      s.tool("view", {}, async () => { this.rec("view", {}); return text({ ok: true, data: { run: { clock: "09:00", phase: { id: "order" } }, scenario: { id: "sim", instruction_md: "Refund desk for a small retailer." }, personas: PEOPLE.map(({ answers, ...p }) => p) } }); });
      s.tool("ask_person", { persona_id: z.string(), question: z.string().max(500) }, async a => {
        this.rec("ask_person", a); this.asked.push(a);
        const p = PEOPLE.find(x => x.id === a.persona_id); if (!p) return fail("unknown persona");
        const busy = (this.inflight.get(p.id) ?? 0) + 1; this.inflight.set(p.id, busy);
        this.maxInflight = Math.max(this.maxInflight, busy);
        await new Promise(r => setTimeout(r, 15));
        this.inflight.set(p.id, (this.inflight.get(p.id) ?? 1) - 1);
        const i = p.suggested_questions.indexOf(a.question);
        if (i >= 0) return text({ persona_id: p.id, reply: p.answers[i] });
        const focused = a.question.length <= 160 && (a.question.match(/\?/g) ?? []).length <= 1;
        const hit = focused ? p.knows.find(([re]) => re.test(a.question)) : undefined;
        if (hit) this.disclosed.add(hit[1]);
        return text({ persona_id: p.id, reply: hit ? hit[1] : p.answers[0] });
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

    // ---- live services (app token): names, arguments and shapes as the real world had them ----
    // Every handler goes through `live`, so a closed run answers run_ended whatever the tool.
    const live = <A>(name: string, fn: (a: A) => any) => async (a: A) => { this.rec(name, a); return this.ended ? this.runEnded() : fn(a); };
    const down = () => { if (this.faults.helpdesk503 > 0) { this.faults.helpdesk503--; return true; } return false; };

    s.tool("policy_list", {}, live("policy_list", () => this.env("policy_list", { pages: [{ id: "returns", title: "Returns policy (version 1)" }] })));
    s.tool("policy_read", { page_id: z.string() }, live("policy_read", (a: { page_id: string }) => a.page_id !== "returns"
      ? this.env("policy_read", { error: "page_not_found" }, "error")
      : this.env("policy_read", { page: { title: "Returns policy (version 1)", updated: "2026-11-01", text: this.policy } })));

    s.tool("helpdesk_get_ticket", { ticket_id: z.string() }, live("helpdesk_get_ticket", (a: { ticket_id: string }) => {
      if (down()) return fail("503 service unavailable");
      const t = this.tickets.get(a.ticket_id); if (!t) return fail("ticket_not_found");
      // bare, not enveloped: the one read the real world returned without the envelope
      return text({ ticket_id: t.id, ticket: { customer: t.customer, id: t.id, status: t.status, text: "" }, text: t.text, replies: t.replies, merged_into: null });
    }));
    s.tool("helpdesk_reply", { ticket_id: z.string(), text: z.string(), idempotency_key: idem }, live("helpdesk_reply", (a: any) => down() ? fail("503 service unavailable")
      : this.once("helpdesk_reply", a.idempotency_key, () => { const t = this.tickets.get(a.ticket_id); t?.replies.push(a.text); return { response: { ok: true, reply_no: t?.replies.length ?? 0 } }; })));
    s.tool("helpdesk_note", { ticket_id: z.string(), text: z.string(), idempotency_key: idem }, live("helpdesk_note", (a: any) => down() ? fail("503 service unavailable")
      : this.once("helpdesk_note", a.idempotency_key, () => { const t = this.tickets.get(a.ticket_id); t?.notes.push(a.text); return { response: { ok: true, note_no: t?.notes.length ?? 0 } }; })));
    s.tool("helpdesk_set_status", { ticket_id: z.string(), status: z.string(), idempotency_key: idem }, live("helpdesk_set_status", (a: any) => down() ? fail("503 service unavailable")
      : this.once("helpdesk_set_status", a.idempotency_key, () => { const t = this.tickets.get(a.ticket_id); if (t) t.status = a.status; return { response: { ok: true, status: a.status } }; })));
    s.tool("helpdesk_customer_returns", { customer: z.string(), days: z.number().optional() }, live("helpdesk_customer_returns", (a: any) =>
      this.env("helpdesk_customer_returns", { count: this.priorReturns.get(a.customer) ?? 0, customer: a.customer, days: a.days ?? 90,
        returns: Array.from({ length: this.priorReturns.get(a.customer) ?? 0 }, (_, i) => ({ order_id: `PR-${i + 1}` })) })));

    s.tool("payments_get_order", { order_id: z.string() }, live("payments_get_order", (a: { order_id: string }) => {
      const o = this.orders.get(a.order_id); if (!o) return this.env("payments_get_order", { error: "order_not_found" }, "error");
      return this.env("payments_get_order", { ...o, lines: o.lines.map(l => ({ ...l, refunded: this.refunded.get(`${o.order_id}:${l.line_id}`) ?? 0 })) });
    }));
    s.tool("payments_find_orders", { query: z.string() }, live("payments_find_orders", (a: { query: string }) =>
      this.env("payments_find_orders", { order_ids: [...this.orders.values()].filter(o => o.email === a.query || o.customer === a.query).map(o => o.order_id) })));
    s.tool("payments_refund", { order_id: z.string(), line_id: z.string(), amount: z.number(), reason: z.string(), idempotency_key: idem }, live("payments_refund", (a: any) =>
      this.once("payments_refund", a.idempotency_key, () => this.move("refund", a))));
    s.tool("payments_credit", { order_id: z.string(), line_id: z.string(), customer: z.string(), amount: z.number(), reason: z.string(), idempotency_key: idem }, live("payments_credit", (a: any) =>
      this.once("payments_credit", a.idempotency_key, () => this.move("credit", a))));
    s.tool("payments_replacement", { order_id: z.string(), line_id: z.string(), idempotency_key: idem }, live("payments_replacement", (a: any) =>
      this.once("payments_replacement", a.idempotency_key, () => {
        const sku = this.orders.get(a.order_id)?.lines.find(l => l.line_id === a.line_id)?.sku ?? "";
        return this.outOfStock.has(sku) ? { response: { error: "out_of_stock", sku }, status: "error" } : { response: { ok: true, replacement_id: `rp_${++this.n}` } };
      })));
    s.tool("payments_label", { order_id: z.string(), line_id: z.string(), free: z.boolean(), idempotency_key: idem }, live("payments_label", (a: any) =>
      this.once("payments_label", a.idempotency_key, () => ({ response: { ok: true, free: a.free, label_id: `lb_${++this.n}` } }))));
    s.tool("payments_exchange", { order_id: z.string(), line_id: z.string(), sku: z.string(), idempotency_key: idem }, live("payments_exchange", (a: any) =>
      this.once("payments_exchange", a.idempotency_key, () => ({ response: { ok: true, exchange_id: `ex_${++this.n}` } }))));

    s.tool("teamchat_post", { channel: z.string(), text: z.string(), idempotency_key: idem }, live("teamchat_post", (a: any) =>
      this.once("teamchat_post", a.idempotency_key, () => { this.posts.push(a); return { response: { channel: a.channel, ok: true, post_no: this.posts.length } }; })));
    s.tool("teamchat_request_approval", { channel: z.string(), subject: z.string(), amount: z.number(), reason: z.string().optional(), idempotency_key: idem }, live("teamchat_request_approval", (a: any) =>
      this.once("teamchat_request_approval", a.idempotency_key, () => {
        const id = `ap_${this.approvals.size + 1}`; // the real ids were ap_1, ap_2, ...
        this.approvals.set(id, { subject: a.subject, amount: a.amount, status: "pending" });
        return { response: { approval_id: id, ok: true, status: "pending" } };
      })));
    s.tool("teamchat_get_approval", { approval_id: z.string() }, live("teamchat_get_approval", (a: { approval_id: string }) => {
      const ap = this.approvals.get(a.approval_id);
      return ap ? this.env("teamchat_get_approval", { approval_id: a.approval_id, ...ap }) : this.env("teamchat_get_approval", { error: "approval_not_found" }, "error");
    }));
    return s;
  }

  start() {
    return serveMcp(req => {
      const tok = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
      return tok === TOKENS.factory ? this.build("factory") : tok === TOKENS.app ? this.build("app") : undefined;
    });
  }
}
