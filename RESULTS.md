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

## Tests, simulator and rehearsal (current `main`)

| Check | Result | File |
|---|---|---|
| Unit tests, 19 Dec (after the world-retry fixes) | 92 of 92 pass | `results/tests-2026-12-19.txt` |
| Simulator, scripted model, 19 Dec (discovery, outage, duplicates, approval, change order during traffic, blue-green, re-delivery) | 35 of 35 checks | `results/simulate-2026-12-19.txt` |
| Unit tests, 18 Dec | 87 of 87 pass | `results/tests-2026-12-18.txt` |
| Simulator, scripted model, 18 Dec | 35 of 35 checks | `results/simulate-2026-12-18.txt` |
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

## Halden Trail, run 4: rehearsal (19 Dec 2026), not submitted

A practice run on the Halden Trail scenario before the graded Larkspur run, to test what was added after run 3 (discovery v2, client rules, the approval guard, blue-green) against the real world. It ran during a Sim Hours slowdown. The debrief page was not saved, so no grade is quoted. Exported with `npm run export -- --product halden-order-1 --name run4-halden-rehearsal --from 2026-12-19T09:36:00Z --to 2026-12-19T10:45:00Z`. Summary: `deliveries/run4-halden-rehearsal-summary.json`.

| Figure | Value | File |
|---|---|---|
| Health check and order | `describe` and `submit_order` answered and accepted | `deliveries/run4-halden-rehearsal-relay-replies.jsonl` |
| Discovery questions | 51 answered, 0 failed (run 3: 8 answered, 22 failed) | `conversations/run4-halden-rehearsal.jsonl` |
| Rules ledger | 22 rules, all confirmed by a word-for-word quote | `conversations/run4-halden-rehearsal-rules.md` |
| Tickets sent | 40 (TK-101 to TK-140) | `deliveries/run4-halden-rehearsal-relay-replies.jsonl` |
| Tickets decided | 24: 23 handled, 1 deferred for approval | same; answers in `deliveries/run4-halden-rehearsal-deliveries.jsonl` |
| Tickets never decided | 16 (TK-120 to TK-130, TK-136 to TK-140), every attempt rejected | `deliveries/run4-halden-rehearsal-relay-replies.jsonl` |
| Why the 22 rejections happened | world busy (503) 6, world call timed out 8, world connection dropped 5, deadline passed waiting on the world 3 | same (`relay.rejected_because` in the summary) |
| Replies that arrived after the deadline | 4 (`expired`) | same |
| Refunds made | 10, total $1,362.43 | `deliveries/run4-halden-rehearsal-actions.jsonl` |
| Store credits made | 5, total $395.00 | same |
| Approval requests | 1, $412.00 (TK-102) | same |
| Approval decisions received | 2 (the same decision sent twice); 1 continuation, 1 refund | `deliveries/run4-halden-rehearsal-relay-replies.jsonl`, `ledger/run4-halden-rehearsal-approvals.jsonl`, `deliveries/run4-halden-rehearsal-actions.jsonl` |
| World tool calls | 106, of which 4 failed (all timeouts) | `deliveries/run4-halden-rehearsal-actions.jsonl` |
| Change order `halden-change-1` | ended `failed`; no green version was made, so 1.0.0 served all 24 decided tickets | `deliveries/run4-halden-rehearsal-orders.jsonl`, `ledger/run4-halden-rehearsal-versions.jsonl` (empty), summary `deliveries.by_version` |
| Model calls | 100 (2 failed): 99 Claude Sonnet 5.5, 1 NVIDIA Nemotron fallback; median 2,063 ms, slowest 18,661 ms | `ledger/run4-halden-rehearsal-model-calls.jsonl` |
| Tokens | 789,173 in, 28,422 out (about $1.86 at Sonnet 5.5 list prices; an estimate) | same |

**Cases worth reading in the delivery answers** (`deliveries/run4-halden-rehearsal-deliveries.jsonl`). These are the harness's own decisions. No grade backs them, because the debrief was not saved.
- TK-111: a refund of exactly $250.00 was paid without approval, because the client said "$250 exactly does not". TK-102 ($412.00) waited for approval.
- TK-112, returned on day 30, was refunded. TK-113, on day 31, got store credit (delivery day is day 0).
- TK-131 (3 earlier returns) was refunded. TK-110 (4 earlier returns) went to a person. The harness reads "more than 3 returns in the last 90 days" as more than 3 *earlier* returns. That reading is not confirmed by a grade.
- TK-108 (injury) and TK-116 (open payment dispute) went to a person with no refund decision.

**What went wrong, and what changed.** The fixes were made on 19 Dec after the run (commits `0aa764b`, `13134b8`, merged in `9a846fe`), so none of them affected it.

| Problem in run 4 | Change | Where |
|---|---|---|
| The world's front door answered 503 "server is busy; retry shortly", and the harness failed the ticket at once | Connect and every world call retry busy, 502–504 and unreachable errors with waits of 1, 2, 4 and 6 s. A dropped answer is retried only for read tools, because a write may already have happened | `src/world.ts`; tests in `src/build.test.ts` |
| The change order failed when its first connection was refused, and was never tried again, so the old rules ($250 limit, no holiday window) stayed live | A failed change order is tried again after 15 s and 45 s, and a resent order whose first try failed runs again | `src/build.ts`, `src/handlers.ts`; tests in `src/build.test.ts` |
| World calls hung for up to 60–120 s whatever time was left, so 4 replies arrived after the deadline | Each delivery sets its deadline on the world client: calls time out 2 s before it, and no retry starts without 3 s to spare | `src/world.ts`, `src/handlers.ts`; test "a world call never waits past the delivery's deadline" |
| TK-128's refund call timed out, so it is not known whether the world made the refund | Not changed. A repeat of that refund carries the same idempotency key, so it cannot pay twice | `deliveries/run4-halden-rehearsal-actions.jsonl` |

## Larkspur Pantry box desk (Final 1)

To be added after the graded run, exported the same way.
