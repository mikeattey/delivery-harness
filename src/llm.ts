// OpenAI-compatible chat completions over fetch (Groq, OpenRouter, Gemini's compat endpoint, ...).
// Every call has max_tokens and a timeout (Week 1 lesson: the 32-minute runaway), temperature 0
// for consistent decisions, a retry on 429/5xx that respects the delivery deadline, and a ledger line.
import { appendFileSync, mkdirSync } from "node:fs";

export type Msg = {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};
export type ToolDef = { type: "function"; function: { name: string; description?: string; parameters: object } };

const MAX_TOKENS = Number(process.env.LLM_MAX_TOKENS ?? 1024);

function ledger(rec: object) {
  mkdirSync("logs", { recursive: true });
  appendFileSync("logs/ledger.jsonl", JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function chat(opts: { messages: Msg[]; tools: ToolDef[]; deadlineMs: number; label: string }): Promise<Msg> {
  const base = process.env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1";
  const key = process.env.LLM_API_KEY, model = process.env.LLM_MODEL;
  if (!key || !model) throw new Error("LLM_API_KEY and LLM_MODEL must be set in .env");
  for (let attempt = 0; attempt < 4; attempt++) {
    const remaining = opts.deadlineMs - Date.now();
    if (remaining < 3000) throw new Error("deadline reached before the model could answer");
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, messages: opts.messages, tools: opts.tools.length ? opts.tools : undefined, temperature: 0, max_tokens: MAX_TOKENS }),
        signal: AbortSignal.timeout(Math.min(remaining - 1000, 30000)),
      });
    } catch (e) {
      ledger({ label: opts.label, model, ms: Date.now() - t0, status: "network_error", error: (e as Error).message });
      throw e;
    }
    if (res.status === 429 || res.status >= 500) {
      const ra = Number(res.headers.get("retry-after"));
      const wait = (Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1500 * 2 ** attempt);
      ledger({ label: opts.label, model, ms: Date.now() - t0, status: res.status, retry_in_ms: wait });
      if (Date.now() + wait > opts.deadlineMs - 3000) throw new Error(`model busy (${res.status}); no time left to retry`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) { const body = (await res.text()).slice(0, 200); ledger({ label: opts.label, model, status: res.status, error: body }); throw new Error(`model error ${res.status}: ${body}`); }
    const json: any = await res.json();
    ledger({ label: opts.label, model, ms: Date.now() - t0, status: 200, usage: json.usage });
    return json.choices[0].message as Msg;
  }
  throw new Error("model kept failing after retries");
}
