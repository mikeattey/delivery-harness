// Run holdout cases against the real delivery path (the harness's own deliver(), guards and prompt) and a fresh
// simulated shop per case, then judge each case from world state. Caller sets the environment first (see cli.ts):
// an in-memory database, LOG_DIR/DATA_DIR in a throwaway folder, ALLOW_LOCAL_WORLD=1.
import { mkdirSync, appendFileSync } from "node:fs";
import { judge, type HoldoutCase, type Observed, type Verdict } from "./case.js";

export type CaseResult = { id: string; author: string; reviewed: boolean; verdict: Verdict; observed: Observed; summary: string; ms: number };

export async function runCases(cases: HoldoutCase[], opts: { stamp: string; concurrency?: number; say?: (l: string) => void }): Promise<CaseResult[]> {
  const { SimWorld, TOKENS, HALDEN_POLICY } = await import("../sim/world.js");
  const { store } = await import("../store.js");
  const { deliver } = await import("../handlers.js");
  const { dataDir } = await import("../paths.js");
  const say = opts.say ?? (() => {});

  const one = async (c: HoldoutCase): Promise<CaseResult> => {
    const t0 = Date.now();
    const world = new SimWorld();
    world.policy = c.policy === "halden" ? HALDEN_POLICY : c.policy.text;
    world.outOfStock.clear(); if (c.order.sku && /out.of.stock/i.test(c.order.sku)) world.outOfStock.add(c.order.sku);
    if (c.prior_returns) world.priorReturns.set(c.ticket.customer, c.prior_returns);
    world.addTicket("T1", "O1", c.ticket.text, c.order.paid_cents, {
      customer: c.ticket.customer, orderCustomer: c.order.customer, gift: !!c.order.gift, deliveredAt: c.order.delivered_at,
      sku: c.order.sku, finalSale: !!c.order.final_sale, alreadyRefunded: c.order.already_refunded_cents,
    });
    const srv = await world.start();
    const pid = `ho-${c.id}-${opts.stamp}`.replace(/[^\w-]/g, "_");
    const wl = { mcp_url: srv.url, factory_token: TOKENS.factory, app_token: TOKENS.app };
    try {
      store.putOrder(pid, "holdout", "new_product", { order_id: pid, product_id: pid, world: wl }, {});
      store.setOrderState(pid, "live");
      if (c.people?.length) {
        mkdirSync(`${dataDir()}/conversations`, { recursive: true });
        for (const p of c.people) appendFileSync(`${dataDir()}/conversations/${pid}.jsonl`, JSON.stringify({ tool: "ask_person", persona_id: p.persona_id, question: p.question, answer: { persona_id: p.persona_id, reply: p.reply } }) + "\n");
      }
      if (c.change) {
        store.putOrder(`${pid}-chg`, "holdout", "change", { order_id: `${pid}-chg`, product_id: pid, virtual_now: c.virtual_now, request_text: c.change, world: wl }, {});
        store.setOrderState(`${pid}-chg`, "live");
      }
      const out = await deliver({ product_id: pid, request_id: `${pid}-r1`, kind: "ticket.created", virtual_now: c.virtual_now, payload: { ticket_id: "T1", order_id: "O1" } });
      const replacements = [...world.idem.entries()].filter(([k, v]) => k.startsWith("payments_replacement|") && (v as any)?.status !== "error").length;
      const observed: Observed = {
        refunded: world.refundedFor("O1"), credited: world.creditedFor("O1"), approvals: [...world.approvals.values()].map(a => a.amount),
        replacements, status: world.tickets.get("T1")?.status ?? "", deliveryStatus: String(out?.status ?? ""),
      };
      const verdict = judge(c.expect, observed);
      say(`  ${c.id.padEnd(10)} ${verdict.pass ? "PASS" : "FAIL"}${verdict.failed.length ? "  " + verdict.failed.join("; ") : ""}${verdict.critical ? "  (CRITICAL)" : ""}`);
      return { id: c.id, author: c.author, reviewed: !!c.reviewed, verdict, observed, summary: String(out?.summary ?? ""), ms: Date.now() - t0 };
    } finally { srv.stop(); }
  };

  const results: CaseResult[] = [];
  const queue = [...cases];
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 3) }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      try { results.push(await one(c)); }
      catch (e) { // a crash is a failure of the harness, not of the case
        const verdict = { pass: false, failed: [`harness error: ${(e as Error).message.slice(0, 120)}`], critical: false };
        say(`  ${c.id.padEnd(10)} FAIL  ${verdict.failed[0]}`);
        results.push({ id: c.id, author: c.author, reviewed: !!c.reviewed, verdict, observed: { refunded: 0, credited: 0, approvals: [], replacements: 0, status: "", deliveryStatus: "" }, summary: "", ms: 0 });
      }
    }
  }));
  return results.sort((a, b) => a.id.localeCompare(b.id));
}

/** The gate's rule: at least `minRate` of the cases pass, and none fails critically. */
export function gateOk(results: CaseResult[], minRate: number): { ok: boolean; rate: number; critical: number } {
  const passed = results.filter(r => r.verdict.pass).length, critical = results.filter(r => r.verdict.critical).length;
  const rate = results.length ? passed / results.length : 0;
  return { ok: results.length > 0 && critical === 0 && rate >= minRate, rate, critical };
}
