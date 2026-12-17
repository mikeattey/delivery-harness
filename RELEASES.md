# Releases

Every attempt to release the harness, newest last. A version is released only when every step passes: type check, unit tests, simulator, and the holdout cases written by the examiner (`npm run gate`, see DESIGN.md).

These are harness releases. The versions of a client's product inside a run (1.0.0 from the build, 1.1.0 after the first change order, and so on) are switched blue-green during the run and logged per run in `ledger/<run>-versions.jsonl`. Run 3 predates blue-green; its deliveries show `served_by_version` in `deliveries/run3-halden-deliveries.jsonl`.

Before the gate existed (until 18 Dec) there were no release records; the history is the merge commits on `main`.

| Version | When (UTC) | Commit | Released | Holdouts passed | Critical | Record |
|---|---|---|---|---|---|---|
| 1.3.0 | 2026-12-17 21:29 | 5be8537 | no | 10/23 | 4 | releases/1.3.0-2026-12-17T21-29-36-048Z.json |
