// npm run simulate: rehearse the Sim Hours factory flow locally against the real harness code.
// Uses a throwaway in-memory database and a stand-in model: nothing leaves this machine and no run is used.
process.env.HARNESS_DB = ":memory:";
const { runScenario } = await import("./sim/scenario.js");
const report = await runScenario(l => console.log(l));
const bad = report.checks.filter(c => !c.ok);
console.log(`\n${report.checks.length - bad.length} of ${report.checks.length} checks passed.`);
if (bad.length) { console.log("Failed:\n" + bad.map(c => `  - [${c.area}] ${c.name} ${c.detail}`).join("\n")); }
console.log("\nNote: the model here is a scripted stand-in. This checks the harness plumbing and guards, not how well a real model decides.");
process.exit(bad.length ? 1 : 0);
