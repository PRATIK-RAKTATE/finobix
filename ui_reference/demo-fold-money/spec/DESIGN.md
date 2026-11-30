# Design System: demo.fold.money (Reference Mode)

All measured tokens below cite `evidence/reference/styles/{route}-1440x900.json`, `evidence/reference/precision-measures.json`, and `evidence/reference/explore/reference-bundle.css`. Notice `:root { font-size: 62.5% }` (`1rem = 10px`) in the reference stylesheet.

---

## 1. Colors

| Token | Value | Source | Uses | Confidence |
|---|---|---|---|---|
| `--color-canvas` | `#F0F1F5` (`rgb(240, 241, 245)`) | `precision-measures.json` (`bodyBg`), `home-1440x900.json` | 75+ (surfaces + body) | `observed` |
| `--color-dot-grid` | `#B9BDD0` (`rgb(185, 189, 208)`) | `precision-measures.json` (`dottedBg.bgImage`) | 1 (page grid) | `observed` |
| `--color-surface` | `#FFFFFF` (`rgb(255, 255, 255)`) | `styles/*-1440x900.json` | 99 | `observed` |
| `--color-surface-pill` | `rgba(230, 231, 238, 0.5)` | `styles/*-1440x900.json` | 16 | `observed` |
| `--color-surface-subtle` | `#DDDFE9` (`rgb(221, 223, 233)`) | `styles/*-1440x900.json` | 5 (bg) + 31 (borders) | `observed` |
| `--color-ink-primary` | `#20294C` (`rgb(32, 41, 76)`) | `styles/*-1440x900.json` | 624 (text) + 12 (bg) | `observed` |
| `--color-ink-secondary` | `#676B89` (`rgb(103, 107, 137)`) | `styles/*-1440x900.json` | 2,647 | `observed` |
| `--color-ink-soft` | `#979DB5` (`rgb(151, 157, 181)`) | `styles/*-1440x900.json` | 158 | `observed` |
| `--color-accent-navy` | `#0A2D67` (`rgb(10, 45, 103)`) | `styles/*-1440x900.json` | 126 | `observed` |
| `--color-border` | `#C7CBDB` (`rgb(199, 203, 219)`) | `styles/*-1440x900.json` | 46 (borders) + 18 (bg) | `observed` |
| `--color-border-faded` | `#DDDFE9` (`rgb(221, 223, 233)`) | `styles/*-1440x900.json` | 31 | `observed` |
| `--color-border-focus` | `#375390` (`rgb(55, 83, 144)`) | `styles/*-1440x900.json` | 1+ (focus border/ring) | `observed` |
| `--color-chart-green` | `#42C251` (area stop 0% -> `#FFFFFF` at 97%) | `precision-measures.json` (`gradients`) | 7 (home + 6 banks) | `observed` |
| `--color-card-red` | `#D1383F` / border `#C72E35` | `precision-measures.json` (`creditCardStyles`) | 1 (active card 1) | `observed` |
| `--color-card-maroon` | `#32120B` | `explore/state-cc-second-card` (`cc-hdfc-selected.png`) | 1 (active card 2) | `inferred` |
| `--color-card-blue` | `#053375` | `states/cc-sbi-selected.png` | 1 (active card 3) | `inferred` |
| `--color-danger-text` | `#C72E35` | `explore/state-home-spending-lent.png` (`Cancel` btn) | 1 | `inferred` |

---

## 2. Typography & Font Substitution

### Measured Reference Fonts (`observed` via CDP `CSS.getPlatformFontsForNode`)
- UI Body / Headings / Labels: `GT Walsheim Pro` (`GTWalsheimProRegular`, `GTWalsheimProMedium`, `GTWalsheimProBold`)
- Numeric KPIs & Section Titles: `GT America` (500 weight)

### `reference`-Mode Substitutions
Because `GT Walsheim Pro` and `GT America` are commercial fonts, we substitute open-licensed Google Fonts with closely matching x-height, geometric proportions, and tabular numerals:
- `--font-sans`: **`DM Sans`** (400, 500, 600, 700) substituting `GT Walsheim Pro` (geometric sans with nearly identical x-height and open counters).
- `--font-display-num`: **`Plus Jakarta Sans`** (500, 600, 700) with `font-variant-numeric: tabular-nums` substituting `GT America` (500 weight numeric figures).

### Type Scale (`observed` from `styles/*-1440x900.json`)

| Token | Size / Line Height | Weight | Tracking | Font Role | Source & Uses |
|---|---|---|---|---|---|
| `--text-hero-kpi` | `56px / 56px` | `500` | `normal` | Display Num | `home-1440x900.json` (1 — Cumulative Cash) |
| `--text-kpi` | `32px / 32px` | `500` | `normal` | Display Num | `home/cc-1440x900.json` (16 — Cash Flow & CC metrics) |
| `--text-card-title` | `24px / 24px` (`36px` in Summary) | `500` | `normal` | Display Num | `styles/*-1440x900.json` (75 + 52) |
| `--text-heading-md` | `20px / 30px` | `400` / `600` | `normal` | Sans | `styles/*-1440x900.json` (26 + 25) |
| `--text-body` | `17px / 24px` | `400` / `600` / `700` | `normal` | Sans | `styles/*-1440x900.json` (2,442 + 188 + 42) |
| `--text-subhead` | `16px / 20px` | `600` | `normal` | Sans | `styles/*-1440x900.json` (65) |
| `--text-label` | `14px / 20px` | `600` / `700` | `0.56px` (`0.04em`) | Sans (uppercase) | `styles/*-1440x900.json` (352 + 31 + 18) |
| `--text-micro` | `10px / 15px` (or `24px`) | `400` | `normal` | Sans | `styles/*-1440x900.json` (23 + 8 — chart axis ticks) |

---

## 3. Spacing, Layout & Breakpoints

| Token | Value | Source | Uses | Confidence |
|---|---|---|---|---|
| `--container-max` | `1336px` (`52px` side margin at `1440px`) | `precision-measures.json` (`cards`: `x=52`..`1388`) | All 4 routes | `observed` |
| `--grid-gap-home` | `20px` horizontal, `24px` vertical | `precision-measures.json` (`728-708=20`, `719-695=24`) | Home dashboard | `observed` |
| `--grid-gap-banks` | `24px` horizontal, `24px` vertical | `styles/banks-1440x900.json` (`732-708=24`, `493-469=24`) | Banks 2-col grid | `observed` |
| `--col-sidebar` | `320px` (`Cash Flow`, `Recent Tx`) | `precision-measures.json` | Home & Tx drawer | `observed` |
| `--card-banks-cash-w` | `656px` x `434px` | `precision-measures.json` | Home hero card | `observed` |
| `--card-bank-detail` | `656px` x `322px` | `styles/banks-1440x900.json` | Banks grid (6 cards) | `observed` |
| `--tx-row-h` | `72px` (`h3` month header `64px`) | `styles/transactions-1440x900.json` | Tx & CC tables | `observed` |
| `--cc-swatch` | `143px` x `86px` (`8px` gap) | `precision-measures.json` | Credit Cards strip | `observed` |

### Breakpoints (`observed` in `reference-bundle.css`)
- `sm`: `640px`
- `md`: `768px` (single column stack on Home & Banks)
- `lg`: `1024px`
- `xl`: `1280px`
- `xl-custom`: `1336px` (`.xl:container`, switches Home top row from 2-col wrap to 3-col layout)
- `2xl`: `1536px`
- Container queries: `tdp` (`72rem` = `720px` at 62.5%), `tfp` (`110rem` = `1100px`), `tr-merchant-ac` (`320px`, `381px`).

---

## 4. Radii, Borders & Shadows

| Token | Value | Source | Uses | Confidence |
|---|---|---|---|---|
| `--radius-xs` | `4px` | `styles/*-1440x900.json` | 25 (tags/badges/nav items) | `observed` |
| `--radius-sm` | `8px` | `styles/*-1440x900.json` | 218 (buttons, inputs, bank pills, card swatches) | `observed` |
| `--radius-md` | `12px` | `styles/*-1440x900.json` | 22 (inner panels, modals) | `observed` |
| `--radius-lg` | `16px` | `styles/*-1440x900.json` | 15 (primary cards) | `observed` |
| `--radius-full` | `9999px` | `styles/*-1440x900.json` | 22 (circular buttons, checkboxes, pills) | `observed` |
| `--border-default` | `1px solid #C7CBDB` | `styles/*-1440x900.json` | 46 (controls, inputs, dropdown triggers) | `observed` |
| `--border-faded` | `1px solid #DDDFE9` | `styles/*-1440x900.json` | 31 (cards, table rows, dividers) | `observed` |
| `--shadow-subtle` | `0 1px 4px 0 rgba(32, 41, 76, 0.04)` | `styles/*-1440x900.json` | 27 (recent tx cards, light buttons) | `observed` |
| `--shadow-control` | `0 1px 4px 0 rgba(32, 41, 76, 0.10)` | `styles/*-1440x900.json` | 22 (nav active pill, filter controls) | `observed` |
| `--shadow-card` | `0 9px 25px 0 rgba(32, 41, 76, 0.12)` | `styles/*-1440x900.json` | 20 (elevated Cumulative Cash card, onboarding modal) | `observed` |
| `--shadow-popover` | `0 4px 11px 0 rgba(32, 41, 76, 0.07), 0 1px 3px 0 rgba(32, 41, 76, 0.12)` | `styles/*-1440x900.json` | 4 (dropdowns, Tag Picker) | `observed` |

---

## 5. Icons, Surfaces & Motion

- **Dot Background (`dottedBg`)**: `background-color: #F0F1F5; background-image: radial-gradient(#B9BDD0 5%, transparent 0); background-size: 48px 48px;` (`observed` in `precision-measures.json`).
- **Icons**: Predominantly `16x16` (`viewBox="0 0 16 16"`) and `20x20` (`viewBox="0 0 20 20"`), `strokeWidth: 1px–1.75px` or solid fills in `#676B89` / `#C7CBDB` / `#20294C` / `#FFFFFF`. Implemented via Lucide React + original geometric category/bank SVGs (`reference` mode).
- **Motion (`observed` in `reference-bundle.css`)**:
  - Transitions: `75ms`–`150ms` cubic/ease on nav pills, shadows, borders, and button hover.
  - `@keyframes rollDown`: `10s infinite forwards ease` rotating 5 search placeholder hints staggered by `2s` (`rotateX(-90deg)` -> `rotateX(0deg)` -> `rotateX(30deg)`).
  - Reduced motion: `@media (prefers-reduced-motion: reduce)` collapses animation/transition duration to `1ms` / `0s`.

---

## 6. Reference-Mode Substitutions & Exceptions

- **Brand Identity**: Replaced `"Fold"` / `"Fold demo"` with **`"Kova"`** / **`"Kova demo"`** + original geometric folded-coin SVG mark (same 32x32 bounding box and `#20294C` stroke/fill weight).
- **Persona & Institutions**: Replaced `"SHAKTI"` / `"SHAKTI SINGH"` with `"ALEX"` / `"ALEX MERCER"`; replaced real Indian banks (`SBI`, `Axis`, `ICICI`, `Federal`, `HDFC`) with original fictional bank names & geometric emblems (`Summit Bank`, `Crest Bank`, `Horizon Bank`, `Vertex Bank`, `Metro Bank`, `Vanguardia Bank`) matching character count and SVG circle/badge footprint; replaced real merchants (`Swiggy`, `Dunzo`, `ChatGPT`, `Amazon`, etc.) with neutral demo names (`QuickBite`, `CityMart`, `CloudAI`, `ShopHub`, etc.).
- **One-off Exceptions**: Active Credit Card 1 (`#D1383F` + geometric arc lines) uses a single-instance crimson surface; `Hide` toggle switches live data to deterministic masked values without altering layout tokens.
