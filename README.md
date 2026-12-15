# Delivery harness (TRP2 Week 2)

Front door for the Sim Hours Factory contract v1, over the Relay transport.

## Run

    cp .env.example .env   # add SIMHOURS_RELAY_KEY (never commit .env)
    npm start
    npm test

## Git flow

- `main` is always working: typecheck and tests pass.
- Work on a branch named `feature/<short-name>` (or `fix/<short-name>`), cut from `main`.
- Merge into `main` with `git merge --no-ff` so each feature shows as one unit, then delete the branch.
- Never commit `.env`, `data/` or `logs/`.
