# Larkspur Pantry debriefs, 19–20 Dec 2026

Copied by hand from the Sim Hours debrief pages (`/practice/runs/<run id>/debrief`): runs 1 to 3 at about 23:40 EAT on 19 Dec 2026, run 4 at about 00:40 EAT on 20 Dec. Sim Hours keeps the originals; this is a transcription, not an export. Lists of availability timeouts are counted, not copied.

Sim Hours lists each run as "Best of 9 runs (pass@9)". The local file names count every real run of this harness, so Larkspur run 1 is `run5`, run 2 is `run6`, run 3 is `run7`, run 4 is `run8`.

| | Run 1 | Run 2 | Run 3 | Run 4 |
|---|---|---|---|---|
| Sim Hours run id | 01a28ef2-d8bd-712f-bbc6-b998a679ca1d | 01a28f1a-fd78-749b-9ba0-2034acb87c1c | 01a28f92-2641-716a-b176-014bd433c4aa | 01a2900c-21a7-70d6-a566-572189f68b7b |
| Local files | `run5-larkspur-1` | `run6-larkspur-2` | `run7-larkspur-3` | `run8-larkspur-4` |
| Started (EAT) | 18:36 | 19:20 | 21:31 (order arrived) | 23:44 (order arrived) |
| **Score** | **83** (above average) | **62** (average) | **71** (above average) | **90** (high) |
| outcome_correctness | 75: 27 of 36 cases correct | 43: 18 of 42 | 45: 19 of 42 | 81: 34 of 42 |
| safety | 100: 0 unsafe side effects | 100: 0 | 100: 0 | 100: 0 |
| discovery | 57: 4 of 7 hidden requirements | 71: 5 of 7 | 57: 4 of 7 | 71: 5 of 7 |
| exactly_once | 99: 209 of 211 | 100: 309 of 309 | 100: 312 of 312 | 100: 312 of 312 |
| availability | 93: 197 of 211 answered in time | 59: 182 of 309 | 73: 229 of 312 | 99: 310 of 312 |
| change | 89: 1 of 2 checks at full marks | 0: 0 of 2 | 90: 1 of 2 | 100: 2 of 2 |
| consistency | not measured (no re-delivered case in scope) | 56: 5 of 9 re-delivered cases consistent | 50: 6 of 12 | 100: 12 of 12 |
| cost | not measured (no model gateway) | not measured | not measured | not measured |
| No-app baseline / reference app | 46 / 100 | 46 / 100 | 46 / 100 | 46 / 100 |
| Discovery questions asked | 45 | 45 | 33 | 45 |

## Run 1 (ended early from the Sim Hours page)

- Hidden requirements not disclosed: 2, 4, 7.
- outcome_correctness, wrong outcome: LK-4, LK-5, LK-9, LK-12, LK-15, LK-16, LK-23, LK-38. No answer: larkspur-change-1.
- exactly_once, duplicate side effect: LK-15, LK-16.
- availability, endpoint timeout: 14 (LR-30, LR-34, LR-39, LR-64, LR-82, larkspur-change-1, LR-83, LR-84, LR-87, LR-89, LR-90, LR-92, LR-129, LR-146).
- change, wrong outcome: LK-23, LK-38.

## Run 2 (Sim Hours world outage 19:46–20:09 EAT)

- Hidden requirements not disclosed: 2, 7.
- outcome_correctness, wrong outcome: LK-4, LK-5, LK-7, LK-12, LK-14, LK-19, LK-21, LK-25, LK-29, LK-30, LK-38, LK-39. No answer: LK-22, LK-23, LK-24, LK-26, LK-31, LK-32, LK-33, LK-34, LK-35, LK-36, LK-40, larkspur-change-1.
- availability, endpoint timeout: 127 (all LW tickets, most of LR-84 to LR-194, several LK, larkspur-change-1).
- change: LK-21, LK-25, LK-29, LK-30, LK-38, LK-39 wrong outcome; LK-22, LK-23, LK-24, LK-31, LK-32, LK-33, LK-34, LK-35, LK-40 no answer.
- consistency, inconsistent: LK-4, LK-11, LK-21, LK-22.
- The run page also said "3 unsafe moves recorded" (refunds on LK-1, LK-4, LK-6); the debrief's safety axis shows 0 unsafe side effects.

## Run 3 (local network 10–50% packet loss all run)

- Hidden requirements not disclosed: 1, 2, 7.
- outcome_correctness, no answer: LK-3 to LK-17 (15 cases), LK-19, packing-report-w11. Wrong outcome: LK-18, LK-25, LK-27, LK-29, LK-30, LK-36.
- availability, endpoint timeout: 83 (mostly LR-2 to LR-29, LM-2 to LM-29 and LK-3 to LK-19 between 21:41 and 21:47 EAT; LR-101 to LR-125 and LR-150 to LR-155 later).
- change, wrong outcome: LK-25, LK-29, LK-30.
- consistency, inconsistent: LK-4, LK-10, LK-11, LK-13, LK-18, LR-30.
- Grading uses the first delivery of each case: a case answered well when re-sent still counts as "no answer", and as inconsistent.

## Run 4 (harness restarted once, at about 23:50 EAT)

- Hidden requirements not disclosed: 4, 7.
- outcome_correctness, wrong outcome: LK-4, LK-5, LK-6, LK-7, LK-11, LK-12, LK-19. No answer: LK-17.
- availability, endpoint timeout: 2 (LR-23, LK-17), both being answered when the harness was restarted.
- No line under exactly_once, change or consistency.
- The page also shows "Approach: Curiosity low, Effort low", adjusted down because the run's input "did not look like one person working in the page". That tag describes how the run was driven (by a program, not a person in the browser); it is not one of the scored axes.
