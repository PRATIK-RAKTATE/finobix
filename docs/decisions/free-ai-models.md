# Free AI models

**Date:** 25 December 2026
**Status:** built and usable. The models have not been tested for accuracy.

## Decision

One switch on the AI activity page (admins only) runs every AI call on free models. The plan is in `docs/plans/free_ai_usage_plan.md`.

- The owner decided on 25 Dec 2026 that admins can turn it on before the accuracy test. The page says which models are untested (`tested` in `apps/server/src/shared/free-ai.ts`).
- Every free request also tells the provider: price zero, no data kept, no data collected. The provider refuses it otherwise.
- Free mode never falls back to a paid model. When no free model can answer, the work waits.
- `openrouter/free` (the provider's random free router) is not used. On 27 Dec 2026 GLM 5.3 was the only free chat model that keeps no data and supports our answer format, so with our privacy rules the router has nothing else to pick; without them, bank mail would go to models that may keep it.
- Payments are read by the Perplexity deciders first, then GLM (27 Dec 2026). GLM alone answered "busy" (429) almost every time in production. Deciders write no summary, so those mails have none.
- The Perplexity deciders accept only yes/no, choice, score and text questions; a number or date question fails the whole request with a 400. Amounts and dates are asked as quoted text and worked out in `apps/server/src/shared/quoted-text.ts`. Text that is not in the message, or an unclear amount, counts as no answer.
- A busy model is left alone for 10 seconds, then twice as long after each further failure, up to 2 minutes. The model that answered most often lately is asked first. AI activity shows "Busy, will retry" when every model was busy.
- Statements still have only GLM: the deciders cannot return a table of rows. They wait while it is busy.
- Images and scanned statements wait in free mode: no free model that keeps no data can read them.
- Customers do not see model names.

## Testing accuracy

Needs a working OpenRouter key; the one in the local `.env` was refused (401) on 25 Dec 2026.

1. From `apps/server`: `node --env-file=../../.env --import ./register-tsx.mjs scripts/test-free-models.ts`. It uses made-up data only, about 185 free requests and a few cents of paid calls, and takes about 10 minutes.
2. Paste the table below.
3. Set `tested: true` for each model that passes every row of its job. Remove models that fail.
4. Not covered by the script: whether free models still answer when the key's paid limit is spent.

To pass: sorting and bill checks 95%, payment amount, date and debit/credit 98%, statement totals always add up.

## Results

None yet.
