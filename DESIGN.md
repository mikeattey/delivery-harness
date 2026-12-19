# Design

A harness for Sim Hours' Factory contract v1. It takes a client's order, finds out how the client works, serves the client's deliveries (support tickets) inside their deadlines, and takes change orders while live. A model answers each delivery directly; everything that must not go wrong (money, approvals, repeats, identity, versions) is enforced in code around the model.

## Shape

```mermaid
flowchart LR
  SH[Sim Hours] -- relay inbox --> R[relay.ts]
  R --> H[handlers.ts: describe, submit_order, order_status, deliver, webhooks]
  H -- new order --> B[build.ts: discovery]
  H -- change order --> BG[build.ts: blue-green]
  H -- deliver --> A[agent.ts: model + guards]
  B --> D[discovery.ts: questions, rules ledger]
  A --> CR[clientRules.ts]
  A --> W[(client's world: helpdesk, payments, teamchat, policy)]
  BG --> V[(store.ts: versions)]
  A --> V
  EX[holdout/examine.ts: examiner model] --> HO[(../holdouts, outside the repo)]
  HO --> G[holdout/gate.ts: tests + simulator + holdouts]
```

## Front door (`src/relay.ts`, `src/handlers.ts`)

- **Transport.** The harness connects out to the Sim Hours relay and loops on `inbox_next` / `ack` / `reply`, so it needs no public address.
- **Deadlines.**
  - `submit_order` (10 s) registers the order and answers at once; discovery runs in the background.
  - `deliver` has 120 s; the harness keeps a 4 s margin.
  - Approval webhooks (10 s) are acknowledged at once, and the approved case is finished in the background.
- **Exactly once.**
  - A repeated `request_id` returns the stored first answer.
  - A retry that arrives while the first is running joins it.
  - Deliveries about the same ticket run one after another, behind a lock.
  - Every mutating world call carries an idempotency key built from the business entity (scope + tool + order), not the request id. A re-delivery under a new `request_id` therefore replays the world's first result instead of paying again.
  - After the world refuses a call (nothing moved), the next attempt gets a new key. The attempt number is stored.
- **Re-deliveries** arrive with a later `virtual_now`. Date rules use the time the request was first received.
- **A slow or busy world** (`src/world.ts`, added after run 4).
  - Connecting and every world call are retried when the world is busy (503 "server is busy"), answers 502–504, or cannot be reached, with waits of 1, 2, 4 and 6 s.
  - A lost answer (connection dropped mid-call) is retried only for read tools. A write may already have happened, and replies and notes carry no idempotency key.
  - During a delivery, no world call waits past the delivery's deadline, and no retry starts without 3 s to spare. The reply is always sent on time, even if it is a rejection.
  - A change order that fails (for example, its first connection was refused) is tried again after 15 s and 45 s. If Sim Hours resends an order whose first try failed, it runs again.

## Serving a delivery (`src/agent.ts`)

1. **Pin the version** live at that moment (see blue-green) for the whole delivery.
2. **Build the context:**
   - the client's policy pages (read once per version and cached);
   - the confirmed rules from discovery;
   - the change orders of the pinned version;
   - the rule lines for the rules this client actually has (`src/clientRules.ts`).
3. **Read in code, retried on outages,** and pass to the model as tool results: the ticket, the order and the customer's recent returns. Customer text therefore reaches the model only as data, and the model needs fewer steps.
4. **Add harness notes** where code can decide a fact better than the model, for example "this customer has 3 earlier returns; the hand-off rule needs more than 3". Each note appears only when the client has that rule.
5. **Tool loop:** at most 14 model steps and 6 money calls. Guards in code:
   - **Approval limit.** A running total per delivery may not exceed the limit. The limit comes from what people said and from change orders (a model must quote it and code checks the quote is really there), else from the policy page. After an approval the approved amount may move; after a rejection, nothing.
   - **Identity and gifts.** If the client has these rules: no refund to a gift recipient (store credit instead), and no money for a requester who is not the order's customer (ask, and wait on the customer).
   - **Label fee.** If the client has one: an ordinary refund must account for it, or the reason must say it is the client's own error.
   - **Refusals.** A call the world refused counts as no money moved, and the delivery is not reported as handled if a money action failed.
6. **Answer:** handled, deferred (waiting for approval) or rejected, with `served_by_version`.

**Models.** The model is any OpenAI-compatible provider, tried in order. Run 3 used Claude Sonnet 5.5 first and NVIDIA Nemotron as fallback; a provider that fails is skipped for a while. Every call is logged with provider, latency and tokens. Larkspur run 1 ran the Anthropic account out of credit mid-run, so `src/llm.ts` now treats a 402 or a "credit balance is too low" answer as out of credit and drops that provider for an hour. A provider can carry prices and a weekly budget (`LLM_n_PRICE_IN`, `LLM_n_PRICE_OUT`, `LLM_n_BUDGET_USD`); each ledger line records an estimated `cost_usd`, and once the week's total reaches the budget the provider is skipped. For Claude through OpenRouter the system prompt is marked cacheable, and temperature is left out because Claude Haiku 5.5 rejects a non-default value.

## Client rules (`src/clientRules.ts`)

Rules seen at Halden (label fee R5, cap R6, gifts R8, identification R9, approval R10, hand-off on returns R11) are not assumed for other clients. Each is switched on only when the client's own policy, people or change orders contain it. The amounts, day windows and clause names come from that text, and a change order can waive a fee.

## Discovery (`src/discovery.ts`, `src/build.ts`)

1. **The people's own suggested questions.**
2. **A checklist of 21 requirement areas,** one short question each, sent to the best-placed person by role. Examples: window, fees, cap, gifts, identification, hand-off, approval, duplicates, errors, statuses, "never".
3. **Two rounds of model-written follow-ups,** kept only if they are one short question. Answers that repeat a person's stock reply are flagged so the follow-up asks differently.

Questions go one at a time per person (people in parallel), with a 120 s timeout and one retry, up to 56 of the 60 allowed, within 12 minutes.

**The rules ledger.** A model writes the answers down as rules, each with a quote. Code keeps a rule as *confirmed* only if the quote is word for word what that person said. Confirmed rules go to the delivery prompt and to `src/clientRules.ts`. The ledger is saved as `data/rules/<order>.json` and `.md`.

## Change orders: blue-green (`src/build.ts`, `src/store.ts`)

A version is the build plus the change orders in force; no code is regenerated. On a change order:

1. Make a green version next to the live (blue) one.
2. Check green against the world:
   - the change text is present;
   - the live services are reachable with the app token;
   - policy, notes and rules build;
   - the approval limit is read for blue and green.

   The checks are retried twice, so a short outage does not block a change. If they still fail, blue stays live and the change is not reported.
3. Switch traffic in one database transaction. Deliveries already running on blue finish on blue; every delivery that starts afterwards gets green.
4. Call `report_change_live` with the new version. The log records which version was live at that moment; it must be green.
5. Log blue draining to zero deliveries in flight. The running harness writes these steps to `logs/versions.jsonl`, and `npm run export` copies them into `ledger/<run>-versions.jsonl`.

## Checks and gate (`src/holdout/`)

- **Examiner** (`npm run examine`): a model from another family than the delivery model (NVIDIA Nemotron, against Claude) writes end-to-end cases from what the client wrote and said: the ticket, the order facts and the outcome the rules require. It never sees this repo. Cases that fail validation are dropped, never fixed.
- **Holdouts** live in `../holdouts`, a separate git repo. `npm run holdout` runs each case through the real `deliver()` in its own simulated shop and judges it from world state: amount refunded or credited, approval requested, ticket status. Money the expected outcome forbids is a critical failure. Only case ids and failed check names are printed.
- **Gate** (`npm run gate -- --version X.Y.Z`): type check, unit tests, simulator and holdouts must all pass (at least 90% of holdouts, none critical). Every attempt is recorded in `releases/` and `RELEASES.md`.

## Simulator (`src/sim/`, `npm run simulate`)

A local stand-in for Sim Hours, modelled on the real world's responses from 16 Dec: envelope shapes, tool names and arguments, `run_ended`, help-desk 503s, idempotent replays and refusals. Its people answer one question at a time, give stock answers to long questions and hold hidden rules.

It plays the whole flow against the real harness code: contract checks, discovery, a shift with an outage, duplicates, an approval with a duplicate webhook, a change order during traffic with blue-green, re-delivery under new request ids, and a closed run. With `simulate:real` it uses the real model.

## Evidence (`src/export.ts`)

`npm run export` copies one run from `data/` and `logs/` (not committed) into `conversations/`, `deliveries/` and `ledger/`, through the relay's `redact()`. It also writes a summary whose figures are computed from those files; RESULTS.md quotes them.

## Choices and their costs

- **Model answers directly** instead of generating a product. This was quick to make reliable, but there are no product repos and no build to show. CLAIMS.md says so.
- **Guards in code** rather than prompt rules for anything about money. That is safer, but each guard is a rule someone wrote. Run 3 showed a wrong guard costs a correct refund (TK-119), and that is why client rules are now read from the client's text.
- **Simulator first.** It is cheap and repeatable, but it is my model of the world. The real order record's field names were never logged.
