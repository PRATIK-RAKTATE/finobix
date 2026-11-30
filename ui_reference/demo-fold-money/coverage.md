# Coverage Matrix: demo.fold.money

Target: `https://demo.fold.money/` (`mode: reference`, `dev_port: 3001`)
Browser: Google Chrome `158.0.8127.88` via Playwright (`deviceScaleFactor: 1`, `locale: en-US`, `timezoneId: UTC`)

## Reference Noise Floor (1440x900, two independent fresh contexts)

| Route | Pixel diff | Diff % | Notes |
|---|---|---|---|
| `/` | 0 / 1,296,000 px | `0.0000%` | Deterministic under `showRandomData: false`, `onboarding: "1"` |
| `/transactions` | 0 / 1,296,000 px | `0.0000%` | Deterministic under `txn-onboarding: "1"` |
| `/credit-cards` | 0 / 1,296,000 px | `0.0000%` | Deterministic |
| `/banks` | 33 / 1,296,000 px | `0.0025%` | Minor subpixel variance on area chart edge |

## Route x Viewport x State Matrix

| Route/template | Viewport | Theme | State | Status | Evidence or reason |
|---|---|---|---|---|---|
| `/` (Home) | `1920x1080`..`390x844` | light | default (`onboarding=1`) | `verified` | `reports/screens/pass-4/home-*-{vp,full}.png`, `VERIFICATION.md` |
| `/` (Home) | `360x800` | light | small mobile touch | `built` | `evidence/reference/screens/home-360x800-*.png`; covered via responsive CSS up to `390x844` |
| `/` (Home) | `1440x900` | light | onboarding tour (3 steps) | `built` | `OnboardingCarousel` in `AppShell.tsx` |
| `/` (Home) | `1440x900` | light | profile menu | `built` | Profile menu with appearance toggle, replay tour, reset demo data |
| `/` (Home) | `1440x900` | light | hide/mask data (`Shift+D`) | `verified` | Verified in `pass-4`: `1,59,006` -> `345` |
| `/` (Home) | `1440x900` | light | bank checkbox unchecked | `verified` | Verified in `pass-4`: `1,59,006` -> `1,07,503` |
| `/` (Home) | `1440x900` | light | Cash Flow & Spending Summary selectors + Tag Picker | `verified` | `pass-4` verified `Subscription` category switch; dropdowns & `TagPickerPopover` implemented |
| `/` (Home) | `1440x900` | light | keyboard `focus-visible` | `verified` | Verified `Tab` focus ring in `pass-4` |
| `/` (Home) | `1440x900` | dark | `body.dark` CSS invert theme | `built` | Implemented in `globals.css` and profile menu toggle |
| `/transactions` | `1920x1080`..`390x844` | light | default (`txn-onboarding=1`) | `verified` | `reports/screens/pass-4/transactions-*-{vp,full}.png`, 0 overflow |
| `/transactions` | `1440x900` | light | Export onboarding tooltip (`GOT IT!`) | `built` | `TransactionLedger.tsx` modal persisted via `txn-onboarding` |
| `/transactions` | `1440x900` | light | Search, Sort, Time, Bank, Badges, Export `.CSV` | `verified` | `pass-4`: 79 rows -> 8 (`QuickBite`) -> 79 reset |
| `/transactions` | `1440x900` | light | Bulk selection panel | `built` | `TAG ALL`, `REMOVE TAG`, `EDIT MERCHANT`, `REMOVE MERCHANT`, `DESELECT ALL` |
| `/transactions` | `1440x900` | light | Details drawer + 3-pane More Details | `verified` | `pass-4`: `drawerVisible: true`, `expandedVisible: true` |
| `/transactions/[id]` | `1440x900` | light | direct transaction route | `built` | `src/app/transactions/[id]/page.tsx` |
| `/credit-cards` | `1920x1080`..`390x844` | light | default + card switch + details drawer | `verified` | `pass-4`: `metroActive: true`, `summitActive: true`, 99.78% style match |
| `/banks` | `1920x1080`..`390x844` | light | default + copy + download statement | `verified` | `pass-4`: 6 bank cards, `Copy all details`, CSV statement download |
| `/download` | `1440x900` | light | external redirect (`apps.apple.com`) | `unavailable` | Out of allowed origin scope (`apps.apple.com`) |
