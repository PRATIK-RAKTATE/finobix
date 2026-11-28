# Personal Finance App Stage 1 MVP Functional Requirements Document

| Project detail | Value |
| --- | --- |
| Project | Personal Finance App, Project 03 |
| Client | K9Arobix |
| Delivery partner | Arobix AI Pvt Ltd |
| Status | Draft for functional review |
| Scope baseline | SOW 000124, v1.0.0, dated 29 October 2026 |

The Stage 1 MVP lets users access available bank balances, review income and expenditure, and filter or correct categorized expenses on native Android and the web. This document describes the expected workflows, inputs, outcomes, and acceptance checks. **Conditional** requirements apply only when their stated dependencies are met. **Proposed for review** identifies behavior that needs agreement before it becomes a requirement. [Statement of Work](../SOW/sow.pdf) · [Client scope](../client-scope/client_scope.md) · [Product requirements](../PRD/prd.md) · [Technical requirements](../TRD/trd.md)

## 1. Actors and application areas

| Actor | Role in the workflow |
| --- | --- |
| End user | Signs up or logs in, gives consent through the agreed bank route, views balances and statements, filters expenses, and overrides assigned categories. |
| Authorized bank or Account Aggregator partner | Supplies the consent-based linking flow and available account data. Its coverage, consent terms, and limits govern what can be retrieved and refreshed. |
| K9Arobix | Secures the bank route, confirms permitted data use, agrees statement formats, supplies representative test data, and signs off after user acceptance testing (UAT). |
| Arobix AI Pvt Ltd | Delivers the client applications and shared backend, verifies data and access controls, supports client UAT, and deploys the application. |

The English-only core experience covers onboarding and login, bank linking, a combined balance dashboard, a bank statement view, and an expense statement with category overrides. The bank statement shows available income and expenditure. The expense statement supports spending analysis through category, period, and account filters. [SOW §§1–2](../SOW/sow.md#overview) · [SOW §4](../SOW/sow.md#responsibilities)

## 2. Functional requirements and workflows

### FRD-01 Platform and core experience

- Deliver a native Android application and a web dashboard with English-only core screens on a shared backend and API layer.
- Provide the Stage 1 user workflows on both surfaces, with device-supported biometric access on Android and standard authentication on the web.
- **Acceptance** — Review the core workflows on Android and web with the agreed test data. Verify the available balances, account statements, and expense results against that data on both surfaces.

### FRD-02 Onboarding and login

- **Entry** — A user opens the Android app or the web dashboard.
- **Sign-up** — The user completes onboarding and can sign up on either platform.
- **Login** — A registered user can authenticate on either platform. The web uses the agreed standard authentication method.
- **Outcome** — Successful login allows the user to access the financial features and data authorized for their account. Access controls apply to financial data requests.
- **Acceptance** — Demonstrate successful sign-up and login on Android and the web. Verify that protected financial data is available only to an authorized user.

### FRD-03 Android biometric access

- **Precondition** — The Android device supports biometrics and is configured according to the agreed login flow.
- **Behavior** — The user can log in using a biometric method supported by the Android device. Device capabilities determine the available biometric method.
- **Decision to confirm** — Supported devices and Android versions, biometric setup, and the experience when biometrics are unavailable, declined, or fail.
- **Acceptance** — Demonstrate successful biometric login on a supported Android device. Verify web login through the separately agreed web authentication flow.

### FRD-04 Consent-based bank linking

- **Preconditions** — The user is authenticated. K9Arobix has secured one authorized bank API or eligible Account Aggregator (AA) / FIU arrangement. The bank is within the partner’s agreed coverage, and the consent framework and intended use are permitted.
- **Primary flow**
  1. The user starts bank linking through the application.
  2. The user completes the agreed provider’s consent flow for the account data and permitted use.
  3. The system associates the linked account with the user based on the provider’s authorized result. The account is eligible for retrieval while consent remains valid.
- **Conditions** — Fetch activity requires valid consent. If consent is denied, incomplete, expired, or cannot be verified as valid, the system must withhold the affected fetch. The application’s status messages and any user action to restore valid consent depend on the agreed partner flow.
- **Acceptance** — In the partner’s available environment, demonstrate that linking works end to end with valid consent and that a request without valid consent leaves bank data unfetched. Partner production approval is required for live-bank launch.

### FRD-05 Balance and statement retrieval

- **Inputs** — The authenticated user’s linked account, consent valid for the requested retrieval, and the data the provider makes available.
- **Behavior** — Through the single agreed route, the system retrieves available balances and account statements under valid user consent and for permitted use. Balances feed the dashboard. Statements follow the agreed ingestion and normalization flow before they are used in the views.
- **Outcome** — The application shows results based on the account coverage and fields supplied by the provider. The same bank route supports initial retrieval and scheduled refreshes.
- **Acceptance** — Retrieve a representative account statement through the linked account in the partner’s available environment. Verify that the retrieved statement and available balance data correspond to that account.

### FRD-06 Combined account balance dashboard

- **Entry** — The authenticated user opens the dashboard. It uses authorized balance data available for that user.
- **Display** — Show the available account balances together in one view. Each displayed balance has its own correct **last-updated timestamp** based on the agreed provider timestamp semantics.
- **Outcome** — Users can see the balance and when it was last updated for each available account. Accounts may have different timestamps because balance freshness depends on the source.
- **Proposed for review** — If a refresh fails, an existing balance that may still be displayed keeps its previous value and timestamp. Treat a missing balance as unavailable so users can distinguish it from a reported zero. Agree on the display for accounts with no balance and for users with no connected account.
- **Acceptance** — Compare balances and timestamps to representative provider data for multiple accounts. Confirm the timestamp shown for each balance belongs to that account and reflects the agreed last-update meaning.

### FRD-07 Partner statement ingestion and reconciliation

- **Source** — Statements retrieved in one agreed partner format. The client and Arobix agree on the format before ingestion work begins.
- **Primary flow**
  1. Receive the statement data and associate it with the authorized account represented by the source.
  2. Ingest and normalize the source records using the agreed mapping for the statement views and expense categorization.
  3. Reconcile the imported records with source data. Use available source fields and agreed reconciliation checks to verify account association, dates, amounts, and income or expenditure direction where present.
  4. Make data that meets the agreed reconciliation criteria available to the applicable statement and categorization workflows.
- **Proposed for review** — Surface format and reconciliation failures for review. Agree on how to handle partially valid statements, replayed records, and overlapping statements. Repeat processing should preserve distinct transactions and avoid duplicate entries from a repeated source record.
- **Acceptance** — Ingest a representative partner statement and compare the normalized records with the agreed source data. Verify reconciliation before using the records to validate the statement views.

### FRD-08 Limited CSV import

- **Conditional** — Include CSV import only if one limited CSV format is agreed upfront.
- **Behavior** — Ingest and normalize data in that agreed format, associate the records with the appropriate account, and reconcile the imported records with the CSV source.
- **Decision to confirm** — Who submits a CSV and how, which fields the agreed format includes, how account association works, and how invalid or partially valid CSV data is handled. The agreed format and intake method determine the final workflow.
- **Acceptance** — If included, process a representative CSV in the agreed format and confirm the normalized records reconcile with the source. Use account and transaction data from the import to verify the applicable views.

### FRD-09 Bank statement view

- **Entry** — The user opens the bank statement view for available account data.
- **Behavior** — Show income and expenditure details from the account data available to the user. The displayed records and their direction must agree with the normalized statement data.
- **Decision to confirm** — The display fields available from the source, ordering, account navigation, and the empty state for an account without available statement records.
- **Acceptance** — With representative data containing both income and expenditure, verify that the visible records and their direction reconcile with the source for the corresponding account.

### FRD-10 Automatic expense categorization

- **Inputs** — Available transactions to be categorized, the fixed starter category list, and the categorization rules.
- **Behavior** — Use rules to assign transactions to starter categories. A managed LLM service assists categorization where its use is permitted and the client supplies access. A rules-only fallback must function when the LLM is unavailable.
- **Outcome** — Assigned categories are available in the expense workflow. The user can override an assignment. Workflow acceptance covers category assignment, overrides, and the fallback.
- **Decision to confirm** — The starter category list, rules for assigning categories, precedence between the rules and permitted LLM assistance, and handling when the rules cannot make an assignment.
- **Acceptance** — Verify rules assign the agreed starter categories on representative examples. Verify LLM assistance where permitted and accessible. Simulate its unavailability and verify that rules-only categorization still works.

### FRD-11 User category overrides

- **Preconditions** — The user is authorized to access the transaction and it has an assigned category.
- **Primary flow** — The user replaces the assigned category with another category from the agreed starter list. The expense view shows the resulting category after the change is applied.
- **Proposed for review** — Category filters use the saved override as the effective category. A later scheduled refresh or automatic classification preserves the override for the same transaction. Agree on how the app communicates a save failure.
- **Acceptance** — Override an assigned category on a representative expense and verify the changed category. For the proposed filter behavior, confirm the expense appears when filtered by its new category and drops from the previous category’s results.

### FRD-12 Expense statement and filters

- **Entry** — The user opens the expense statement using the available expense data for their account or accounts.
- **Available criteria**

  | Filter | Expected result |
  | --- | --- |
  | Category | Results match the selected expense category. |
  | Period | Results match the selected time period using the agreed transaction date and period rules. |
  | Account | Results match the selected account within the user’s authorized data. |

- **Proposed for review** — When multiple criteria are active, show expenses matching all active criteria. For example, selecting a category, a period, and an account returns expenses in that category within that period for that account. A filtered view with zero matches should make that result clear.
- **Decision to confirm** — Default view, available period options, the date field and period boundaries used for matching, and how users change or clear filters. Confirm the interaction when a category override changes whether a visible expense matches.
- **Acceptance** — Test each filter with records that differ by category, period, and account. Exercise date boundaries using the agreed rules. If combined filtering is agreed, test a case with one matching result and a case with zero matches.

### FRD-13 Scheduled refresh, caching, and retries

- **Preconditions** — The agreed route is available in the environment and bank data can be fetched under valid consent and permitted use.
- **Behavior** — Schedule refreshes for available account data, use caching, and retry eligible failures within the provider’s limits and consent validity. Apply the consent and provider limit checks to each scheduled fetch and retry.
- **Outcome** — Successfully refreshed balance data feeds the dashboard with the corresponding last-updated timestamp. The freshness users see depends on the provider and the last available update.
- **Decision to confirm** — Refresh cadence, provider rate limits, conditions eligible for retry, and how cached data is handled when consent changes or a provider refresh fails.
- **Acceptance** — Verify that scheduled retrieval and retries respect the provider’s limits and consent validity. Verify that dashboard timestamps correspond to the data available for each account following refresh.

### FRD-14 Access to financial data

- Apply role-based access controls to financial data and actions. The user can view and change only records they are authorized to access.
- Process bank and transaction data under valid consent and for permitted use. K9Arobix handles the data as the platform operator under applicable regulations and partner terms.
- **Acceptance** — Use representative records for separate users or accounts to verify that balance, statement, expense, and override workflows enforce access controls. Confirm encryption, monitoring, and backups are in place as part of the SOW acceptance checks. [SOW §3](../SOW/sow.md#technical) · [SOW §7](../SOW/sow.md#acceptance) · [SOW §13](../SOW/sow.md#ip)

## 3. UAT coverage and traceability

Use representative bank test data provided by K9Arobix. Include multiple linked accounts, income and expense transactions, and records that vary by date and category so the dashboard, statement views, and filters can be checked against the source. Assess conditional CSV and LLM behavior where the applicable conditions are met. [SOW §4](../SOW/sow.md#responsibilities) · [SOW §7](../SOW/sow.md#acceptance)

| UAT check | Functional requirements | PRD requirements | Evidence for acceptance |
| --- | --- | --- | --- |
| UAT-01 Access | FRD-01, FRD-02, FRD-03 | FR-01, FR-02 | Successful sign-up and login on both platforms, including supported biometrics on Android and standard web authentication. |
| UAT-02 Bank linking | FRD-04, FRD-05 | FR-03, FR-04 | End-to-end consent-based linking and statement retrieval through the agreed route in the partner’s available environment. |
| UAT-03 Balance dashboard | FRD-06 | FR-05 | Combined dashboard results checked against provider balances and the last-updated timestamp for each account. |
| UAT-04 Statement ingestion | FRD-07, FRD-08 | FR-06, FR-07 | Normalized records reconcile with the partner statement and the agreed CSV source if CSV is included. |
| UAT-05 Categorization | FRD-10, FRD-11 | FR-08, FR-09, FR-10 | Rules and permitted LLM assistance assign starter categories, overrides work, and rules-only fallback works when the LLM is unavailable. |
| UAT-06 Statement views | FRD-09, FRD-11, FRD-12 | FR-09, FR-11, FR-12 | Source records match the income and expenditure shown, and the expense results match category, period, and account filters. |
| UAT-07 Sync and security | FRD-04, FRD-13, FRD-14 | FR-13, OP-01, OP-02, OP-03 | Scheduled refreshes respect provider limits and consent validity. Access controls, encryption, monitoring, and backups are in place. |
| UAT-08 Formal sign-off | UAT demonstration and client confirmation | OP-06 | The designated client contact provides written approval by email or signed UAT report after the demonstration. |

### Worked example for statement and filter testing

Use illustrative account, period, and category labels when preparing the test. Replace them with values from the agreed formats, period rules, and starter categories during UAT.

| Record | Account | Period | Direction | Assigned category |
| --- | --- | --- | --- | --- |
| Expense A | Account 1 | Period 1 | Expenditure | Category X |
| Expense B | Account 1 | Period 1 | Expenditure | Category Y |
| Expense C | Account 1 | Period 2 | Expenditure | Category X |
| Expense D | Account 2 | Period 1 | Expenditure | Category X |
| Income A | Account 1 | Period 1 | Income | |

- In the bank statement for Account 1, check that the three listed expenses and the income record have the expected direction and reconcile with the source. In the expense statement, check the category, period, and account filters individually.
- If the proposed combined-filter behavior is agreed, select Category X, Period 1, and Account 1. Expense A is the only matching expense. Each of Expenses B, C, and D differs on one of the selected criteria.
- Change Expense A to Category Y. If the proposed override behavior is agreed, the original combined filter now returns zero matches. Selecting Category Y with the same period and account returns Expenses A and B.

## 4. Decisions to confirm before implementation or launch

| Area | Decision or dependency | Needed for |
| --- | --- | --- |
| Access and onboarding | Agreed sign-up inputs, web authentication method, and Android biometric eligibility and fallback behavior. | FRD-02, FRD-03 |
| Bank route | Authorized partner or bank API, supported launch banks, test environment access, provider consent flow, and production approval. | FRD-04, FRD-05, FRD-13 |
| Balance and statement semantics | Available balance and transaction fields, meaning and display of the last-updated timestamp, statement date and direction mapping, and how unavailable data is shown. | FRD-06, FRD-07, FRD-09, FRD-12 |
| Import and reconciliation | Agreed partner format and reconciliation checks. If CSV is included, confirm the one CSV format and how imports are submitted and associated with an account. | FRD-07, FRD-08 |
| Categories and expense view | Fixed starter category list, categorization rules, permitted LLM access, override behavior, and filter defaults and period rules. | FRD-10, FRD-11, FRD-12 |
| Sync and consent changes | Refresh cadence, provider limits, retry conditions, and permitted handling of previously fetched and cached data after consent changes. | FRD-04, FRD-06, FRD-13, FRD-14 |

K9Arobix confirms partner eligibility, launch-bank coverage, permitted use, and production approval. Arobix and K9Arobix agree on the applicable statement formats before ingestion work starts. If partner eligibility or access cannot be secured, the SOW calls for a written change request to statement-import-only scope. That scope change is subject to client approval and is recorded in a revised SOW. [SOW §4](../SOW/sow.md#responsibilities) · [SOW §5](../SOW/sow.md#implementation) · [SOW §9](../SOW/sow.md#change-request) · [SOW §11](../SOW/sow.md#assumptions)
