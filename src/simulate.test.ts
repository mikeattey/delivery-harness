import { test } from "node:test";
import assert from "node:assert/strict";
const { runScenario } = await import("./sim/scenario.js");

test("simulated factory flow: every check passes", { timeout: 90_000 }, async () => {
  const report = await runScenario();
  const bad = report.checks.filter(c => !c.ok);
  assert.deepEqual(bad, [], "failed checks:\n" + bad.map(c => `[${c.area}] ${c.name} ${c.detail}`).join("\n"));
  assert.ok(report.checks.length >= 20);
});
