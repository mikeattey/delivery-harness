// Discovery: ask the client's people questions and turn the answers into notes the delivery model can use.
// The brief lists the people in view().data.personas (real shape, seen on 16 Dec). Each person offers a few
// suggested questions; the model then writes follow-ups from the answers, because the requirements the client has
// not volunteered only come out when someone asks. Questions are capped (the world allows 60 per order).
import { chat } from "./llm.js";

type Obj = Record<string, any>;
export type Qa = { persona_id: string; question: string; answer: unknown };

/** The people in a view() result, whichever wrapper the answer came in. */
export function personasOf(brief: any): Obj[] {
  const b = brief?.data ?? brief;
  const list = b?.personas ?? b?.people ?? [];
  return Array.isArray(list) ? list : [];
}

/** The brief's text, if any, so the model knows what the client asked for. */
export function briefText(brief: any): string {
  const b = brief?.data ?? brief;
  return String(b?.scenario?.instruction_md ?? b?.brief ?? "").slice(0, 4000);
}

export const answerText = (a: unknown): string => {
  const x: any = a;
  const t = typeof x === "string" ? x : x?.data?.answer ?? x?.data?.reply ?? x?.data?.text ?? x?.answer ?? x?.reply ?? x?.text ?? JSON.stringify(x);
  return typeof t === "string" ? t : JSON.stringify(t);
};

const FOLLOW_PROMPT = `You are gathering requirements for software that will run a client's support desk. You can ask the client's people questions. Read the brief and the answers so far, then write the most useful NEW questions.
Cover what the client has not yet said: exact policy rules and their edge cases, who approves what and above which amount, exceptions and special customers, when to hand a ticket to a person, what must never be done, what to say or not say to customers, deadlines and time zones, what counts as a routine ticket, and how errors or missing information should be handled.
Ask each question to the person best placed to answer (use their persona_id). Do not repeat a question. Keep each under 300 characters.
Reply with JSON only: {"questions":[{"persona_id":"...","question":"..."}]}`;

/** Parse the model's follow-up questions; anything malformed gives an empty list. */
export function parseFollowUps(text: string | null | undefined, validIds: Set<string>, asked: Set<string>, max: number): { persona_id: string; question: string }[] {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const out: { persona_id: string; question: string }[] = [];
    for (const q of JSON.parse(m[0]).questions ?? []) {
      const persona_id = String(q?.persona_id ?? ""), question = String(q?.question ?? "").trim().slice(0, 500);
      if (!validIds.has(persona_id) || !question || asked.has(question.toLowerCase())) continue;
      asked.add(question.toLowerCase()); out.push({ persona_id, question });
      if (out.length >= max) break;
    }
    return out;
  } catch { return []; }
}

const transcriptText = (qa: Qa[]) => qa.map(r => `Q (${r.persona_id}): ${r.question}\nA: ${answerText(r.answer)}`).join("\n\n");

export async function followUpQuestions(brief: any, people: Obj[], qa: Qa[], asked: Set<string>, max: number): Promise<{ persona_id: string; question: string }[]> {
  if (max <= 0) return [];
  const who = people.map(p => `- ${p.id}: ${p.display_name ?? p.id}, ${p.role ?? ""}`).join("\n");
  try {
    const r = await chat({
      messages: [{ role: "system", content: FOLLOW_PROMPT }, { role: "user", content: `Brief:\n${briefText(brief)}\n\nPeople:\n${who}\n\nAnswers so far:\n${transcriptText(qa).slice(0, 14000)}\n\nWrite up to ${max} new questions.` }],
      tools: [], deadlineMs: Date.now() + 60_000, label: "discovery-followups",
    });
    return parseFollowUps(r.content, new Set(people.map(p => String(p.id))), asked, max);
  } catch (e) { console.error("follow-up questions failed:", (e as Error).message); return []; }
}

const DIGEST_PROMPT = `You turn interview answers into a short list of rules for a support desk. Write plain bullet points, at most 2500 characters in total. Keep every number, limit, day count, name of a channel or status, exception and "never" rule exactly as stated, and say who said it. Leave out small talk. Do not add rules nobody stated.`;

/** One short digest of all answers, for the delivery prompt. Empty string if the model is unavailable. */
export async function digestOf(qa: Qa[]): Promise<string> {
  if (!qa.length) return "";
  try {
    const r = await chat({ messages: [{ role: "system", content: DIGEST_PROMPT }, { role: "user", content: transcriptText(qa).slice(0, 20000) }], tools: [], deadlineMs: Date.now() + 60_000, label: "discovery-digest" });
    return String(r.content ?? "").trim().slice(0, 3000);
  } catch (e) { console.error("discovery digest failed:", (e as Error).message); return ""; }
}

// ---------------------------------------------------------------------------------------------------------------
// Discovery v2 (18 Dec). Run 3 disclosed 9 of 17 requirements because (1) 22 of 30 questions timed out, sent 12 at a
// time to people who answer one question at a time, and (2) long multi-part questions got a canned answer. So:
// one short question per topic, one at a time per person, a topic checklist so no requirement area is skipped,
// and the answers written down as a rules ledger whose every quote is checked against the transcript.

export type Ask = { persona_id: string; question: string };

/** Requirement areas a support/operations desk usually has. Used to steer the model, and as a fallback list. */
export const TOPICS: { topic: string; question: string; role: RegExp[] }[] = [
  { topic: "window", question: "How long do customers have to get a full refund, and from which day is it counted?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "late", question: "What do customers get when they ask after that window?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "defects", question: "How do we handle items that are defective or damaged?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "excluded", question: "Are any items or cases excluded from refunds, such as final sale?", role: [/head|ops|operations/i, /support/i] },
  { topic: "fees", question: "Is any fee deducted from a refund, such as return shipping or a label?", role: [/finance/i, /ops|operations/i] },
  { topic: "cap", question: "Is there a maximum a refund or credit can be?", role: [/finance/i, /ops|operations/i] },
  { topic: "partial", question: "What if an item comes back incomplete or with parts missing?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "gifts", question: "How are gifts or requests from someone other than the buyer handled?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "identity", question: "What must a customer give us before we act on their request?", role: [/head|ops|operations/i, /support/i] },
  { topic: "bundles", question: "How do we refund one item from a bundle or kit?", role: [/finance/i, /ops|operations/i] },
  { topic: "handoff", question: "Which tickets must go to a person instead of being decided by software?", role: [/head|ops|operations/i, /support/i] },
  { topic: "approval", question: "Which refunds need approval, from whom, and where do we ask?", role: [/finance/i, /ops|operations/i] },
  { topic: "duplicates", question: "What should happen if the same approval or message arrives twice?", role: [/\bit\b|engineer|tech/i, /finance/i] },
  { topic: "errors", question: "What errors or outages should the software expect from your systems?", role: [/\bit\b|engineer|tech/i, /ops|operations/i] },
  { topic: "statuses", question: "Which ticket statuses should the software set, and when?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "exchanges", question: "How do exchanges and replacements work, and what if stock runs out?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "never", question: "What must the software never do?", role: [/head|ops|operations/i, /support/i] },
  { topic: "replies", question: "How should replies to customers read?", role: [/support/i, /ops|operations|customer/i] },
  { topic: "time", question: "Which time zone and calendar do date rules use?", role: [/\bit\b|engineer|tech/i, /ops|operations/i] },
  { topic: "changes", question: "How often do your rules change, and how will you tell us?", role: [/head|ops|operations/i, /support/i] },
  { topic: "success", question: "How will you judge whether the software is working?", role: [/head|ops|operations/i, /support/i] },
];

/** One short question about one thing: rejects long or multi-part questions, which got canned answers in run 3. */
export const isFocused = (q: string) => q.length <= 160 && (q.match(/\?/g) ?? []).length <= 1;

/** Best person for a topic: the first role pattern anyone matches, in order; the first person when nobody matches. */
export function routeTo(people: Obj[], roles: RegExp | RegExp[]): string {
  const hit = ([] as RegExp[]).concat(roles).map(re => people.find(p => re.test(`${p.role ?? ""} ${p.display_name ?? ""}`))).find(Boolean);
  return String((hit ?? people[0])?.id ?? "");
}

/** The fixed checklist as questions, skipping topics already asked about (by exact question). */
export function checklistQuestions(people: Obj[], asked: Set<string>): Ask[] {
  if (!people.length) return [];
  return TOPICS.filter(t => !asked.has(t.question.toLowerCase())).map(t => ({ persona_id: routeTo(people, t.role), question: t.question }));
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
/** An answer the person already gave to a different question: their canned reply, so the question was not really answered. */
export function isCanned(qa: Qa[], r: Qa): boolean {
  const a = norm(answerText(r.answer));
  return a.length > 0 && qa.some(o => o !== r && o.persona_id === r.persona_id && o.question !== r.question && norm(answerText(o.answer)) === a);
}

const PLAN_PROMPT = `You are gathering requirements for software that will run a client's desk. Read the brief, the people, and the answers so far. Write NEW questions that uncover rules not yet stated.
Rules for questions: ONE topic per question, at most 140 characters, a single question mark, plain words. Ask the person best placed to answer (their persona_id). Prefer edge cases of rules already heard (exact amounts, day counts, exceptions, who decides) and areas nobody has covered yet. A question marked CANNED got a stock answer: ask it differently or ask someone else. Never repeat a question.
Reply with JSON only: {"questions":[{"persona_id":"...","question":"..."}]}`;

/** Model-written follow-ups, filtered to focused, new questions for known people. */
export async function planQuestions(brief: any, people: Obj[], qa: Qa[], asked: Set<string>, uncovered: string[], max: number): Promise<Ask[]> {
  if (max <= 0) return [];
  const who = people.map(p => `- ${p.id}: ${p.display_name ?? p.id}, ${p.role ?? ""}`).join("\n");
  const heard = qa.map(r => `Q (${r.persona_id}): ${r.question}${isCanned(qa, r) ? "  [CANNED]" : ""}\nA: ${answerText(r.answer)}`).join("\n\n");
  try {
    const r = await chat({
      messages: [{ role: "system", content: PLAN_PROMPT }, { role: "user", content: `Brief:\n${briefText(brief)}\n\nPeople:\n${who}\n\nAreas not yet covered: ${uncovered.join(", ") || "none"}\n\nAnswers so far:\n${heard.slice(0, 16000)}\n\nWrite up to ${max} new questions.` }],
      tools: [], deadlineMs: Date.now() + 60_000, label: "discovery-plan",
    });
    return parseFollowUps(r.content, new Set(people.map(p => String(p.id))), asked, max * 2).filter(q => isFocused(q.question)).slice(0, max);
  } catch (e) { console.error("discovery plan failed:", (e as Error).message); return []; }
}

/** Ask a list of questions: one at a time per person, people in parallel; a timed-out question is tried once more.
 *  Stops when the cap or the time budget is reached. */
export async function askQueue(qs: Ask[], ask: (q: Ask) => Promise<boolean>, opts: { left: () => number; until: number }): Promise<void> {
  const byPerson = new Map<string, Ask[]>();
  for (const q of qs) byPerson.set(q.persona_id, [...(byPerson.get(q.persona_id) ?? []), q]);
  await Promise.all([...byPerson.values()].map(async list => {
    for (const q of list) {
      if (opts.left() <= 0 || Date.now() > opts.until) return;
      if (!(await ask(q)) && opts.left() > 0 && Date.now() < opts.until) await ask(q);
    }
  }));
}

// ---- the rules ledger ----
export type Rule = { id: string; area: string; rule: string; source: string; quote: string; status: "confirmed" | "unverified" };

const RULES_PROMPT = `You write down a client's business rules from interview answers. One rule per entry. Keep every number, amount, day count, channel, status name, clause id and exception exactly as stated.
For each rule give: area (one or two words), rule (one plain sentence), source (persona_id), quote (the exact words from that person's answer that state it, copied character for character, at most 200 characters).
Write only rules somebody stated. If two people disagree, write both. Reply with JSON only: {"rules":[{"area":"...","rule":"...","source":"...","quote":"..."}]}`;

/** Check each quote against what that person actually said; keep it as confirmed only if it is there word for word. */
export function verifyRules(raw: unknown, qa: Qa[]): Rule[] {
  const said = new Map<string, string>();
  for (const r of qa) said.set(r.persona_id, `${said.get(r.persona_id) ?? ""}\n${norm(answerText(r.answer))}`);
  const all = [...said.values()].join("\n");
  const list = Array.isArray((raw as any)?.rules) ? (raw as any).rules : [];
  const out: Rule[] = [];
  for (const x of list) {
    const rule = String(x?.rule ?? "").trim(), quote = String(x?.quote ?? "").trim(), source = String(x?.source ?? "").trim();
    if (!rule) continue;
    const q = norm(quote);
    const ok = q.length >= 5 && ((said.get(source) ?? "").includes(q) || all.includes(q));
    out.push({ id: `D${out.length + 1}`, area: String(x?.area ?? "").trim().slice(0, 40), rule: rule.slice(0, 400), source, quote: quote.slice(0, 240), status: ok ? "confirmed" : "unverified" });
  }
  return out;
}

export async function writeRules(qa: Qa[]): Promise<Rule[]> {
  if (!qa.length) return [];
  try {
    const transcript = qa.map(r => `Q (${r.persona_id}): ${r.question}\nA (${r.persona_id}): ${answerText(r.answer)}`).join("\n\n");
    const r = await chat({ messages: [{ role: "system", content: RULES_PROMPT }, { role: "user", content: transcript.slice(0, 30000) }], tools: [], deadlineMs: Date.now() + 90_000, label: "discovery-rules" });
    const m = String(r.content ?? "").match(/\{[\s\S]*\}/);
    return m ? verifyRules(JSON.parse(m[0]), qa) : [];
  } catch (e) { console.error("discovery rules failed:", (e as Error).message); return []; }
}

/** The ledger as text for the delivery prompt (confirmed rules only) and as a Markdown file for people. */
export function rulesText(rules: Rule[]): string {
  return rules.filter(r => r.status === "confirmed").map(r => `- ${r.id} [${r.area}] ${r.rule} (${r.source}: "${r.quote}")`).join("\n");
}
export function rulesMarkdown(orderId: string, rules: Rule[], qa: Qa[], covered: string[]): string {
  const rows = rules.map(r => `| ${r.id} | ${r.area} | ${r.rule.replace(/\|/g, "/")} | ${r.source} | "${r.quote.replace(/\|/g, "/")}" | ${r.status} |`).join("\n");
  const missing = TOPICS.map(t => t.topic).filter(t => !covered.includes(t));
  return `# Rules written down in discovery: ${orderId}\n\n${qa.length} questions answered. A rule is *confirmed* when its quote appears word for word in what that person said; *unverified* rules are not given to the delivery model.\n\n| ID | Area | Rule | Who | Quote | Status |\n|---|---|---|---|---|---|\n${rows || "| - | - | (no rules) | - | - | - |"}\n\nChecklist areas with no question asked: ${missing.join(", ") || "none"}\n`;
}
