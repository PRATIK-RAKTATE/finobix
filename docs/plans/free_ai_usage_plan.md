# Free AI usage: one switch that runs every AI operation on free models

Status: **built and locked**, 25 Dec 2026. Step 0 (the accuracy test) has not run, so the switch cannot be turned on yet. See `docs/decisions/free-ai-models.md`.

Owner request: Brainer gets its own "models" that choose the best free model for each job and move to the next one when it fails. A button on the AI activity page switches the whole app to free models.

## Result we want

- An admin clicks **Switch to free models** on AI activity. From the next call on, every AI operation uses free models only.
- In free mode Finobix **never** sends a paid request, not even as a fallback. If no free model can do the job, the item waits.
- User data only goes to free models that do not store it or train on it.
- Switching back restores the paid models exactly as they were.

## What exists today

| Piece | Where | What it means for this plan |
| --- | --- | --- |
| Paid routes | `apps/server/src/shared/ai-routes.ts` | Haiku 5.5, then GPT-6 Luna, for `decisions` and `vision`, low and medium. `text.high` has a route but no caller |
| Fallback loop | `brainer/inference.ts` `route()` | Already tries up to 5 models in order, with a circuit breaker per model |
| `freeOnly` flag | `brainer/inference.ts` `start()` | Exists, but uses only the **first** `:free` model on the route, with no fallback, and no app code sends it |
| Decision models | `brainer/provider.ts` | Only recognises the old `/alpha/decisions` path. The provider now lists these models under `/api/v1/decisions`, so Brainer cannot use them |
| Privacy options | `brainer/provider.ts` `payload()` | None are sent. Route parameters allow only temperature, top_p, max_tokens and seed |
| Speed limit | `shared/ai-rate.ts` | Fixed when the server starts (600 a minute by default). Free models allow 20 |
| Admin switch pattern | `finance/ai-settings.service.ts` `setAiCategorization` | Saved setting with history. The new switch follows it |

`AGENTS.md` says not to edit `src/brainer`. This feature needs small edits there, and the owner asked for it in Brainer, so the rule gets a written exception (step 1).

## The three Brainer models

These are names inside Brainer, not models we train. Each one is a ranked list of real free models.

| Brainer model | Used for | Starting list, best first (to be confirmed by the step 0 test) |
| --- | --- | --- |
| `brainer/free-decision` | Sorting mail, checking a bill against a charge | `perplexity/pplx-decider-v1.3:free` → `perplexity/pplx-decider-flash-v1.3:free` → `z-ai/glm-5.3:free` |
| `brainer/free-text` | Reading payment details from mail and SMS, reading statement text | `z-ai/glm-5.3:free`. The two deciders are candidates for single payments, because the decisions API can also return text, numbers and dates |
| `brainer/free-vision` | Screenshots, scanned bills, scanned statements | The two deciders are candidates for a single bill or screenshot. **Nothing confirmed for scanned statements** |

All three starting models were on the provider's zero-data-retention list on 25 Dec 2026.

### Free models left out for now

Free, but not on the zero-retention list that day:

- `prime-intellect/intellect-4:free`, `liquid/lfm-3-1.7b:free`: text, support our answer format.
- `particle-ai/particle-1:free`, `nvidia/nemotron-3.5-super-vl:free`: text and images, support our answer format.

`openrouter/free` is also left out: it picks a free model **at random**, so we could not control quality.

## How a model is chosen

1. **Allowed:** price is zero for every field, it is on the zero-retention list, it supports the input (text or image) and it passed our test. Checked again before each call.
2. **Ranked:** by test score for that job. Ties go to the faster model.
3. **Moved down:** when under 90% of its last 20 answers were usable, or its circuit breaker is open.
4. **Next model:** on timeout, rate limit, provider error, "not supported", or an answer that does not fit our format.
5. **None left:** the item goes back to waiting. No paid call.

The catalogue is refreshed once a day. A model that disappears or gets a price is removed at once. A **new** free model is only listed as "available to test"; it gets no user data until an admin approves it.

Every request also carries `provider: { data_collection: "deny", zdr: true, require_parameters: true }`, so the provider enforces the same privacy rule.

## Limits

| Limit | Value | How we handle it |
| --- | --- | --- |
| Per minute | 20 requests, whole account | Rate limiter drops to 18 in free mode |
| Per day | 1,000 requests for our key (read from the live key on 25 Dec) | Background work stops at 800; 200 are kept for things a user is waiting on |
| Reset | Daily, by UTC day (5:30 AM IST) | Waiting items continue by themselves |
| Account balance | Below zero can block free models too | Shown to admins as "AI unavailable" |

The limits are **shared by all users**. Sorting takes one request per 40 mails, but reading takes one request per finance mail, plus one for each fallback. So free mode handles a few hundred finance mails a day in total. A first sync of a large mailbox can take days.

## The switch

- Place: top of the AI activity page, **admins only**. It affects every user, so customers must not see it.
- Text: "Free models: On / Off". Turning it on asks for confirmation: "Slower, up to 1,000 requests a day for all users, and results may be less accurate."
- When on, admins see: requests left today, items waiting, and the model in use for each job.
- Saved as `aiMode: 'paid' | 'free'` in the AI settings with who and when. It survives restarts and applies to all server processes within a few seconds.
- A call already running finishes in the mode it started in.

### Works with the 0 credits pause

The pause (separate fix, 25 Dec) stops AI when the paid key is out of credits. In free mode:

- the pause follows **free** availability (requests left today), not paid credits;
- the "You have 0 credits" message is hidden, since free AI still works;
- running out for the day shows "AI continues tomorrow".

The app does **not** switch to free mode by itself when credits run out. That stays an admin decision.

## Build steps

**0. Test first, with made-up data only.** This decides whether the feature is worth building.
- Confirm free models still answer when the key's paid limit is spent. The provider's docs suggest it but do not say so clearly.
- Confirm the decisions request and answer format with one real call.
- Run about 100 made-up or anonymised samples (mail sorting, payments, statements, bill checks, scans) through each candidate and through today's paid model.
- To pass: sorting at least 95% the same as the correct answer; amount, date and debit/credit at least 98% correct; statement totals must add up.
- Record scores in `docs/decisions/free-ai-models.md`.

**1. Brainer** (`apps/server/src/brainer`)
- Recognise and call `/v1/decisions`, keeping the old path working.
- Make `freeOnly` walk the ranked free list, with zero reserve and the zero-price check.
- Send the privacy options. Move to the next model on the errors listed above.
- Update the rule in `AGENTS.md` and record why.

**2. Server** (`shared/`, `finance/`, `mail/`, `statements/`)
- One `AiMode` service that all callers use, so no call site can forget it: `mail/ai.service.ts`, `finance/extraction.service.ts`, `statements/ai.ts`, `statements/bill-verify.ts`.
- Convert sorting and bill checks into decision questions. Answers go through the same validation as today.
- Rate limiter that follows the mode; daily counter with the 200 reserve.
- `GET` and `PUT /v1/admin/ai-settings/mode`, admin only, with history. OpenAPI updated.

**3. Web** (`AiActivityPage.tsx`): the switch, confirmation and status line.

**4. Roll out:** ship with the switch off, turn it on for one day, compare failures and corrections with paid mode, then decide.

## Tests

- Free mode with every free model failing: **zero** paid requests, item still waiting.
- A model that gains a price is refused before sending.
- First model fails, second answers; the activity log shows the model really used.
- Every AI call site respects the mode.
- Every free request carries the privacy options.
- At 800 requests, background work stops and a user upload still runs.
- Switching off restores the previous paid routes, including any changed by an admin.
- A customer gets 403 on the mode endpoint and never sees the switch.

## Risks

- **Accuracy.** A wrong amount is worse than a waiting one. The existing checks (statement totals, format validation, "marked for your review") stay on.
- **Free models disappear** or change limits without notice. The daily refresh and waiting state cover this, but free mode has no guaranteed uptime.
- **Privacy.** The privacy page says email text is sent to AI providers only to get the answer back. Models that keep or train on prompts would break that, so they stay out even when they score better.

## Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | What do customers pay in free mode? Today the charge is cost × 3, so it would show $0 | Keep $0 |
| 2 | Scanned statements if no private free model passes | Let them wait; never send them to a model that stores data |
| 3 | Should customers see model names such as `...:free`? They see model names today | Hide model names from customers in both modes |

## Sources

Checked 25 Dec 2026: OpenRouter's model list, zero-retention endpoint list, and docs on limits, free models, provider options and the decisions API. Model lists change often, so repeat step 0's lookup before building.
