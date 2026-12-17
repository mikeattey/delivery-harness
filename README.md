# Delivery harness (TRP2 Week 2)

A harness for Sim Hours' Factory contract v1. It takes a client's order over the Relay transport, finds out how the client works by asking their people, serves the client's deliveries (support tickets) inside their deadlines, and takes change orders while live, switching versions blue-green. A model answers each delivery; money, approvals, repeats, identity and versions are enforced in code.

- **DESIGN.md:** how it works and why.
- **RESULTS.md:** what it scored and what the checks show, each figure with its file.
- **CLAIMS.md:** what I claim, the evidence, and every known gap.
- **RELEASES.md:** release attempts through the gate.

## Run

    cp .env.example .env   # add the relay key and model providers; never commit .env
    npm start              # connect to the Sim Hours relay and serve
    npm test               # unit tests
    npm run simulate       # the whole Sim Hours flow against a local stand-in (no run used, no network)
    npm run simulate:real  # the same with the real model from .env
    npm run probe          # check each model provider: key, tool call, tool-result round-trip

Checks, gate and evidence:

    npm run examine -- --policy halden --people <conversation.jsonl> --n 10   # examiner writes holdout cases into ../holdouts
    npm run holdout [-- --model claude-haiku-5-5]                             # run the holdout cases through the real delivery path
    npm run gate -- --version 1.4.0                                           # type check + tests + simulator + holdouts; records the attempt
    npm run export -- --product <id> --name <run> --from <iso> --to <iso>     # copy a run's evidence into the folders below

## Repo map

| Path | What it is |
|---|---|
| `src/relay.ts`, `src/handlers.ts` | Front door: relay loop, contract tools, webhooks, exactly-once, deadlines |
| `src/agent.ts` | Serving one delivery: context, pre-reads, model tool loop, guards in code |
| `src/clientRules.ts` | Rules read from the client's own text, on only when present |
| `src/discovery.ts`, `src/build.ts` | Discovery and the rules ledger; change orders (blue-green) |
| `src/store.ts` | SQLite: orders, deliveries, approvals, versions |
| `src/holdout/` | Examiner, holdout runner, judge, gate |
| `src/sim/` | The Sim Hours stand-in used by the simulator and the holdouts |
| `src/export.ts` | Evidence export |
| `conversations/` | What the client's people were asked and said, per run |
| `deliveries/` | Each delivery and each action in the client's world, per run, with a computed summary |
| `ledger/` | Each model call, approval continuation and version switch, per run |
| `results/` | Test, simulator, rehearsal, holdout and gate outputs |
| `releases/` | One record per gate attempt |

Holdout cases live outside this repo in `../holdouts`, so the builder does not read them.

## Git flow

- `main` always works: type check and tests pass.
- Work on `feature/<name>` or `fix/<name>` from `main`, merge with `git merge --no-ff`, then delete the branch.
- Never commit `.env`, `data/` or `logs/`; evidence is copied out of them, redacted, with `npm run export`.
