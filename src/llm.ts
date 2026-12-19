// OpenAI-compatible chat completions over fetch, with an ordered provider fallback chain.
//
// Config (first provider is preferred; numbering must be contiguous from 1):
//   LLM_1_NAME, LLM_1_BASE_URL, LLM_1_API_KEY, LLM_1_MODEL, then LLM_2_*, LLM_3_*, ...
//   Legacy single provider: LLM_BASE_URL, LLM_API_KEY, LLM_MODEL (used when LLM_1_* is absent).
//
// Behaviour: a session (one delivery) stays on one provider until it fails. 429/5xx/timeouts put a
// provider on cooldown (retry-after if given) and the call moves to the next provider at once;
// 401/403/404, 402 and "credit balance too low" disable it for an hour; other 4xx skip it for this call only.
// A provider with LLM_n_BUDGET_USD and LLM_n_PRICE_IN / LLM_n_PRICE_OUT ($ per million tokens) stops being used once its
// estimated spend this week (from the ledger, since Monday 00:00 UTC) reaches the budget; the next provider takes over.
// Calls to Anthropic models through OpenRouter mark the system prompt cacheable (cache reads cost a tenth). If every provider is cooling
// down, wait for the soonest one if it fits before the deadline. Every call has max_tokens and a timeout,
// temperature 0 (left out for providers that reject it), and a ledger line that names the provider.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { logDir } from "./paths.js";

export type Msg = {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: unknown }[];
  tool_call_id?: string;
};
export type ToolDef = { type: "function"; function: { name: string; description?: string; parameters: object } };
export type Session = { current: number };
export const newSession = (): Session => ({ current: -1 });

type Provider = { name: string; base: string; key: string; model: string; temperature?: number; downUntil: number;
  price?: { in: number; out: number }; budgetUsd?: number; spentUsd?: number };

/** Sampling temperature to send, or undefined to leave it out. Anthropic's current models reject a non-default
 *  temperature (HTTP 400), so it is omitted for api.anthropic.com unless LLM_n_TEMPERATURE says otherwise
 *  ("none" omits it, a number sets it). Everyone else gets 0 for repeatable answers. */
export function temperatureFor(base: string, setting?: string, model = ""): number | undefined {
  if (setting !== undefined && setting !== "") return setting.toLowerCase() === "none" ? undefined : Number(setting);
  return /api\.anthropic\.com/.test(base) || /^anthropic\/|claude/i.test(model) ? undefined : 0; // also Claude via OpenRouter
}

/** Estimated dollars for one call: cached input at a tenth of the input price. */
export function costUsd(usage: any, price?: { in: number; out: number }): number {
  if (!price || !usage) return 0;
  const cached = Number(usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens ?? 0);
  const prompt = Number(usage.prompt_tokens ?? 0), out = Number(usage.completion_tokens ?? 0);
  return ((prompt - cached) * price.in + cached * price.in * 0.1 + out * price.out) / 1e6;
}

/** Messages to send: for an Anthropic model behind OpenRouter, the system prompt carries a cache breakpoint. */
export function withCache(base: string, model: string, messages: Msg[]): any[] {
  if (!/openrouter\.ai/.test(base) || !/^anthropic\//.test(model)) return messages;
  return messages.map((m, i) => i === 0 && m.role === "system" && typeof m.content === "string"
    ? { ...m, content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }] } : m);
}

/** A 400 or 402 that means the account has no money left: the provider is unusable until someone pays. */
export const outOfCredit = (status: number, body: string) => status === 402 || /credit balance is too low|insufficient (credits|funds|balance)|exceeded your (weekly |monthly )?(limit|quota)/i.test(body);

const MAX_TOKENS = Number(process.env.LLM_MAX_TOKENS ?? 1024);
const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 20000);
const HOUR = 3_600_000;

export function parseProviders(env: NodeJS.ProcessEnv): Omit<Provider, "downUntil">[] {
  const out: Omit<Provider, "downUntil">[] = [];
  for (let i = 1; env[`LLM_${i}_API_KEY`] && env[`LLM_${i}_MODEL`]; i++) {
    const base = env[`LLM_${i}_BASE_URL`];
    if (!base) break;
    const model = env[`LLM_${i}_MODEL`]!;
    const pin = Number(env[`LLM_${i}_PRICE_IN`]), pout = Number(env[`LLM_${i}_PRICE_OUT`]), budget = Number(env[`LLM_${i}_BUDGET_USD`]);
    out.push({ name: env[`LLM_${i}_NAME`] ?? `p${i}`, base, key: env[`LLM_${i}_API_KEY`]!, model, temperature: temperatureFor(base, env[`LLM_${i}_TEMPERATURE`], model),
      ...(env[`LLM_${i}_PRICE_IN`] && Number.isFinite(pin) && Number.isFinite(pout) ? { price: { in: pin, out: pout } } : {}),
      ...(Number.isFinite(budget) && budget > 0 ? { budgetUsd: budget } : {}) });
  }
  if (!out.length && env.LLM_API_KEY && env.LLM_MODEL) {
    out.push({ name: "default", base: env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1", key: env.LLM_API_KEY, model: env.LLM_MODEL });
  }
  return out;
}

// Cooldown state lives across calls; it resets only if the configuration changes.
let cached: { cfg: string; providers: Provider[] } | undefined;
function providers(): Provider[] {
  const parsed = parseProviders(process.env);
  const cfg = JSON.stringify(parsed);
  if (cached?.cfg !== cfg) cached = { cfg, providers: parsed.map(p => ({ ...p, downUntil: 0, spentUsd: p.budgetUsd ? spentThisWeek(p) : 0 })) };
  return cached.providers;
}

/** What the ledger says this provider and model cost since Monday 00:00 UTC (OpenRouter's weekly limit resets then). */
function spentThisWeek(p: Omit<Provider, "downUntil">): number {
  const now = new Date();
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7))).toISOString();
  try {
    return readFileSync(`${logDir()}/ledger.jsonl`, "utf8").split("\n").reduce((sum, l) => {
      if (!l.includes(`"${p.name}"`)) return sum;
      try { const r = JSON.parse(l); return r.provider === p.name && r.model === p.model && r.at >= since ? sum + costUsd(r.usage, p.price) : sum; } catch { return sum; }
    }, 0);
  } catch { return 0; }
}

function ledger(rec: object) {
  const dir = logDir();
  mkdirSync(dir, { recursive: true });
  appendFileSync(`${dir}/ledger.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function chat(opts: { messages: Msg[]; tools: ToolDef[]; deadlineMs: number; label: string; session?: Session; extra?: Record<string, unknown> }): Promise<Msg> {
  const list = providers();
  if (!list.length) throw new Error("no model provider configured: set LLM_1_* (or LLM_API_KEY and LLM_MODEL) in .env");
  const session = opts.session ?? newSession();
  const skipThisCall = new Set<number>();
  const failures: string[] = [];

  for (let attempt = 0; attempt < 12; attempt++) {
    const now = Date.now();
    if (opts.deadlineMs - now < 3000) throw new Error(`deadline reached before a model answered (${failures.join("; ") || "no attempt"})`);
    const usable = list.map((p, i) => i).filter(i => !skipThisCall.has(i) && !(list[i].budgetUsd && (list[i].spentUsd ?? 0) >= list[i].budgetUsd!));
    if (!usable.length) throw new Error(`every provider rejected the request (${failures.join("; ")})`);
    const ready = usable.filter(i => list[i].downUntil <= now);
    if (!ready.length) { // all cooling down: wait for the soonest, if it fits
      const soonest = Math.min(...usable.map(i => list[i].downUntil));
      if (soonest > opts.deadlineMs - 3000) throw new Error(`all providers busy or disabled (${failures.join("; ")})`);
      await sleep(Math.max(0, soonest - now)); continue;
    }
    const idx = ready.includes(session.current) ? session.current : ready[0]; // sticky, else most preferred
    const p = list[idx];
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch(`${p.base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({ model: p.model, messages: withCache(p.base, p.model, opts.messages), tools: opts.tools.length ? opts.tools : undefined, temperature: p.temperature, max_tokens: MAX_TOKENS, ...opts.extra }), // extra: provider-specific fields (the examiner turns Nemotron's thinking off)
        signal: AbortSignal.timeout(Math.min(opts.deadlineMs - Date.now() - 1000, TIMEOUT_MS)),
      });
    } catch (e) {
      p.downUntil = Date.now() + 5000;
      failures.push(`${p.name}: ${(e as Error).message}`);
      ledger({ label: opts.label, provider: p.name, model: p.model, ms: Date.now() - t0, status: "network_error", error: (e as Error).message });
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      const ra = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(ra) && res.headers.get("retry-after") !== null ? ra * 1000 : res.status === 429 ? 10_000 : 5_000;
      p.downUntil = Date.now() + wait;
      failures.push(`${p.name}: ${res.status}`);
      const errBody = (await res.text().catch(() => "")).slice(0, 300);
      ledger({ label: opts.label, provider: p.name, model: p.model, ms: Date.now() - t0, status: res.status, cooldown_ms: wait, error: errBody });
      continue;
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      if ([401, 403, 404].includes(res.status) || outOfCredit(res.status, body)) p.downUntil = Date.now() + HOUR; // bad key or model, or no money left
      else skipThisCall.add(idx); // e.g. 400: this request does not suit this provider
      failures.push(`${p.name}: ${res.status} ${body}`);
      ledger({ label: opts.label, provider: p.name, model: p.model, status: res.status, error: body });
      continue;
    }
    const json: any = await res.json();
    session.current = idx;
    const cost = costUsd(json.usage, p.price);
    p.spentUsd = (p.spentUsd ?? 0) + cost;
    if (p.budgetUsd && p.spentUsd >= p.budgetUsd) console.error(`${p.name}: estimated spend $${p.spentUsd.toFixed(2)} reached its budget $${p.budgetUsd}; using the next provider from now on`);
    ledger({ label: opts.label, provider: p.name, model: p.model, ms: Date.now() - t0, status: 200, usage: json.usage, ...(p.price ? { cost_usd: Number(cost.toFixed(6)) } : {}) });
    return json.choices[0].message as Msg;
  }
  throw new Error(`model kept failing (${failures.join("; ")})`);
}
