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
