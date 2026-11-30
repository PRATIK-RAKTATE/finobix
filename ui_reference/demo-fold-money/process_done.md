# Process Log: demo.fold.money

Target folder: `targets/demo-fold-money/` (new folder)
Mode: `reference` (exact layout, geometry, type scale, tokens, interactions, and behavior with original branding, copy, and permitted assets)
Target URL: `https://demo.fold.money/` (all four tabs/pages)

---

## Timeline

- **2026-11-30T11:32:58+05:30** — Verified `targets/` did not exist yet; confirmed Playwright browser binaries and Node.js v24.22.3 + Python Pillow availability.
- **2026-11-30T11:33:10+05:30** — Created `targets/demo-fold-money/target.yaml` with `mode: reference`, `dev_port: 3001`, and `allowed_origins: [https://demo.fold.money]`, and initialized `process_done.md`.
- **2026-11-30T11:33:47+05:30** — Initial Playwright discovery on `https://demo.fold.money/` revealed a Next.js Pages Router app with 4 primary tabs (`/`, `/transactions`, `/credit-cards`, `/banks`), `/transactions/[id]` detail links, external `/download` redirect, and a 3-step onboarding modal.
- **2026-11-30T11:35:35+05:30** — Explored onboarding carousel (`localStorage.onboarding = "1"`), `/transactions` Export tooltip (`txn-onboarding = "1"`), CSS breakpoints (`640`, `768`, `1024`, `1280`, `1336`, `1536`, `@container`), and `@font-face` declarations (`GT Walsheim Pro`, `GT America`, `Stratos`).
- **2026-11-30T11:41:26+05:30** — Captured all 4 routes across 8 viewports (`1920x1080`, `1440x900`, `1336x800`, `1280x800`, `1024x768`, `768x1024`, `390x844`, `360x800`), ran `extract-styles.js`, and measured the reference noise floor (`0.0000%` on `/`, `/transactions`, `/credit-cards`; `0.0025%` on `/banks`).
- **2026-11-30T11:45:40+05:30** — Captured interactive states (privacy toggle `Shift+D`, profile menu, bank filter toggles, dropdowns, Tag Picker popover, bulk checkbox selection bar, slide-over Transaction Details drawer + 3-pane More Details view, Credit Card switcher, Banks statement preparation, `focus-visible`, `body.dark`, CDP platform font check, and chart gradients).
- **2026-11-30T11:47:30+05:30** — Completed Gate 1 (`coverage.md`, `spec/ANALYSIS.md`) and Gate 2 (`spec/DESIGN.md` with measured tokens citing source JSONs and usage counts + `DM Sans` / `Plus Jakarta Sans` font substitutions).
- **2026-11-30T11:53:35+05:30** — Built Next.js 15 + Tailwind v4 app shell, tokens, `lib/api` store, and `/` Home slice; Gate 3 build and Playwright verification identified `1280px` sidebar wrap behavior, `Shift+D` checkbox focus guard, and `58px` top spacing delta.
- **2026-11-30T12:02:56+05:30** — Completed Gate 4 across all remaining routes (`/transactions`, `/transactions/[id]`, `/credit-cards`, `/banks`), modular `TransactionLedger` component, and `app/web/README.md`; TypeScript, ESLint, and `next build` passed.
- **2026-11-30T12:04:28+05:30** — Ran Verification Pass 1 across all 4 routes and 6 viewports (`styleMatchPct` 81.66%–92.65%, overflow on `/transactions` at 3 widths, 0 console errors).
- **2026-11-30T12:10:12+05:30** — Applied Pass 1 token/layout fixes (`10/14/16/17/20/24/32/56px` scale, `4/8/12/16/9999px` radii, Credit Cards intrinsic KPI columns, `1024px` outer grid); Pass 2 jumped `styleMatchPct` to 96.65%–99.78% and reduced Home/Credit Card diffs.
- **2026-11-30T12:13:06+05:30** — Fixed unlayered CSS `.placeholders-wrapper { position: relative }` cascade bug causing `/transactions` overflow, and aligned bleed chart + card `y` positions; Pass 3 achieved 0 overflow across all 24 viewport/route checks and `<= 2px` card box alignment on Home.
- **2026-11-30T12:14:55+05:30** — Ran Pass 4 final polish (`98.20%` site-wide style match, 0 console errors, 0 horizontal overflow, all interactive checks passing).
- **2026-11-30T12:16:00+05:30** — Completed Gate 5 (`reports/VERIFICATION.md`, final `coverage.md`, `process_done.md`). Ready to begin `https://www.copilot.money/` in `targets/copilot-money/`.
