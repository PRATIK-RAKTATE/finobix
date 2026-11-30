# Analysis: demo.fold.money

Target: `https://demo.fold.money/`
Mode: `reference` (reproduce layout, geometry, tokens, interactions, and behavior using original branding, copy, and permitted assets)
Tooling note: REA MCP server is not connected in this session; bundle/runtime analysis beyond Playwright DOM, CDP font inspection, network logs, and served stylesheet rules is marked `unknown`.

---

## 1. Purpose (`observed`)
Interactive personal-finance web demo showing aggregated bank balances, historical cumulative cash chart, monthly cash flow summary, category-by-category spending breakdown, searchable/filterable transaction ledger with tagging and detail inspection, credit card limits/bills/statements, and bank account metadata cards.

## 2. Routes and Templates (`observed`)
Four primary top-level navigation tabs plus transaction deep-link and external download link:
1. **`/` (`HOME`)** — Dashboard grid: greeting banner, `BANKS` + `CUMULATIVE CASH` area chart card, `CASH FLOW` summary card, `SPENDING SUMMARY` split card with sub-tag donut rings, and `RECENT TRANSACTIONS` sidebar feed.
2. **`/transactions` (`TRANSACTIONS`)** — Full-height card shell containing search bar (with animated rolling placeholder suggestions), filter & sort toolbar, Export dropdown, month-grouped transaction table, bulk selection side action panel, slide-over Transaction Details drawer, and expanded 3-pane More Details view.
3. **`/transactions/[id]`** — Deep link loading `/transactions` with the targeted transaction pre-selected in the detail panel.
4. **`/credit-cards` (`CREDIT CARDS`)** — Horizontal card selector strip with due-date pill badge, 5-column KPI strip (`Limit`, `Unbilled`, `Billed`, `Outstanding`, `Left`), statement timeline bar, month-grouped card transaction table, and slide-over details drawer.
5. **`/banks` (`BANKS`)** — Responsive 2-column grid (6 cards) pairing bank balance + area chart on the left with masked/full account metadata, copy buttons, `Copy all details`, and `DOWNLOAD STATEMENT` on the right.
6. **`/download`** — Redirects externally to the iOS App Store (`apps.apple.com`); out of scope for the web demo clone (`unavailable`).

## 3. Navigation and Flows (`observed`)
- **Persistent Top Header**: Left cluster has circular brand emblem link (`/`) + privacy toggle (`Hide` / `Shift+D`). Right cluster has 4-tab pill switcher (`HOME`, `TRANSACTIONS`, `CREDIT CARDS`, `BANKS`) inside a translucent pill container (`rgba(230, 231, 238, 0.5)`), plus circular profile icon button (`LOG OUT`, `LOG OUT FROM ALL DEVICES` menu).
- **Persistent Bottom Demo Bar**: Fixed bottom bar (`height: 56px`, `#E6E7EE` / subtle blur) with demo label on left and dark pill CTA button on right.
- **Cross-tab links**: `SEE ALL` and `See All Transactions` on Home navigate to `/transactions`; `1 untagged transactions in Nov` navigates to `/transactions?untagged=true&type=OUTGOING&month=11&year=2026`.

## 4. Tech Stack (`observed` / `inferred`)
- **Framework**: Next.js Pages Router (`__NEXT_DATA__` present in DOM, `/_next/static/` chunks) — `observed`.
- **Styling**: Tailwind CSS (`--tw-*` utility variables, `@media` breakpoints `640`, `768`, `1024`, `1280`, `1336`, `1536`, `@container` queries `tdp`, `tfp`, `tr-merchant-ac`, root `font-size: 62.5%`) — `observed`.
- **UI Primitives**: Headless UI (`#headlessui-portal-root` used for modals, dropdowns, popovers) — `observed`.
- **Charts**: Recharts (`.recharts-wrapper`, `.recharts-area-curve`, `<linearGradient>` fill) — `observed`.
- **Demo Mocking**: Mock Service Worker (`MSW_COOKIE_STORE` in `localStorage`) — `observed`.
- **State Persistence**: `localStorage` keys (`onboarding`, `txn-onboarding`, `userPref`, `device_hash`) — `observed`, internal Zustand store structure — `inferred` (from `userPref` `{"state":..., "version":1}` format).
- **Bundle internals / exact library versions**: `unknown` (REA MCP not available; not unpacked).

## 5. Component Inventory (`observed`)
- `TopNavBar` (brand mark, privacy toggle switch, 4-route segmented pill group, profile dropdown)
- `OnboardingModalCarousel` (3 stacked cards with SVG illustrations, `BACK`, `NEXT` / `DIVE IN`, backdrop blur)
- `ExportTipModal` (`/transactions` first-visit tooltip modal with `GOT IT!`)
- `DemoFooterBar` (fixed bottom demo banner + primary CTA)
- `BanksBalanceChartCard` (checkbox-selectable bank rows + animated total balance + green SVG area chart)
- `CashFlowCard` (month selector dropdown, signed `INCOMING` / `OUTGOING` / `INVESTED` / `LEFT` amounts, 6-month average footer)
- `SpendingSummaryCard` (month selector, category list with active arrow indicator, untagged CTA button, sub-category circular progress rings)
- `RecentTransactionsFeed` (type filter, bank filter, interactive transaction cards with quick edit/tag popover, `SEE ALL` links)
- `TagPickerPopover` (search input, grouped category sections with icon + sub-label grid, `Cancel` / `Done`)
- `TransactionsToolbar` (search input with rolling hints, Sort, Timeframe, Bank filter, Incoming/Outgoing/Bookmarked/Excluded icon toggles, Untagged/No Merchant badge pills, `Reset filters`, `Export` menu)
- `TransactionsTable` (sticky month headers `November 2026`, `October 2026`, checkbox column, date/time, signed amount, merchant, tag pill button, bank mark, bookmark/excluded indicators, details panel trigger)
- `BulkSelectionPanel` (selected count pill, net total, `TAG ALL`, `REMOVE TAG`, `EDIT MERCHANT`, `REMOVE MERCHANT`, `DESELECT ALL`)
- `TransactionDetailsDrawer` (compact drawer with `Expand` / `Close`, bookmark button, amount, tag pill, date, merchant, account, Exclude toggle, Notes textarea, `More Details` button; expands to 3-pane inspector with prev/next arrows, `Minimize`, property search, narration copy)
- `CreditCardStrip` (horizontal selectable cards with due-date tooltip badge, active gradient/pattern card, underline bar)
- `CreditCardKPIStrip` (5 segmented metric cells: `Limit`, `Unbilled`, `Billed`, `Outstanding`, `Left`, selectable highlight)
- `StatementProgressLine` (status pill + dotted timeline + next statement date)
- `BankAccountDetailCard` (split card: left bank header + balance + area chart; right 4-row metadata table with per-field copy, `Copy all details`, `DOWNLOAD STATEMENT`)

## 6. Client State & Interactions (`observed`)
- **Privacy Toggle (`Shift+D`)**: Replaces real balances/merchants with synthetic masked values (`showRandomData` in `userPref`) and flips the eye switch (`open eyes` <-> `closed eyes`).
- **Home Bank Toggles**: Unchecking a bank recalculates Cumulative Cash total (`₹1,59,006` -> `₹1,07,503`) and updates the area chart series.
- **Spending Summary**: Clicking a category updates the right-hand heading, total, and sub-tag progress rings; changing month updates category totals.
- **Transactions Filtering**: Combining search query, sort order (`Newest first` / `Oldest first`), timeframe (`All time`, `This week`, `This month`, `This year`), bank filter, direction (`Incoming` / `Outgoing`), `Bookmarked`, `Excluded`, `Untagged`, and `No Merchant` filters rows live and enables `Reset filters`.
- **Inline Edits**: Clicking a tag pill opens `TagPickerPopover` and updates the transaction tag; toggling Bookmark, Exclude from Cash Flow, Merchant name, or Notes updates state immediately (persisted locally in our clone).
- **Credit Cards**: Selecting a card updates KPI numbers, statement status pill/timeline, and card transactions list.
- **Banks**: Per-field copy and `Copy all details` copy formatted details with visual confirmation; `DOWNLOAD STATEMENT` transitions to `PREPARING..` then downloads a statement file.
- **Dark Mode CSS**: `body.dark` applies `filter: invert(1)` with double-inversion on `.chart` elements and `img`, plus `.dark.dottedBg`. (No visible UI toggle button observed in header; `unknown` whether triggered by console/shortcut/system setting in original app.)

## 7. Responsive Changes (`observed`)
- **`>= 1336px` (`.xl:container`)**: Home top row is 3 columns (`Banks+Chart` 656px + `Cash Flow` 320px + `Recent Transactions` 320px sidebar); Spending Summary sits below `Banks+Cash Flow` (996px). Banks page is 2 columns (`656px` cards).
- **`1024px – 1335px` (`lg` / `xl`)**: On Home, `Cash Flow` wraps beneath `Banks+Chart` while `Recent Transactions` remains in the right column; `Transactions` and `Credit Cards` narrow proportionally.
- **`768px – 1023px` (`md`)**: Home stacks vertically (`Banks+Chart`, `Cash Flow`, `Spending Summary`, `Recent Transactions`); `CREDIT CARDS` tab label wraps to 2 lines; `Banks` switches to 1 column.
- **`<= 639px` (`390px`, `360px`)**: Document root maintains zero horizontal overflow (`scrollWidth === innerWidth`) by making wide inner strips (`nav`, `Banks+Chart`, `CreditCardStrip`, `CreditCardKPIStrip`) horizontally scrollable or clipped inside card wrappers while stacking cards vertically.

## 8. Assets, Fonts, and Licenses (`observed`)
- **Fonts**: `GT Walsheim Pro` (weights 100–900 + oblique), `GT America` (weights 300, 400, 500, 700), `Stratos` (700) loaded via self-hosted `.woff2` (`confirmed via CDP CSS.getPlatformFontsForNode`), plus Google Fonts `Inter` / `Roboto` fallback stylesheet (unreadable CORS CSS rule check). All three custom font families are commercial/licensed -> **must be substituted** in `reference` mode.
- **Icons & Logos**: Custom SVG brand mark, bank logos (SBI, Axis, ICICI, Federal, HDFC), merchant icons, and 16x16 / 20x20 UI icons (`fill-soft`, `fill-subtle`). Third-party bank/brand marks -> **replaced** with original geometric SVGs and Lucide icons in `reference` mode.

## 9. Unknowns
- Exact internal MSW dataset generation algorithm for `showRandomData` seed (`unknown` without unpacking JS bundles via REA).
- Exact dark-mode UI trigger (if any user-facing shortcut exists beyond `body.dark` CSS rules) (`unknown`).
- Exact behavior of `LOG OUT` / `LOG OUT FROM ALL DEVICES` on the static demo (`unknown` — harmless no-op/reset in demo).
