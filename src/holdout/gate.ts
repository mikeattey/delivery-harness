// npm run gate -- --version 1.2.0 [--model claude-haiku-5-5] [--min 0.9] [--dir ../holdouts]
// The release gate: a version is released only if the type check, the unit tests, the simulator and the holdout
// cases (written by the examiner, never read by the builder) all pass. Each attempt, open or closed, is recorded in
// releases/<version>-<time>.json and one line in RELEASES.md, with the commit and the holdout summary file.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from "node:fs";

const arg = (name: string, dflt?: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const version = arg("version");
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) { console.error("give --version X.Y.Z"); process.exit(2); }
const pass = (process.argv.slice(2).join(" ").match(/--(model|min|dir) \S+/g) ?? []).flatMap(s => s.split(" "));

const step = (name: string, cmd: string, args: string[]) => {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const ok = r.status === 0;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} (${Math.round((Date.now() - t0) / 1000)} s)`);
  if (!ok) console.log(out.split("\n").filter(l => /✖|FAIL|error|Gate/i.test(l)).slice(0, 12).map(l => "      " + l).join("\n"));
  return { name, ok, tail: out.trim().split("\n").slice(-3).join(" | ").slice(0, 400) };
};
const git = (a: string[]) => spawnSync("git", a, { encoding: "utf8" }).stdout.trim();
const commit = git(["rev-parse", "--short", "HEAD"]), dirty = !!git(["status", "--porcelain", "--", "src"]);
if (dirty) console.log("note: src/ has uncommitted changes; the release record names the commit plus +dirty");

const before = new Set(existsSync("logs/holdout") ? readdirSync("logs/holdout") : []);
const steps = [
  step("type check", "npx", ["tsc", "--noEmit"]),
  step("unit tests", "npm", ["test", "--silent"]),
  step("simulator (scripted model)", "npm", ["run", "--silent", "simulate"]),
  step("holdout cases (real model)", "node", ["--env-file=.env", "--import", "tsx", "src/holdout/cli.ts", ...pass]),
];
const summaryFile = (existsSync("logs/holdout") ? readdirSync("logs/holdout") : []).filter(f => f.endsWith(".json") && !before.has(f)).sort().at(-1);
const holdout = summaryFile ? JSON.parse(readFileSync(`logs/holdout/${summaryFile}`, "utf8")) : null;
// logs/ is not committed: keep the holdout summary (ids, verdicts, no case content) next to the release record
const kept = summaryFile ? `results/holdout-${summaryFile}` : null;
if (kept) { mkdirSync("results", { recursive: true }); writeFileSync(kept, readFileSync(`logs/holdout/${summaryFile}`)); }
const open = steps.every(s => s.ok);
const rec = { version, at: new Date().toISOString(), commit: commit + (dirty ? "+dirty" : ""), released: open, steps,
  holdout: holdout && { summary: kept, cases: holdout.results.length, passed: holdout.results.filter((r: any) => r.pass).length, critical: holdout.gate.critical, models: holdout.models } };
mkdirSync("releases", { recursive: true });
const file = `releases/${version}-${rec.at.replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify(rec, null, 2));
if (!existsSync("RELEASES.md")) writeFileSync("RELEASES.md", "# Releases\n\nEvery gate attempt, newest last. A version is released only when every step passes (npm run gate).\n\n| Version | When (UTC) | Commit | Released | Holdouts passed | Critical | Record |\n|---|---|---|---|---|---|---|\n");
appendFileSync("RELEASES.md", `| ${version} | ${rec.at.slice(0, 16).replace("T", " ")} | ${rec.commit} | ${open ? "yes" : "no"} | ${rec.holdout ? `${rec.holdout.passed}/${rec.holdout.cases}` : "-"} | ${rec.holdout?.critical ?? "-"} | ${file} |\n`);
console.log(`\nGate ${open ? "OPEN: version " + version + " released" : "CLOSED: version " + version + " not released"}. Record: ${file}`);
process.exit(open ? 0 : 1);
