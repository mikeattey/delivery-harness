// npm run simulate: rehearse the Sim Hours factory flow locally against the real harness code.
// Uses a throwaway in-memory database and a stand-in model: nothing leaves this machine and no run is used.
// With --real (npm run simulate:real) the harness talks to the providers in .env instead: fake shop, real model.
process.env.HARNESS_DB = ":memory:";
const real = process.argv.includes("--real");
const { runScenario } = await import("./sim/scenario.js");
if (real) console.log("REAL-MODEL REHEARSAL: fake shop and fake customers, but the model calls go to your providers in .env (free-tier requests are used).\n");
const report = await runScenario(l => console.log(l), { realModel: real });
const bad = report.checks.filter(c => !c.ok);
console.log(`\n${report.checks.length - bad.length} of ${report.checks.length} checks passed.`);
if (bad.length) { console.log("Failed:\n" + bad.map(c => `  - [${c.area}] ${c.name} ${c.detail}`).join("\n")); }
const u = report.modelUse;
if (u) {
  console.log(`\nModel use: ${u.calls} calls (${u.failed} failed), median ${u.medianMs} ms, slowest ${u.maxMs} ms, ${u.tokensIn} tokens in / ${u.tokensOut} out, at most ${u.maxCallsPerDelivery} calls for one delivery.`);
  console.log("By provider: " + Object.entries(u.byProvider).map(([k, v]) => `${k} ${v}`).join(", "));
  console.log("\nNote: the shop is simulated and the model is real. Failures above are model decisions or provider trouble, not necessarily harness bugs. Read logs/sim-real/ledger.jsonl for each call.");
} else
console.log("\nNote: the model here is a scripted stand-in. This checks the harness plumbing and guards, not how well a real model decides.");
process.exit(bad.length ? 1 : 0);
