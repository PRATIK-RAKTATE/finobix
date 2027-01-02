# Web app: smoother UX and faster load

2 January 2027. Scope: `apps/web` only. No change to the API, routes, permissions or money calculations.

## What is slow or rough today

### Opening the app

| Problem | Cause |
| --- | --- |
| A blank card with two grey blocks | `ProtectedRoute` in `App.tsx` shows it while `/v1/me` runs |
| Nothing at all before that | The Google Fonts stylesheet and the app CSS block the first paint |
| One 1,086.5 kB script (300 kB gzip) | Every page and the chart library are in one file |
| Requests run one after another | Script, then `/v1/me`, and only then the page's own data |
| A network failure sends a signed-in person to the login form | `AuthProvider` treats "no answer" like "not signed in" |
| A slow server means waiting forever | The session check has no time limit and no message |

### Page by page

| Page | Problem |
| --- | --- |
| All | Faint placeholder blocks that do not match the content. Error boxes let the dot grid show through the text. Light grey and green text is below the 4.5:1 contrast level. Scroll position carries over from the last page. Every page has the same tab title. A crash leaves a white screen. |
| Home | If the summary fails to load, it says "No spend yet this month". Amounts can show one decimal (₹1,25,432.1). |
| Transactions | Opens on "This month", so it looks empty on the 1st or 2nd. The dates shown are not stated. |
| Mails | Shows the placeholder of an older layout, then jumps to the real one. On phones the Amount column is off the screen. Nothing says whether a mail's payment reached Transactions. A read mail without a summary shows only "…". |
| Statements | The list does not say which files need a password or could not be read. The download card is squeezed on phones. |
| Statement detail | The page is wider than a phone screen. Loading is one grey block. |
| AI activity, Settings, Add, Setup, Scan | Placeholders do not match the content. Small spacing and wrapping problems on phones. |
| Sign in, Privacy, Terms | Good. They only need the faster start and the contrast fix. |

## What will change

1. **Start screen.** Logo, loading bar and status text written directly in `index.html`, so they appear before any script or stylesheet. The same element stays until the page is ready, so nothing jumps. It follows the saved theme and `prefers-reduced-motion`. It says so when loading is slow. If the server does not answer in 20 seconds, or cannot be reached, it shows a message with "Try again".
2. **Top bar.** A thin bar while a page file or a page's first data is loading. Background refreshes do not show it.
3. **Smaller first load.** One file per page. The chart library loads only on Home, after the numbers. Detail drawers load when they are needed. Hovering, focusing or touching a link loads that page's file early.
4. **No waterfall.** The page file and Home's three main requests start together with the session check. Nothing is drawn until the session is confirmed, and a 401 clears everything as before.
5. **Old tabs after a deploy.** If a page file is gone, the app reloads once for that page. If that does not help, it shows a message with a button. It never loops, and never reloads because of a hover.
6. **Shared components.** Placeholders shaped like rows, tiles and cards; solid error boxes that wrap; better select boxes; contrast fixes in the colour variables; a default focus outline; page titles; scroll to top on a new page; an error screen in place of a white page.
7. **Page fixes** for the table above.
8. **Mail to Transactions, explained.**
   - Mail list: a status under each amount: "In transactions", "Not paid yet", "Being added", or "Not added" with the server's reason.
   - A read mail without a summary shows its first line. "Being read" is only for mail still waiting.
   - Transactions: state the dates shown. When this month is short, offer "Show last month" and "Show all". Say that payments are listed by payment date.
   - Attachments: show the new `gone` status.

9. **Search** (the server part is in commit 4231f09).
   - Transactions: results stay in the server's order in one list, "Best matches", without month groups. It shows the number of results, or "No exact match. Showing the closest."
   - Matching text and amounts are marked with React text nodes, never HTML. An exact amount is boxed and labelled. "Found in PDF" shows where the match was in an attachment.
   - With a period selected, one extra request (`limit=1`, no dates) finds how many more there are in all time, with a button to show them.
   - No results: the active filters are named, and one button clears them and keeps the text.
   - Clear button, examples to tap, 300 ms delay, old results stay until the new ones arrive, and late answers to older text are cancelled.
   - Mails: the same box, count, "Found in PDF" label and clear button, from 2 characters.

## What stays as it is

- Brand, colours, layout, routes (including the `/review` redirect), form fields, permissions and polling intervals.
- Nothing about money or people is stored in the browser to look faster. Only the theme, the sign-in token (as today) and, for one tab, the name of a page that was reloaded.
- No new dependency.
- No long cache time for `/assets`. This Worker answers a missing file with `index.html` and status 200, so a long cache rule could store a web page under a script's address and break the app for that browser. It needs a 404 for missing assets first.

## How it is checked

Typecheck and production build, then the built app in headless Chrome with a mocked API: every page in light and dark, at desktop and phone width, in full, empty, error and slow states. Separate checks cover first paint, slow and unreachable server, expired session, no flash of private pages, a removed page file, reduced motion and keyboard focus.
