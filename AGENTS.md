# Finobix monorepo

pnpm workspaces + Turborepo. `nodeLinker: hoisted` (in `pnpm-workspace.yaml`) is required by React Native autolinking; don't remove it.

- Shared packages export TypeScript source directly (`main: src/index.ts`); there is no build step for them.
- Money is always integer **paise** (`amountPaise`, `balancePaise`), never floats.
- New bank SMS formats: add a real (anonymized) sample as a test in `packages/parsers/src/sms/parseSms.test.ts` first, then adjust the parser.
- Mobile-specific rules: `apps/android/AGENTS.md`.
- Scope source of truth: `docs/SOW/sow.md`. Decisions: `docs/decisions/`.
- Server: `apps/server/src/brainer` and `src/r2store` are copied verbatim from the amailer starter. Don't edit them; build features as separate modules (`auth`, `finance`, `email`). All AI goes through Brainer; all object storage goes through r2store (`node scripts/check-storage-imports.js` enforces it).
- API responses follow `docs/api/API_ENGINEERING_STANDARD.md` via `apps/server/src/shared/http.ts` (`ok()`, `ApiError`, `parse()`).

## Who is working where (several agents work in parallel — don't touch another agent's area)

| Area | Owner | Notes |
| --- | --- | --- |
| `apps/web/**` | **Antigravity** (UI agent) | Brief: `web_ui_work.md`. Other agents must not edit `apps/web`. Backend requests from the UI agent go in `web_ui_work.md` §7 |
| `apps/web/src/pages/MailsPage.tsx`, `apps/web/src/components/mail/**`, `apps/web/src/lib/mail.ts` | Claude Code (owner's exception, 8 Dec 2026) | The Mails tab (Gmail sync stats, full-mailbox store). Antigravity may restyle it |
| `apps/web/src/pages/StatementsPage.tsx`, `apps/web/src/pages/StatementDetailPage.tsx`, `apps/web/src/components/statements/**`, `apps/web/src/lib/statements.ts` | Claude Code (owner's exception, 10 Dec 2026) | Statement reading: status per statement and the row-by-row transactions. Antigravity may restyle them |
| `apps/web/src/pages/AdvancedScanningPage.tsx`, `apps/web/src/lib/advancedScanning.ts` | Claude Code (owner's exception, 11 Dec 2026) | `/advanced_scanning`, reached by URL only (no nav link). Antigravity may restyle it |
| `apps/web/src/pages/legal/**` (`/privacy`, `/terms`) | Claude Code (owner's exception, 8 Dec 2026) | Public pages for Google's OAuth consent screen. Antigravity may restyle them; content changes need the owner |
| `apps/server/**` | Claude Code | The UI agent must not edit it |
| `apps/android/**`, `packages/**` | Claude Code | The UI agent may import from `packages/*` but must not change them |
| `progress.md`, `AGENTS.md`, `docs/**` | Claude Code | |
