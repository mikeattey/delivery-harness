# Delivery harness (TRP2 Week 2)

Front door for the Sim Hours Factory contract v1, over the Relay transport.

## Run

    cp .env.example .env   # add SIMHOURS_RELAY_KEY (never commit .env)
    npm start
    npm test
    npm run probe      # check each model provider: key, tool call, tool-result round-trip
    npm run simulate   # rehearse the whole Sim Hours factory flow locally (no run used, no network)
    npm run simulate:real   # same rehearsal but with the real model from .env (fake shop, uses free-tier requests)

## Git flow

- `main` is always working: typecheck and tests pass.
- Work on a branch named `feature/<short-name>` (or `fix/<short-name>`), cut from `main`.
- Merge into `main` with `git merge --no-ff` so each feature shows as one unit, then delete the branch.
- Never commit `.env`, `data/` or `logs/`.

## Simulator

`npm run simulate` plays Sim Hours against the real harness code: relay, people, help desk, payments,
approvals, an outage, duplicates, a change order during traffic and re-delivery under new request_ids.
The model is a scripted stand-in, so it tests plumbing and guards, not decision quality.
Checks were mutation-tested: reverting the idempotency fix or disabling the approval guard makes it fail.
