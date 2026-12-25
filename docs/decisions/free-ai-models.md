# Free AI models

**Date:** 25 December 2026
**Status:** built and usable. The models have not been tested for accuracy.

## Decision

One switch on the AI activity page (admins only) runs every AI call on free models. The plan is in `docs/plans/free_ai_usage_plan.md`.

- The owner decided on 25 Dec 2026 that admins can turn it on before the accuracy test. The page says which models are untested (`tested` in `apps/server/src/shared/free-ai.ts`).
- Every free request also tells the provider: price zero, no data kept, no data collected. The provider refuses it otherwise.
- Free mode never falls back to a paid model. When no free model can answer, the work waits.
- Images and scanned statements wait in free mode: no free model that keeps no data can read them.
- Customers do not see model names.

## Testing accuracy

Needs a working OpenRouter key; the one in the local `.env` was refused (401) on 25 Dec 2026.

1. From `apps/server`: `node --env-file=../../.env --import ./register-tsx.mjs scripts/test-free-models.ts`. It uses made-up data only, about 125 free requests and a few cents of paid calls, and takes about 7 minutes.
2. Paste the table below.
3. Set `tested: true` for each model that passes every row of its job. Remove models that fail.
4. Not covered by the script: whether free models still answer when the key's paid limit is spent.

To pass: sorting and bill checks 95%, payment amount, date and debit/credit 98%, statement totals always add up.

## Results

None yet.
