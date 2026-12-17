// npm run holdout [-- --dir ../holdouts] [--model claude-haiku-5-5] [--min 0.9]
// Runs every case in <dir>/cases/*.json through the real delivery path. Prints only case ids and the names of the
// checks that failed: the cases themselves stay unread by the builder. Full detail goes to <dir>/results/ (outside
// this repo); a summary with no case content goes to logs/holdout/ here. Exit 0 if the gate rule holds, else 1.
import { readdirSync, readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { resolve, join } from "node:path";

const arg = (name: string, dflt?: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const dir = resolve(arg("dir", process.env.HOLDOUT_DIR ?? "../holdouts")!);
const minRate = Number(arg("min", process.env.HOLDOUT_MIN_RATE ?? "0.9"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const work = resolve(`logs/holdout/${stamp}`);

// A throwaway world for the harness: in-memory database, its own logs and data, local sim servers allowed.
Object.assign(process.env, { HARNESS_DB: ":memory:", ALLOW_LOCAL_WORLD: "1", LOG_DIR: work, DATA_DIR: join(work, "data") });
const model = arg("model");
if (model) { // run on one named model with no fallbacks (a cheap check); otherwise the configured chain, as released
  process.env.LLM_1_MODEL = model;
  for (const k of Object.keys(process.env)) if (/^LLM_[2-9]_/.test(k)) delete process.env[k];
}
if (!process.env.LLM_1_API_KEY && !process.env.LLM_API_KEY) { console.error("holdouts need a real model: run with --env-file=.env (npm run holdout)"); process.exit(2); }

const { validateCase } = await import("./case.js");
const { runCases, gateOk } = await import("./run.js");
const casesDir = join(dir, "cases");
if (!existsSync(casesDir)) { console.error(`no holdout cases at ${casesDir}`); process.exit(2); }
const cases: any[] = [];
for (const f of readdirSync(casesDir).filter(f => f.endsWith(".json")).sort()) {
  let list: any;
  try { list = JSON.parse(readFileSync(join(casesDir, f), "utf8")); } catch { console.log(`  skipped ${f}: not JSON`); continue; }
  for (const c of Array.isArray(list) ? list : [list]) {
    const bad = validateCase(c);
    if (bad.length) console.log(`  skipped ${c?.id ?? f}: invalid (${bad.join(", ")})`); else cases.push(c);
  }
}
const commit = (() => { try { return execSync("git rev-parse --short HEAD").toString().trim() + (execSync("git status --porcelain -- src").toString().trim() ? "+dirty" : ""); } catch { return "unknown"; } })();
const models = Object.keys(process.env).filter(k => /^LLM_\d+_MODEL$/.test(k)).sort().map(k => process.env[k]);
console.log(`Holdouts: ${cases.length} cases from ${dir} | harness ${commit} | model ${models.join(" -> ")}`);

const results = await runCases(cases, { stamp, say: l => console.log(l) });
const g = gateOk(results, minRate);
const reviewed = results.filter(r => r.reviewed);
console.log(`\n${results.filter(r => r.verdict.pass).length} of ${results.length} passed (${(g.rate * 100).toFixed(0)}%), ${g.critical} critical. Reviewed cases: ${reviewed.filter(r => r.verdict.pass).length} of ${reviewed.length} passed.`);
console.log(`Gate (at least ${(minRate * 100).toFixed(0)}%, no critical failure): ${g.ok ? "OPEN" : "CLOSED"}`);

const pub = { at: new Date().toISOString(), commit, models, dir, min_rate: minRate, gate: g, results: results.map(r => ({ id: r.id, author: r.author.split(":")[0], reviewed: r.reviewed, pass: r.verdict.pass, failed: r.verdict.failed, critical: r.verdict.critical, ms: r.ms })) };
mkdirSync("logs/holdout", { recursive: true });
writeFileSync(`logs/holdout/${stamp}.json`, JSON.stringify(pub, null, 2));
mkdirSync(join(dir, "results"), { recursive: true });
writeFileSync(join(dir, "results", `${stamp}.json`), JSON.stringify({ ...pub, detail: results }, null, 2));
console.log(`Summary: logs/holdout/${stamp}.json  Detail (examiner side): ${join(dir, "results", `${stamp}.json`)}`);
process.exit(g.ok ? 0 : 1);
