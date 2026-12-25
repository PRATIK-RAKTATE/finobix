# Finobix monorepo

pnpm workspaces + Turborepo. `nodeLinker: hoisted` (in `pnpm-workspace.yaml`) is required by React Native autolinking; don't remove it.

- Shared packages export TypeScript source directly (`main: src/index.ts`); there is no build step for them.
- Money is always integer **paise** (`amountPaise`, `balancePaise`), never floats.
- New bank SMS formats: add a real (anonymized) sample as a test in `packages/parsers/src/sms/parseSms.test.ts` first, then adjust the parser.
- Mobile-specific rules: `apps/android/AGENTS.md`.
- Scope source of truth: `docs/SOW/sow.md`. Decisions: `docs/decisions/`.
- Server: `apps/server/src/brainer` and `src/r2store` are copied verbatim from the amailer starter. Don't edit them (one exception, by the owner's decision of 25 Dec 2026: the free-model calls in `src/brainer/inference.ts` and `provider.ts`, marked "Finobix"; see `docs/decisions/free-ai-models.md`); build features as separate modules (`auth`, `finance`, `email`). All AI goes through Brainer; all object storage goes through r2store (`node scripts/check-storage-imports.js` enforces it).
- API responses follow `docs/api/API_ENGINEERING_STANDARD.md` via `apps/server/src/shared/http.ts` (`ok()`, `ApiError`, `parse()`).

## Ownership

Claude Code works on the whole repository, `apps/web` included (owner's decision, 23 Dec 2026). Nothing is handed to another agent.
