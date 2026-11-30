# Kova Personal Finance Demo (`demo.fold.money` Reference Clone)

- **Reference URL:** `https://demo.fold.money/`
- **Mode:** `reference` (reproduces exact layout, geometry, spacing, type scale, tokens, responsive breakpoints, and client interactions with original branding, copy, and open-licensed fonts/icons)
- **Stack:** Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, Lucide React, CSS custom properties

## Commands

```bash
npm install
npm run dev      # http://127.0.0.1:3001
npm run typecheck
npm run lint
npm run build
npm run start    # http://127.0.0.1:3001
```

## Pages & Features

- **`/` (Home):** Banks selector checkboxes updating Cumulative Cash & green SVG area chart with hover tooltip; Cash Flow monthly breakdown & 6-month average; Spending Summary category selector with sub-category horseshoe rings; Recent Transactions feed with inline Tag Picker and type/bank filters; 3-step onboarding modal; `Shift + D` privacy mask mode.
- **`/transactions` & `/transactions/[id]`:** Rolling search placeholder hints (`@keyframes rollDown`), Sort/Time/Bank/Direction/Bookmark/Excluded/Untagged/No Merchant filters, `.CSV` export, Export onboarding modal, bulk checkbox selection bar (`TAG ALL`, `REMOVE TAG`, `EDIT MERCHANT`, `REMOVE MERCHANT`, `DESELECT ALL`), slide-over Transaction Details drawer, and expanded 3-pane More Details inspector with prev/next keyboard/button navigation, notes persistence, and narration copy.
- **`/credit-cards`:** Card switcher strip with due-date badge, 5-column KPI strip (`Limit`, `Unbilled`, `Billed`, `Outstanding`, `Left`), statement status bar, and card-scoped interactive ledger.
- **`/banks`:** 2-column grid of 6 bank cards with individual sparkline area charts, masked/full account metadata, per-field copy, `Copy all details`, and `DOWNLOAD STATEMENT` CSV export.

## Structure

- `src/app/` — App Router pages and `globals.css` design tokens
- `src/components/` — `AppShell`, `AreaCashChart`, `Icons`, `SimpleDropdown`, `TagPickerPopover`, `TransactionLedger`
- `src/lib/api/` — Typed data contracts (`types.ts`), deterministic mock dataset (`mockData.ts`), and `localStorage`-backed context store (`store.tsx`)

## Limitations

- All account balances, transactions, and exports run against local mock data (`lib/api/mockData.ts`) persisted in `localStorage` (`kova-demo-state-v1`); `.XLS` and `.PDF` export options remain disabled ("COMING SOON"), matching the reference demo.
- Commercial fonts (`GT Walsheim Pro`, `GT America`) are substituted with `DM Sans` and `Plus Jakarta Sans` via `next/font/google`.
