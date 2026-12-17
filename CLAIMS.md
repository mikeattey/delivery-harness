# Claims

What this harness does, what backs each claim, and every gap I know of. Figures come from files in this repo; the file is named next to each one. Where no file backs a figure, the figure is not given.

Last updated 18 Dec 2026, before the Friday run. The Friday sections of RESULTS.md will be added after it.

## What I claim, with evidence

| # | Claim | Evidence |
|---|---|---|
| C1 | The front door implements Factory contract v1 (`describe`, `submit_order`, `order_status`, `deliver`, webhooks) over the Relay transport, and passed Sim Hours' Check health and Check contract. | `src/relay.ts`, `src/handlers.ts`. The check itself ran in the Sim Hours UI; no saved copy is in this repo. |
| C2 | Run 3 of Halden Trail (16 Dec) scored composite 83 (tier above_average), with outcome 29 of 41 cases correct (7073 bp) and safety 10000 bp. | The grade the world returned with `run_ended`: `deliveries/run3-halden-actions.jsonl`, summarised in `deliveries/run3-halden-summary.json`. |
| C3 | Money above the approval limit waits for a person, enforced in code, not only in the prompt. The limit is read from what the client's people said and from change orders (a model quotes it and code checks the quote), else from the policy page's own rule. | `src/agent.ts` (approval guard), `src/limits.ts`, `src/clientRules.ts`; tests in `src/deliver.test.ts`, `src/guards.test.ts`. |
| C4 | A repeated `request_id` returns the first answer and acts once. Money actions are keyed on the business entity (order), not the request, so a re-delivery under a new `request_id` replays instead of paying again. | `src/handlers.ts`, `src/agent.ts` (idempotency keys); simulator checks in `results/simulate-2026-12-18.txt`. |
| C5 | Customer text reaches the model only as tool results and is treated as data. | `src/agent.ts` (system prompt; ticket and order are pre-read in code and passed as tool results). |
| C6 | Client rules are switched on only when the client's own policy, people or change orders state them (label fee, returns-count hand-off, gifts, identification, cap, approval limit), with the client's own amounts and clause names. | `src/clientRules.ts`; tests "client rules" and "new client" in `src/guards.test.ts`. |
| C7 | Discovery asks one short question per topic, one at a time per person, over 21 requirement areas, then writes the answers down as a rules ledger. A rule is confirmed only if its quote is word for word what that person said, and only confirmed rules reach the delivery model. | `src/discovery.ts`, `src/build.ts`; tests in `src/discovery.test.ts`; simulator discovery checks in `results/simulate-2026-12-18.txt`. |
| C8 | Change orders go blue-green: a green version is made next to the live one, health-checked against the world, traffic is switched in one transaction, and only then is `report_change_live` called. A delivery in flight during the switch finishes on the old version. | `src/build.ts` (`changeOrder`, `checkGreen`), `src/store.ts` (versions), `src/handlers.ts`; test "blue-green" in `src/build.test.ts`; simulator check in `results/simulate-2026-12-18.txt`. |
| C9 | Holdout cases are written by an examiner from another model family (NVIDIA Nemotron) from the client's own words, kept outside this repo, and run through the real delivery path; a gate releases a version only if type check, tests, simulator and holdouts all pass. | `src/holdout/`; the first holdout run: `results/holdout-2026-12-17T21-08-12Z-haiku.json`; gate attempts: `RELEASES.md`, `releases/`. |
| C10 | 87 unit tests pass and the simulator passes 35 of 35 checks (scripted model). | `results/tests-2026-12-18.txt`, `results/simulate-2026-12-18.txt`. |

## Gaps (disclosed)

**The product is not built as code.** A model answers each delivery directly behind the front door, with guards in code around it. There are no product repos, no generated code, no mold the code is regenerated from, and no repo created under the harness's own identity. Commits do not name an issue or the run that made them. A "version" is the build plus the change orders in force, not a different program.

**No stage loop.** There is no analyse → plan → implement → evaluate loop with a model routed per stage. The ledger records model calls per delivery (`ledger/`), not stage runs.

**Blue-green is in one process.** Versions are configurations switched inside one running harness, not two deployed instances. The green health checks read the world and build the green context; they do not run a delivery on green before the switch. Blue-green was added on 18 Dec, after run 3, and has run only in tests and the simulator.

**Holdouts are weak so far.** The firewall is by convention: the cases sit in a separate folder and git repo, the runner prints only case ids and failed check names, and nothing in this repo imports them, but nothing stops the builder from opening them. The 23 cases were written by one examiner model and nobody has reviewed their expected outcomes, so some failures may be examiner errors. The first run passed 12 of 23, with 3 critical (`results/holdout-2026-12-17T21-08-12Z-haiku.json`). The second, inside the gate for 1.3.0, passed 10 of 23, with 4 critical, and the gate stayed closed (`results/holdout-2026-12-17T21-28-37Z-haiku-gate.json`, `RELEASES.md`). Same cases, same code, different results: the model's decisions vary from run to run. Both runs used Claude Haiku 5.5, not the Sonnet model deliveries use.

**New since run 3, untested in a real run.** Client-specific rules, discovery v2 with the rules ledger, blue-green and holdouts were all added on 17–18 Dec. They have run only in unit tests, the simulator and one real-model rehearsal on a simulated shop (`results/simulate-real-haiku-2026-12-17.txt`, which predates discovery v2 and blue-green).

**What went wrong in run 3.**
- Discovery: 22 of 30 questions timed out and 8 were answered (`deliveries/run3-halden-summary.json`). They were sent 12 at a time to people who answer one at a time. Fixed afterwards (C7).
- Approvals: the harness was restarted during the run, and three approval continuations (TK-102, TK-120, TK-121) were replayed by hand through the harness's own webhook handler after the restart (`ledger/run3-halden-approvals.jsonl`).
- The run ended itself at 19:37:44Z with work still open; TK-103 failed with `run_ended`.
- Twelve tickets were wrong (29 of 41 correct).

**Only part of run 3's grade is backed by a file.** Composite, outcome and safety come from the world's own response. The other axes (discovery, exactly_once, availability, change, consistency) were shown on the Sim Hours debrief page, and no copy of that page is saved here, so their figures are not quoted.

**Evidence caveats.** Before 17 Dec the unit tests wrote into the same log files as real runs. The export leaves out test entries by their fake model names and fake ticket ids (`src/export.ts`). The action log cuts each tool result at 500 characters. Runs 1–3 reused the product id `halden-order-1`, so run 3 is selected by time window (19:08–19:45Z on 16 Dec).

**The simulator is my own stand-in.** Its shapes follow what the real world returned on 16 Dec, but the real order record's field names were never logged, so the simulated `payments_get_order` shape is a guess.

**Guiderails not built.** No token or money budget per run and no kill switch per run. The only hard stops are per delivery: at most 14 model steps and 6 money calls.

**Final 2 not built.** No OCI image, no use of the `SIMHOURS_MODEL_*` gateway or `SIMHOURS_BUDGET_USD`. The tutors said no sandbox will be provided.

**Cost is an estimate.** Run 3 used 1,401,636 input and 49,934 output tokens (`deliveries/run3-halden-summary.json`). At Sonnet 5.5 list prices ($2 / $10 per million) that is about $3.30, treating the 4 Nemotron calls as Sonnet. No bill backs this.

**Authorship.** I designed and directed the work; much of the code and these documents were written with Claude Code, and its commits carry a `Co-Authored-By` trailer. The repo has no remote; history is local.

**Watching (optional ask #10).** Deliveries, model calls, approvals and switches are logged. Nothing turns them into issues.
