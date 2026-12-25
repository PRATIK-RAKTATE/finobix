# Free AI models

**Date:** 25 December 2026
**Status:** built, locked. No free model has been tested yet, so the switch cannot be turned on.

## Decision

One switch on the AI activity page (admins only) runs every AI call on free models. The plan is in `docs/plans/free_ai_usage_plan.md`.

- A free model gets user data only after it passes the accuracy test. That is the `passed` flag in `apps/server/src/shared/free-ai.ts`.
- Every free request also tells the provider: price zero, no data kept, no data collected. The provider refuses it otherwise.
- Free mode never falls back to a paid model. When no free model can answer, the work waits.
- Images and scanned statements wait in free mode: no free model that keeps no data can read them.
- Customers do not see model names.

## Why it is locked

The accuracy test needs a working OpenRouter key. The one in the local `.env` was refused (401) on 25 Dec 2026, and the owner chose to build without the test.

## Unlocking it

1. From `apps/server`: `node --env-file=../../.env --import ./register-tsx.mjs scripts/test-free-models.ts`. It uses made-up data only, about 125 free requests and a few cents of paid calls, and takes about 7 minutes.
2. Paste the table below.
3. Set `passed: true` for each model that passes **every** row of its job, then deploy. The switch unlocks when sorting (`decision`) and reading (`text`) each have a passed model.
4. Not covered by the script: whether free models still answer when the key's paid limit is spent. Check it once with such a key.

To pass: sorting and bill checks 95%, payment amount, date and debit/credit 98%, statement totals always add up.

## Results

None yet.
