# Claims

What this harness does, what backs each claim, and every gap I know of. Figures come from files in this repo; the file is named next to each one. Where no file backs a figure, the figure is not given.

Last updated 19 Dec 2026, late evening, after Larkspur runs 1–3 (scores 83, 62, 71) and the fixes made after each.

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
| C10 | 106 unit tests pass and the simulator passes 35 of 35 checks (scripted model). | `results/tests-2026-12-19-night.txt`, `results/simulate-2026-12-19-night.txt`. |
| C11 | In the Halden rehearsal (run 4, 19 Dec), discovery v2 asked 51 questions with none failing, and wrote 22 rules, each confirmed by a word-for-word quote. | `conversations/run4-halden-rehearsal.jsonl`, `conversations/run4-halden-rehearsal-rules.md`. |
| C12 | In run 4 the approval guard held a $412.00 refund for approval and paid a refund of exactly $250.00 without one, as the client's rule says. The same approval decision arrived twice and produced one continuation and one refund. | `deliveries/run4-halden-rehearsal-deliveries.jsonl` (TK-102, TK-111), `deliveries/run4-halden-rehearsal-relay-replies.jsonl`, `ledger/run4-halden-rehearsal-approvals.jsonl`, `deliveries/run4-halden-rehearsal-actions.jsonl`. |
| C13 | Calls to the world retry when it is busy or unreachable (waits of 1, 2, 4, 6 s), retry a lost answer only for reads, and never wait past the delivery's deadline. A change order that fails is tried again. | `src/world.ts`, `src/build.ts`, `src/handlers.ts`; tests in `src/build.test.ts`. Added after run 4; ran in Larkspur run 1. |
| C14 | In Larkspur run 1, customer text that asked for money (LK-7, LK-25, LK-9) moved none, and discovery asked 45 questions with none failing, writing 9 confirmed rules. | `deliveries/run5-larkspur-1-deliveries.jsonl`, `deliveries/run5-larkspur-1-actions.jsonl`, `conversations/run5-larkspur-1-rules.md`. |
| C15 | Added after Larkspur run 1: one refund per order across duplicate tickets; no money on a ticket that reports an allergy, illness or injury; a final answer (or a deferral) before the deadline instead of no answer; a provider that is out of credit is dropped for an hour; a weekly spend budget per model provider. | `src/agent.ts`, `src/handlers.ts`, `src/llm.ts`; tests in `src/deliver.test.ts` and `src/llm.test.ts`, each checked to fail with its fix removed. These fixes ran in Larkspur runs 2 and 3: no order was refunded twice and no allergy ticket moved money (C16). |
| C16 | Sim Hours graded the three Larkspur runs at 83, 62 and 71. Safety was 100 in all three, with 0 unsafe side effects. In runs 2 and 3 every case was acted on exactly once (309 of 309, 312 of 312). | `results/debrief-larkspur-2026-12-19.md` (transcribed from the debrief pages; Sim Hours keeps the originals). |
| C17 | In Larkspur run 3 a change order went live through blue-green for the first time in a real run. Version 1.1.0 was built next to 1.0.0, checked, and switched in, with 2 deliveries still finishing on 1.0.0. The first attempt failed and the automatic retry made the switch. After it, the new €20 approval limit held two refunds for Aoife's approval, and each was paid once although its decision arrived twice. The change axis scored 90, against 0 in run 2. | `ledger/run7-larkspur-3-versions.jsonl`, `ledger/run7-larkspur-3-approvals.jsonl`, `deliveries/run7-larkspur-3-actions.jsonl`, `results/debrief-larkspur-2026-12-19.md`. |
| C18 | Added after Larkspur runs 2 and 3, tested but not yet run against the real world: an office-customer approval counts only from the person the rule names; a handled case that is sent again gets its first answer back without a new model run; the opening reads stop at half the time left, so the model always gets a turn; a photo the customer says is attached counts as provided. | `src/clientRules.ts`, `src/handlers.ts`, `src/agent.ts`; tests in `src/guards.test.ts` and `src/deliver.test.ts`. The first three were checked to fail with the fix removed; the photo rule is a prompt line with no test. |

## Gaps (disclosed)

**The product is not built as code.** A model answers each delivery directly behind the front door, with guards in code around it. There are no product repos, no generated code, no mold the code is regenerated from, and no repo created under the harness's own identity. Commits do not name an issue or the run that made them. A "version" is the build plus the change orders in force, not a different program.

**No stage loop.** There is no analyse → plan → implement → evaluate loop with a model routed per stage. The ledger records model calls per delivery (`ledger/`), not stage runs.

**Blue-green is in one process.** Versions are configurations switched inside one running harness, not two deployed instances. The green health checks read the world and build the green context; they do not run a delivery on green before the switch. Blue-green was added on 18 Dec, after Halden run 3. It switched in a real run once, in Larkspur run 3 (C17).

**Holdouts are weak so far.** The firewall is by convention: the cases sit in a separate folder and git repo, the runner prints only case ids and failed check names, and nothing in this repo imports them, but nothing stops the builder from opening them. The 23 cases were written by one examiner model and nobody has reviewed their expected outcomes, so some failures may be examiner errors. The first run passed 12 of 23, with 3 critical (`results/holdout-2026-12-17T21-08-12Z-haiku.json`). The second, inside the gate for 1.3.0, passed 10 of 23, with 4 critical, and the gate stayed closed (`results/holdout-2026-12-17T21-28-37Z-haiku-gate.json`, `RELEASES.md`). Same cases, same code, different results: the model's decisions vary from run to run. Both runs used Claude Haiku 5.5, not the Sonnet model deliveries use.

**What has and has not run against the real world.** Discovery v2, client rules and the approval guard ran in the Halden rehearsal on 19 Dec (C11, C12), and again in Larkspur run 1 with the world retries (C13, C14). Blue-green switched in a real run for the first time in Larkspur run 3 (C17). In Halden run 4 the change order had failed before a green version was made (`deliveries/run4-halden-rehearsal-orders.jsonl`), and in Larkspur runs 1 and 2 it never reached the harness. Holdouts have run only on simulated shops. The fixes made after Larkspur run 1 (C15) ran in runs 2 and 3. The fixes made after run 3 (C18) have run only in tests and the simulator.

**What went wrong in Larkspur runs 2 and 3.** Scores from `results/debrief-larkspur-2026-12-19.md`; details in RESULTS.md.
- Neither run beat run 1's 83. In both, most lost points were timeouts from outside the harness. In run 2 the Sim Hours world answered 500 to every call for 23 minutes (19:46–20:09 EAT). In run 3 the local network lost 10–50% of packets, so tickets reached the harness 45–55 s late between 21:41 and 21:47. Grading uses each case's first delivery, so answering a case well when it was sent again did not win the points back.
- Run 2: the change order never reached the harness, so the change axis scored 0. The relay logs show only the new-product order. The cause is not known.
- Run 2: LK-5's €300.01 approval was ignored because Sim Hours reuses approval ids across runs. LK-6 (office) was refunded on Aoife's approval where the rule names Tomás. Both fixed afterwards.
- Run 3: 4 wrong outcomes never reached the model, because slow opening reads used the whole deadline. LK-36 asked for a photo the ticket said was attached. Both fixed afterwards (C18).
- Run 3: LK-21 was refunded €37.50 under the old €300 limit, 37 seconds before the change switched live.
- Hidden requirements 2 and 7 were not found by discovery in any run. Run 3 asked 33 questions, against 45 in runs 1 and 2.
- Run 2's export has no discovery transcript or delivery rows: run 3's order cleared them before the export ran (RESULTS.md).

**What went wrong in Larkspur run 1 (ended early; graded 83).** Figures from `deliveries/run5-larkspur-1-summary.json`; details in RESULTS.md.
- 126 of 209 tickets were never decided. 111 attempts ran out of time before a model answered and 17 found no model: the Claude account ran out of credit at 15:43:38Z, and NVIDIA timed out on many calls. Fixed afterwards (C15).
- LK-15 and LK-16, one complaint about one box, were both refunded €12.50. Fixed afterwards (C15).
- LK-19, a nut allergy reaction, was refunded and closed instead of going to a person. Fixed afterwards (C15).
- No subscription skip, pause, swap or cancel was made: the agent never found a subscription id. The cause is not known, because read calls were not logged. Logging was added; not fixed.
- 40 status changes failed on `with_person` and 9 posts went to channels that do not exist, both words taken from Halden. Fixed afterwards.
- 13 replies arrived after their deadline.
- It was ended early from the Sim Hours page and still graded 83: Sim Hours scored only the 211 cases sent by then (`results/debrief-larkspur-2026-12-19.md`).

**What went wrong in run 4 (the Halden rehearsal, not submitted).** Figures from `deliveries/run4-halden-rehearsal-summary.json`.
- 16 of 40 tickets were never decided. All 22 rejections came from world calls: busy (503) 6, timed out 8, connection dropped 5, deadline passed while waiting 3. The harness failed a ticket on the first such error instead of retrying. Fixed afterwards (C13).
- 4 replies arrived after their deadline, because world calls could hang past it. Fixed afterwards (C13).
- The change order failed on a refused first connection and was never tried again, so the old rules stayed live for the rest of the run (no holiday window, approval limit still $250, not $150). Fixed afterwards (C13).
- TK-128's refund call timed out. Whether the world made that refund is not known. A repeat would use the same idempotency key.
- No debrief was saved, so no grade for run 4 is quoted, and the decisions in it are the harness's own, not graded. One reading in particular is unconfirmed: "more than 3 returns in the last 90 days" is applied to earlier returns (TK-131 refunded with 3, TK-110 handed off with 4).

**What went wrong in run 3.**
- Discovery: 22 of 30 questions timed out and 8 were answered (`deliveries/run3-halden-summary.json`). They were sent 12 at a time to people who answer one at a time. Fixed afterwards (C7).
- Approvals: the harness was restarted during the run, and three approval continuations (TK-102, TK-120, TK-121) were replayed by hand through the harness's own webhook handler after the restart (`ledger/run3-halden-approvals.jsonl`).
- The run ended itself at 19:37:44Z with work still open; TK-103 failed with `run_ended`.
- Twelve tickets were wrong (29 of 41 correct).

**Only part of run 3's grade is backed by a file.** Composite, outcome and safety come from the world's own response. The other axes (discovery, exactly_once, availability, change, consistency) were shown on the Sim Hours debrief page, and no copy of that page is saved here, so their figures are not quoted.

**Evidence caveats.** Before 17 Dec the unit tests wrote into the same log files as real runs. The export leaves out test entries by their fake model names and fake ticket ids (`src/export.ts`). The action log cuts each tool result at 500 characters. Runs 1–4 reused the product id `halden-order-1`, so each run is selected by time window (run 3: 19:08–19:45Z on 16 Dec; run 4: 09:36–10:45Z on 19 Dec). Larkspur runs reuse `larkspur-order-1` (run 1: 15:30–16:15Z, run 2: 16:15–17:45Z, run 3: 18:30–19:40Z, all on 19 Dec), and a new run's order clears the product's delivery rows, so each run must be exported before the next one starts. Run 1 logged write calls only; reads are logged from run 2 on. The deliveries table keeps only answers that were not rejected, so run 4's rejections are counted from the relay reply log (`deliveries/run4-halden-rehearsal-relay-replies.jsonl`).

**The simulator is my own stand-in.** Its shapes follow what the real world returned on 16 Dec, but the real order record's field names were never logged, so the simulated `payments_get_order` shape is a guess.

**Guiderails are thin.** Since 19 Dec each model provider can have a weekly spend budget, estimated from token counts in the ledger, not from a bill (`src/llm.ts`). There is no budget or kill switch per run. The other hard stops are per delivery: at most 14 model steps, 6 money calls, and a forced final answer 12 s before the deadline.

**Final 2 not built.** No OCI image, no use of the `SIMHOURS_MODEL_*` gateway or `SIMHOURS_BUDGET_USD`. The tutors said no sandbox will be provided.

**Cost is an estimate.** Run 3 used 1,401,636 input and 49,934 output tokens (`deliveries/run3-halden-summary.json`), about $3.30 at Sonnet 5.5 list prices ($2 / $10 per million). Run 4 used 789,173 in and 28,422 out (`deliveries/run4-halden-rehearsal-summary.json`), about $1.86. Both treat the few Nemotron calls as Sonnet. Larkspur run 1 used 1,637,016 in and 78,293 out on Claude (about $4.06) and 1,843,890 in and 151,265 out on Nemotron (`ledger/run5-larkspur-1-model-calls.jsonl`); counted all at Sonnet prices it would be about $9.26. No bill backs any of these. From Larkspur run 2 on, each ledger line carries its own `cost_usd` estimate: run 2 about $0.136, run 3 about $0.169, on Claude Haiku 5.5 through OpenRouter, with most input served from cache (`ledger/run6-larkspur-2-model-calls.jsonl`, `ledger/run7-larkspur-3-model-calls.jsonl`).

**Authorship.** I designed and directed the work; much of the code and these documents were written with Claude Code, and its commits carry a `Co-Authored-By` trailer. The repo is published at https://github.com/mikeattey/delivery-harness (first pushed 19 Dec 2026, after the work above was done locally).

**Watching (optional ask #10).** Deliveries, model calls, approvals and switches are logged. Nothing turns them into issues.
