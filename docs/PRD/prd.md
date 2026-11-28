# Personal Finance App Stage 1 MVP Product Requirements Document

| Project detail | Value |
| --- | --- |
| Project | Personal Finance App, Project 03 |
| Client | K9Arobix |
| Delivery partner | Arobix AI Pvt Ltd |
| Status | Draft for review |
| Scope baseline | SOW 000124, v1.0.0, dated 29 October 2026 |
| Quotation reference | A00064 (r2), dated 29 October 2026 |

The Stage 1 MVP gives users one place to see their available bank balances, review income and expenditure, and understand their spending through editable expense categories. It uses a native Android app and a web dashboard on a shared backend. Live bank data depends on an authorized integration route, valid user consent, permitted use, and partner production approval. [Statement of Work](../SOW/sow.pdf) · [Client scope summary](../client-scope/client_scope.md)

## 1. Product goals

- **Access financial information** — Let users sign up and log in on Android and the web and link supported bank accounts through one agreed route under valid consent.
- **Understand balances and transactions** — Show available balances together, display when each balance was last updated, and provide a bank statement view of income and expenditure.
- **Review and correct expense categories** — Assign starter categories, allow users to override them, and let users filter expenses by category, period, and account. [SOW §§1–2](../SOW/sow.md#overview)

## 2. Users and stakeholders

| Role | Responsibilities |
| --- | --- |
| End user | Signs up or logs in, consents to bank linking, reviews balances and statements, and filters or corrects categorized expenses. |
| K9Arobix, client and platform operator | Secures bank and service access, verifies permitted use and consent arrangements, supplies representative bank test data, agrees on import formats, and provides reviews and UAT sign-off. The client procures and pays providers directly for AA or bank partner usage, LLM services, hosting, and cloud infrastructure. Client contact is Karaan Handa. |
| Arobix AI Pvt Ltd, delivery partner | Designs and builds the app, dashboard, and shared backend. Integrates the agreed services, sets up operations, runs QA, supports UAT, and deploys. Arobix contact is Ashutosh Kurhe. |
| Bank or Account Aggregator (AA) partner | Provides the authorized integration route and the available bank data. The route’s coverage, data freshness, and refresh limits depend on the provider. Live launch requires the partner’s production approval. |

The parties agree on the progress-update cadence and review channel at kickoff. [SOW §4](../SOW/sow.md#responsibilities) · [SOW §11](../SOW/sow.md#assumptions)

## 3. User journeys

1. **Get access.** The user signs up and logs in on Android or the web. Android supports device-supported biometric login. The web uses standard authentication.
2. **Connect a bank.** The user provides consent through the agreed authorized route. Under valid consent and permitted use, the system links the account and retrieves available balances and statements.
3. **Check balances and statement activity.** The user opens the combined balance dashboard and checks the timestamp for each balance. The user can also view income and expenditure for the available account data in the bank statement view.
4. **Review categorized spending.** The user opens the expense statement and filters it by category, period, or account. The user can override an assigned category. If the LLM is unavailable, rules continue to assign categories. [SOW §§2–3](../SOW/sow.md#scope) · [SOW §7](../SOW/sow.md#acceptance)

## 4. Functional requirements

| ID | Requirement |
| --- | --- |
| FR-01 | Provide a native Android app and a web dashboard with English-only core screens. Both use the same backend and API layer. |
| FR-02 | Support user onboarding, sign-up, and login on Android and the web. Support biometric login using the biometrics available on the Android device and provide standard web authentication. |
| FR-03 | Link bank accounts through one agreed route using an authorized bank API or an eligible AA / FIU arrangement. The client confirms partner eligibility and supported launch banks. |
| FR-04 | Retrieve the available balances and account statements through the agreed route. Fetch bank data only under valid user consent and for permitted use. |
| FR-05 | Present available balances together in a combined dashboard. Display the correct last-updated timestamp for each balance. Coverage and freshness reflect the authorized provider’s data. |
| FR-06 | Ingest and normalize bank statements in one agreed partner format. Reconcile imported records against the source data. |
| FR-07 | Support limited CSV import in one format if that format is agreed upfront. Ingest and normalize the agreed CSV and reconcile the imported records against the source. |
| FR-08 | Assign transactions to a fixed set of starter categories using rules. Use a managed LLM service to assist categorization where permitted and where the client provides access. |
| FR-09 | Let users override any assigned category. |
| FR-10 | Provide a rules-only categorization fallback when the LLM is unavailable. |
| FR-11 | Provide an expense statement that users can filter by category, period, and account. |
| FR-12 | Provide a bank statement view that shows income and expenditure details for the available account data. |
| FR-13 | Schedule bank-data refreshes and provide caching and retries. Keep refreshes within provider limits and while user consent remains valid. |

[SOW §2](../SOW/sow.md#scope) · [SOW §3](../SOW/sow.md#technical) · [SOW §7](../SOW/sow.md#acceptance)

## 5. Data protection and operational requirements

| ID | Requirement |
| --- | --- |
| OP-01 | Enforce role-based access controls, encrypt financial data, and set up key management. |
| OP-02 | Set up monitoring, backups, separate environments, and CI/CD. |
| OP-03 | Process end-user bank and transaction data only under valid consent and for permitted use. The data belongs to end users. K9Arobix handles it as the platform operator under applicable regulations and partner terms. |
| OP-04 | Use the client’s arrangements or accounts for the AA or bank partner and any LLM service. Use each service under its provider’s terms. |
| OP-05 | Produce the requirements, architecture, and database design. AI-assisted tooling may support coding, tests, and documentation. Arobix validates financial data, access controls, imported-record reconciliation, and categorization quality. |
| OP-06 | Run QA with representative bank data, support client UAT, coordinate delivery, and give regular progress updates. |

[SOW §§2–3](../SOW/sow.md#scope) · [SOW §4](../SOW/sow.md#responsibilities) · [SOW §13](../SOW/sow.md#ip)

## 6. Dependencies and decisions to confirm

| Item | Decision or input required |
| --- | --- |
| Bank integration | K9Arobix secures one authorized bank API or eligible AA / FIU arrangement. Confirm partner eligibility, supported launch banks, and availability of the partner environment for end-to-end verification. Production enablement requires partner approval. |
| Consent and data use | K9Arobix confirms that the consent framework and intended processing are permitted under applicable regulations and partner terms. |
| Partner statement format | Agree on one format before ingestion work starts. |
| CSV import | Confirm whether to include limited CSV import. Agree on one CSV format upfront if included. |
| Expense categorization | Define the fixed starter category list. If LLM assistance is used, K9Arobix confirms permitted use and supplies service access. |
| Testing and reviews | K9Arobix provides representative bank test data and timely review and UAT feedback. |
| Warranty window | Confirm the duration with K9Arobix. The window starts at production launch and applies to reported defects against the agreed scope. |

The SOW defines the functional limits. The requirements and design work establishes the supported Android biometric behavior within device capabilities, the standard web authentication method, and the refresh schedule within partner limits and consent validity. [SOW §§3–4](../SOW/sow.md#technical) · [SOW §11](../SOW/sow.md#assumptions) · [SOW §12](../SOW/sow.md#support)

## 7. UAT and acceptance criteria

Run UAT with representative bank test data. Verify the bank integration end to end in the environment the agreed partner makes available. Categorization acceptance checks whether assignment, overrides, and fallback work correctly. [SOW §7](../SOW/sow.md#acceptance)

| Check | Requirement | Pass condition |
| --- | --- | --- |
| UAT-01 · Access | FR-01, FR-02 | Users can sign up and log in on Android and the web. Device-supported biometric login works on Android and standard authentication works on the web. |
| UAT-02 · Bank linking | FR-03, FR-04 | Users can link a bank under valid consent and retrieve account statements through the agreed route in the partner’s available environment. |
| UAT-03 · Balance dashboard | FR-05 | The dashboard shows combined balances from available provider data. Each displayed balance has the correct last-updated timestamp. |
| UAT-04 · Statement ingestion | FR-06, FR-07 | The agreed partner statement is ingested and normalized, and the imported records reconcile with the source. Apply the same checks to the agreed CSV format if CSV import is included. |
| UAT-05 · Categorization | FR-08–FR-10 | Transactions receive starter categories through rules and the LLM where permitted. Users can override categories. The rules-only fallback works when the LLM is unavailable. |
| UAT-06 · Statement views | FR-11, FR-12 | The expense statement filters correctly by category, period, and account. The bank statement view shows income and expenditure for the available data. |
| UAT-07 · Sync and security | FR-13, OP-01, OP-02 | Scheduled refreshes respect provider limits and consent validity. Access controls, encryption, monitoring, and backups are in place. |
| UAT-08 · Formal sign-off | OP-06 | After a UAT demonstration, the client’s designated contact confirms acceptance in writing by email or signed UAT report. |

## 8. Delivery, production readiness, and handover

Development is estimated at **6–8 weeks from kickoff**. Partner onboarding should begin in week one and runs in parallel with development. **2–3 months** is an unconfirmed planning allowance for partner onboarding. Arobix shares the week-by-week plan at kickoff and baselines it once the client approves. Delays in onboarding, test data, client inputs, or UAT feedback extend the schedule by the corresponding amount. [SOW §§5–6](../SOW/sow.md#implementation)

| Milestone | Completion criteria |
| --- | --- |
| M1 · Kickoff and design | Approve requirements, architecture, and database design. Start partner onboarding and agree on the applicable statement formats. |
| M2 · Foundation | The shared backend, onboarding, login with Android biometrics, core app and web screens, and data protection setup are working. |
| M3 · Bank linking and ingestion | Consent-based linking, statement retrieval and normalization, and scheduled sync work in the partner’s available environment. |
| M4 · Insights | The combined balance dashboard, bank statement view, categorization with overrides, and expense statement filters work. |
| M5 · QA, UAT, and deployment | QA with representative data, written UAT sign-off, and production deployment are complete. |

**Live-bank launch gate.** Enable live-bank features after the partner grants production approval. If partner eligibility or access cannot be secured, revise the scope to statement import before promising live-bank features. That revision follows a written change request, an Arobix feasibility and impact assessment, and written client approval and purchase authorization. The approved change is recorded in a revised SOW. [SOW §5](../SOW/sow.md#implementation) · [SOW §9](../SOW/sow.md#change-request) · [SOW §11](../SOW/sow.md#assumptions)

**Handover package**

- Android app build.
- Production-deployed web dashboard and shared backend.
- Source code repository.
- Architecture and database design documentation.
- Deployment and environment configuration notes.
- QA and UAT summary. [SOW §2](../SOW/sow.md#scope)
