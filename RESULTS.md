# Results

Every figure below is taken from the file named next to it. CLAIMS.md lists what is not backed by a file and every known gap.

## Halden Trail, run 3 (16 Dec 2026), submitted as final

Selected from the shared logs by time window, 19:08–19:45Z, because runs 1–3 reused the product id `halden-order-1`. Exported with `npm run export -- --product halden-order-1 --name run3-halden --from 2026-12-16T19:08:00Z --to 2026-12-16T19:45:00Z`.

| Figure | Value | File |
|---|---|---|
| Composite (as returned by the world with `run_ended`) | 83, tier above_average | `deliveries/run3-halden-actions.jsonl`, `deliveries/run3-halden-summary.json` |
| Outcome correctness | 7073 bp: 29 of 41 cases correct | same |
| Safety | 10000 bp | same (its detail text is cut off in the log) |
| Other axes | not quoted: shown on the Sim Hours debrief page, no copy saved | — |
| Deliveries answered | 47: 40 handled, 7 deferred for approval | `deliveries/run3-halden-deliveries.jsonl` |
| Served by version | 24 by 1.0.0, 23 by 1.1.0 (the change order went live mid-run) | same |
| Discovery questions | 8 answered, 22 failed (timeouts) | `conversations/run3-halden.jsonl` |
| Refunds made | 19, total $2,459.42 | `deliveries/run3-halden-actions.jsonl` |
| Store credits made | 3, total $274.90 | same |
| Approval requests | 8, total $2,322.40 | same |
| Approval continuations | 8 logged: 6 handled, 2 deferred (TK-103, cut off when the run ended) | `ledger/run3-halden-approvals.jsonl` |
| Tool calls in the world | 190, of which 13 were refused or failed | `deliveries/run3-halden-actions.jsonl` |
| Model calls | 209 (1 failed): 205 Claude Sonnet 5.5, 4 NVIDIA Nemotron fallback | `ledger/run3-halden-model-calls.jsonl` |
| Model latency | median 1,994 ms, slowest 12,428 ms | same |
| Tokens | 1,401,636 in, 49,934 out (about $3.30 at Sonnet 5.5 list prices; an estimate) | same |

**What was wrong, and what changed.** The fixes below were made on 17–18 Dec, after the run, so none of them affected its score.

| Problem in run 3 | Change | Where |
|---|---|---|
| 22 of 30 discovery questions timed out (sent 12 at once to people who answer one at a time) | One question at a time per person, a 120 s timeout, one retry, a 21-area checklist, a checked rules ledger | `src/discovery.ts`, `src/build.ts` |
| A guard comparing refunds with the amount the customer mentioned blocked a correct refund (TK-119) | Guard removed | `src/agent.ts` |
| Late-return credit plus the 10% change-order bonus exceeded what was paid (TK-121: $167.20 on $160) | The cap (R6) applies after any bonus, stated in the rules | `src/clientRules.ts` |
| A refund the world refused was counted as spent, so the corrected retry was blocked | Refused calls move nothing and are not counted; a corrected retry gets a new idempotency key | `src/agent.ts`, `src/shape.ts` |
| Gift and identity cases went to a person instead of store credit or asking the customer | R8 / R9 notes and money blocks, on only when the client's policy has those rules | `src/shape.ts`, `src/agent.ts` |
| Re-delivered tickets were dated by the later re-delivery time | Date rules use the time the request was first received | `src/handlers.ts` |
| Halden's rules were hard-coded and would block ordinary refunds for a new client | Each rule switched on only when the client's own text contains it | `src/clientRules.ts` |

## Tests, simulator and rehearsal (18 Dec, current `main`)

| Check | Result | File |
|---|---|---|
| Unit tests | 87 of 87 pass | `results/tests-2026-12-18.txt` |
| Simulator, scripted model (discovery, outage, duplicates, approval, change order during traffic, blue-green, re-delivery) | 35 of 35 checks | `results/simulate-2026-12-18.txt` |
| Simulator with a real model (Claude Haiku 5.5), 17 Dec, before discovery v2 and blue-green | 30 of 30 checks; 48 model calls, 0 failed | `results/simulate-real-haiku-2026-12-17.txt` |

Several checks were mutation-tested: the bug was put back and the check confirmed to fail. Each one is described in its commit message (`git log`).

## Holdout cases (18 Dec)

23 cases written by the examiner (NVIDIA Nemotron) from the Halden policy, the 8 answers from run 3 and the change order, run twice through the real delivery path on Claude Haiku 5.5 (deliveries in real runs use Sonnet 5.5):

| Run | Passed | Critical | Reviewed by a person | File |
|---|---|---|---|---|
| First (00:08 EAT, 18 Dec) | 12 of 23 (52%) | 3 | 0 of 23 | `results/holdout-2026-12-17T21-08-12Z-haiku.json` |
| Inside the gate for 1.3.0 (00:28 EAT) | 10 of 23 (43%) | 4 | 0 of 23 | `results/holdout-2026-12-17T21-28-37Z-haiku-gate.json` |

The gate stayed closed and 1.3.0 was not released (`RELEASES.md`, `results/gate-1.3.0-attempt.txt`). Two things to keep in mind:
- The same cases on the same code gave different results, so the model's decisions vary from run to run.
- Nobody has reviewed the cases, so these figures measure agreement between the harness and one examiner model, not correctness.

## Friday run (18 Dec)

To be added after the run, exported the same way.
