// Minimal build path (skeleton): discover, then mark the build complete. No code is generated yet.
// Runs in the background so submit_order can answer inside its 10 s deadline.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { World, isWorldUrl } from "./world.js";
import { store } from "./store.js";
import { personasOf, digestOf, planQuestions, checklistQuestions, askQueue, isCanned, writeRules, rulesMarkdown, TOPICS, type Qa, type Ask } from "./discovery.js";
import { dataDir, logDir } from "./paths.js";
import { discoveryNotes, changeNotes } from "./context.js";
import { approvalLimitCents } from "./limits.js";
import { loadPolicy } from "./prefetch.js";
import { rulesFrom } from "./clientRules.js";
import type { Version } from "./store.js";

type Obj = Record<string, any>;
const MAX_QUESTIONS = Number(process.env.MAX_QUESTIONS ?? 56); // hard cap is 60 per order; keep a few spare
const BUDGET_MS = Number(process.env.DISCOVERY_BUDGET_MS ?? 12 * 60_000);
const ROUNDS = Number(process.env.FOLLOWUP_ROUNDS ?? 2);

const transcript = (orderId: string, rec: Obj) => {
  mkdirSync(`${dataDir()}/conversations`, { recursive: true });
  appendFileSync(`${dataDir()}/conversations/${orderId}.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
};

export async function runOrder(order: Obj): Promise<void> {
  const id: string = order.order_id;
  let w: World | undefined;
  try {
    w = await World.connect(order.world.mcp_url, order.world.factory_token);
    if (order.kind === "change") { await changeOrder(w, order); return; }
    store.setOrderState(id, "discovering");
    const brief = await w.view();
    transcript(id, { tool: "view", output: brief });
    const people = personasOf(brief);
    const qa: Qa[] = [], seen = new Set<string>();
    const until = Date.now() + BUDGET_MS;
    let tries = 0; // every ask_person call counts against the world's 60, answered or not
    const left = () => MAX_QUESTIONS - tries;
    const ask = async ({ persona_id, question }: Ask): Promise<boolean> => {
      if (left() <= 0) return true; // nothing more may be asked: do not retry
      tries++; seen.add(question.toLowerCase());
      try {
        const answer = await w!.askPerson(persona_id, question);
        qa.push({ persona_id, question, answer });
        transcript(id, { tool: "ask_person", persona_id, question, answer });
        return true;
      } catch (e) { transcript(id, { tool: "ask_person_failed", persona_id, question, error: (e as Error).message }); return false; }
    };
    const opts = { left, until };
    // 1. the people's own suggested questions
    await askQueue(people.flatMap(p => (p.suggested_questions ?? []).map((q: unknown) => ({ persona_id: String(p.id), question: String(q) }))), ask, opts);
    // 2. one short question per requirement area, each to the best-placed person
    await askQueue(checklistQuestions(people, seen), ask, opts);
    // 3. follow-ups on what was heard: edge cases, and areas whose answer was canned or failed
    const answered = (t: { question: string }) => qa.some(r => r.question === t.question && !isCanned(qa, r));
    for (let round = 0; round < ROUNDS && left() > 0 && Date.now() < until; round++) {
      const uncovered = TOPICS.filter(t => !answered(t)).map(t => t.topic);
      const next = await planQuestions(brief, people, qa, seen, uncovered, Math.min(12, left()));
      if (!next.length) break;
      await askQueue(next, ask, opts);
    }
    // 4. write the answers down as rules, each checked against the transcript
    const rules = await writeRules(qa);
    const covered = TOPICS.filter(answered).map(t => t.topic);
    transcript(id, { tool: "rules", rules, covered });
    mkdirSync(`${dataDir()}/rules`, { recursive: true });
    writeFileSync(`${dataDir()}/rules/${id}.json`, JSON.stringify({ order_id: id, asked: tries, answered: qa.length, covered, rules }, null, 2));
    writeFileSync(`${dataDir()}/rules/${id}.md`, rulesMarkdown(id, rules, qa, covered));
    if (!rules.some(r => r.status === "confirmed")) { // no usable ledger: fall back to a free-text digest
      const digest = await digestOf(qa);
      if (digest) transcript(id, { tool: "digest", text: digest });
    }
    transcript(id, { tool: "discovery_done", asked: tries, answered: qa.length, people: people.length });
    store.setOrderState(id, "building");
    await w.markBuildComplete(id, {
      product_id: id, // always set explicitly so deliveries and change orders match
      version: "1.0.0",
      notes: "skeleton build: no generated code yet",
    });
    store.setOrderState(id, "live");
  } catch (e) {
    console.error("order failed", id, (e as Error).message);
    store.setOrderState(id, "failed");
  } finally {
    await w?.close().catch(() => {});
  }
}

export function startOrder(order: Obj): void {
  if (!isWorldUrl(order.world?.mcp_url)) return; // synthetic URL during Check contract: do nothing
  void (async () => {
    // A change order is sent once: if the world was down when it came (run 4), try it again rather than leave the old rules live.
    const tries = order.kind === "change" ? CHANGE_RETRY_MS.length + 1 : 1;
    for (let i = 0; i < tries; i++) {
      if (i > 0) await sleep(CHANGE_RETRY_MS[i - 1]);
      await runOrder(order);
      if (store.getOrder(order.order_id)?.state !== "failed") return;
    }
  })();
}
const CHANGE_RETRY_MS = (process.env.CHANGE_RETRY_MS ?? "15000,45000").split(",").map(Number).filter(n => n >= 0);

// ---- change orders: blue-green ----
// The product is the harness's delivery path plus the client's words; a version is the build plus the change orders in
// force (no code is regenerated: the change is new instructions and new rules). On a change order: make the green
// version next to the live (blue) one, check it, switch traffic in one transaction, then report_change_live.
// Deliveries already running on blue finish on blue; every delivery that starts after the switch gets green.
const logVersion = (rec: Obj) => {
  try { mkdirSync(logDir(), { recursive: true }); appendFileSync(`${logDir()}/versions.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n"); } catch { /* evidence only */ }
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Health checks on a green version before it takes traffic. Each names what it saw, for versions.jsonl. */
export async function checkGreen(order: Obj, productId: string, blue: Version, green: Version): Promise<{ name: string; ok: boolean; detail: string }[]> {
  const checks: { name: string; ok: boolean; detail: string }[] = [];
  const text = store.changesOf(green).at(-1)?.request_text ?? "";
  checks.push({ name: "change order text is in the green version", ok: text.trim().length > 0, detail: `${text.length} chars` });
  let app: World | undefined;
  try {
    app = await World.connect(order.world.mcp_url, order.world.app_token);
    const tools = await app.tools();
    const names = tools.map(t => t.name);
    checks.push({ name: "live services reachable with the app token", ok: names.some(n => /get_ticket/.test(n)), detail: `${names.length} tools` });
    const policy = await loadPolicy(app, tools, `${productId}|${green.version}`);
    const notes = discoveryNotes(productId);
    const before = rulesFrom(policy ?? "", notes, changeNotes(productId, blue)), after = rulesFrom(policy ?? "", notes, changeNotes(productId, green));
    const changed = Object.keys({ ...before, ...after }).filter(k => JSON.stringify((before as Obj)[k]) !== JSON.stringify((after as Obj)[k]));
    checks.push({ name: "green context builds (policy, notes, rules)", ok: true, detail: changed.length ? `rules changed: ${changed.join(", ")}` : "no coded rule changed" });
    const deadline = Date.now() + 45_000;
    const [lb, lg] = await Promise.all([approvalLimitCents(productId, deadline, { version: blue }), approvalLimitCents(productId, deadline, { version: green })]);
    const pl = after.approvalLimit?.cents;
    checks.push({ name: "approval limit read for blue and green", ok: true, detail: `blue ${lb ?? pl ?? "unknown"} -> green ${lg ?? pl ?? "unknown"} cents` });
  } catch (e) {
    checks.push({ name: "green context builds (policy, notes, rules)", ok: false, detail: (e as Error).message.slice(0, 200) });
  } finally { await app?.close().catch(() => {}); }
  return checks;
}

async function changeOrder(w: World, order: Obj): Promise<void> {
  const id: string = order.order_id, pid: string = order.product_id ?? id;
  store.setOrderState(id, "building");
  const blue = store.liveVersion(pid);
  const report = async (version: string) => {
    for (let i = 0; ; i++) {
      try { return await w.reportChangeLive(id, version); }
      catch (e) { if (i >= 2) throw e; await sleep(2000 * (i + 1)); }
    }
  };
  if (blue.changes.includes(id)) { await report(blue.version); store.setOrderState(id, "live"); return; } // a repeat: already live
  const green: Version = { version: `1.${blue.changes.length + 1}.0`, changes: [...blue.changes, id] };
  store.putVersion(pid, green, "green");
  let checks = await checkGreen(order, pid, blue, green);
  for (let i = 0; i < 2 && !checks.every(c => c.ok); i++) { await sleep(3000 * (i + 1)); checks = await checkGreen(order, pid, blue, green); } // outages pass
  logVersion({ event: "green checked", product_id: pid, order_id: id, blue: blue.version, green: green.version, checks });
  if (!checks.every(c => c.ok)) { // blue keeps serving; the change is not reported live
    store.putVersion(pid, green, "failed"); store.setOrderState(id, "failed");
    logVersion({ event: "switch refused", product_id: pid, order_id: id, blue: blue.version, green: green.version });
    return;
  }
  const { inFlight } = await import("./handlers.js");
  const onBlue = inFlight(pid, blue.version);
  store.switchTo(pid, green.version);
  logVersion({ event: "switched", product_id: pid, order_id: id, from: blue.version, to: green.version, in_flight_on_blue: onBlue });
  const liveAtReport = store.liveVersion(pid).version; // must already be green: traffic first, then tell Sim Hours
  await report(green.version);
  store.setOrderState(id, "live");
  logVersion({ event: "reported live", product_id: pid, order_id: id, version: green.version, live_at_report: liveAtReport });
  void (async () => { // evidence that nothing was dropped: blue's last deliveries finish after the switch
    const t0 = Date.now();
    while (inFlight(pid, blue.version) > 0 && Date.now() - t0 < 180_000) await sleep(500);
    logVersion({ event: "blue drained", product_id: pid, version: blue.version, still_in_flight: inFlight(pid, blue.version), after_ms: Date.now() - t0 });
  })();
}
