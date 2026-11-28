# K9Arobix Stage 1 MVP — Current Proposed Scope

The Personal Finance App (Project 03) gives users one place to view account balances, bank statements, and categorized expenses. K9Arobix commissioned the Stage 1 MVP from Arobix AI Pvt Ltd under **SOW 000124, v1.0.0, dated 29 October 2026**, which references **Quotation A00064 (r2)** of the same date. [Client SOW PDF](../SOW/sow.pdf) · [Project overview](../SOW/sow.md#overview)

## Features and engineering

1. **Native Android app and web dashboard**
   - Deliver English-only core screens on both Android and the web.
   - Serve both platforms from a shared backend and API layer.
2. **Onboarding, sign-up, and login**
   - Enable users to sign up and log in on Android and the web.
   - Support login using the biometrics available on the Android device. Use standard authentication on the web.
3. **Consent-based bank linking and retrieval**
   - Link bank accounts and retrieve balances and account statements through one agreed route, using an authorized bank API or an eligible Account Aggregator (AA) / FIU arrangement.
   - Fetch bank data under valid user consent and for permitted use. The client and partner confirm launch-bank coverage and production approval.
4. **Combined account balance dashboard**
   - Show balances together using the data available from the provider.
   - Display a last-updated timestamp for each balance. Bank coverage and data freshness depend on what the provider supports.
5. **Statement ingestion and normalization**
   - Ingest and normalize statements in one agreed partner format.
   - Include limited CSV import in one format if the client and Arobix agree on that format upfront.
   - Reconcile imported records against the source data.
6. **Expense categorization**
   - Apply rules to assign transactions to a fixed set of starter categories, with assistance from a managed LLM service where its use is permitted and the client supplies access.
   - Let users override any assigned category. Provide a rules-only fallback when the LLM is unavailable.
7. **Expense statement**
   - Show categorized expenses and let users filter the view by category, period, and account.
8. **Bank statement view**
   - Show income and expenditure details for the available account data.
9. **Scheduled sync and backend APIs**
   - Schedule bank-data refreshes and implement caching and retries.
   - Keep scheduled refreshes within provider limits and the validity of user consent.
10. **Data protection and operational setup**
    - Set up role-based access controls, financial-data encryption, and key management.
    - Set up monitoring, backups, separate environments, and CI/CD.
11. **Requirements, design, QA, and project management**
    - Produce the requirements, architecture, and database design. Coordinate delivery and provide regular progress updates.
    - Use AI-assisted tooling to support coding, tests, and documentation. The Arobix team validates financial data, access controls, reconciliation of imported records, and categorization quality.
    - Run QA using representative bank data and support client user acceptance testing (UAT).

[Scope and deliverables](../SOW/sow.md#scope) · [Technical requirements](../SOW/sow.md#technical) · [Acceptance criteria](../SOW/sow.md#acceptance)

## Deployment and handover

- Android app build.
- Production-deployed web dashboard and shared backend.
- Source code repository.
- Architecture and database design documentation.
- Deployment and environment configuration notes.
- QA and UAT summary.

[Handover deliverables](../SOW/sow.md#scope) · [Deployment](../SOW/sow.md#implementation)

## Client and vendor responsibilities

### K9Arobix

- Secure the authorized bank API or eligible AA / FIU arrangement. Confirm partner eligibility, supported launch banks, and production approval. Partner onboarding should start in week one.
- Ensure the user-consent framework and intended data use are permitted under applicable regulations and partner terms.
- Provide representative bank test data for QA and UAT. Agree on the partner statement format and any CSV format before ingestion work starts.
- Provide LLM service access where applicable and confirm that its use is permitted.
- Procure and pay the providers directly for AA or partner usage, LLM services, hosting, and cloud infrastructure.
- Provide timely feedback and approvals during reviews and UAT, and designate a primary point of contact.

### Arobix AI Pvt Ltd

- Define requirements and produce the architecture and database design. Design, develop, and integrate the Android app, web dashboard, and shared backend across the 11 modules.
- Integrate the agreed bank route and the LLM service where permitted using the access the client provides.
- Set up data protection controls, monitoring, backups, CI/CD, and environments. Validate financial data, access controls, imported-record reconciliation, and categorization quality.
- Run QA with representative bank data, support UAT, deploy to production environments, and manage and coordinate the project.

Karaan Handa is the client point of contact and Ashutosh Kurhe is the Arobix point of contact. The parties agree on the progress-update cadence and review channel at kickoff. [Responsibilities and reporting](../SOW/sow.md#responsibilities) · [Integration requirements](../SOW/sow.md#technical)

## Delivery plan, timeline, and milestones

Development is estimated at **6–8 weeks from kickoff**. Bank partner onboarding runs in parallel, with **2–3 months** as an unconfirmed planning estimate. Its timing depends on the partner. Arobix shares a week-by-week plan at kickoff and sets the baseline once the client approves it. Delays in partner onboarding, representative test data, client inputs, or UAT feedback extend the schedule by a corresponding amount. [Timeline and dependencies](../SOW/sow.md#timeline) · [Partner onboarding limitations](../SOW/sow.md#assumptions)

| Milestone | Completion criteria |
| --- | --- |
| M1 — Kickoff and design | Requirements, architecture, and database design are approved. Partner onboarding has started. The partner statement format and any applicable CSV format are agreed. |
| M2 — Foundation | The shared backend, onboarding and login with Android biometrics, core Android and web screens, and data protection setup are working. |
| M3 — Bank linking and ingestion | Consent-based linking, statement retrieval, normalization, and scheduled sync with caching and retries are working in the partner’s available environment. |
| M4 — Insights | The combined balance dashboard, bank statement view, expense categorization with overrides, and expense statement filters are working. |
| M5 — QA, UAT, and deployment | QA with representative data, UAT sign-off, and production deployment are complete. |

Live-bank features go live after the partner grants production approval. If partner eligibility or access cannot be secured, the SOW calls for changing the scope to statement import through the change request process before promising live-bank features. [Implementation and deployment](../SOW/sow.md#implementation) · [Milestones](../SOW/sow.md#timeline) · [Dependencies and re-scoping](../SOW/sow.md#assumptions) · [Change request policy](../SOW/sow.md#change-request)

## UAT and acceptance

UAT uses representative bank test data. The SOW specifies these checks.

- **Access** — Users can sign up and log in on Android using device-supported biometric access and on the web using standard authentication.
- **Bank linking** — Consent-based linking and statement retrieval work end to end through the agreed route in the partner’s available environment.
- **Balances** — The dashboard shows combined balances from available provider data, with a correct last-updated timestamp for each balance.
- **Statement import** — Statements in the agreed partner format and any in-scope CSV format are ingested and normalized. Imported records reconcile with the source.
- **Categorization** — Rules assign starter categories, with LLM assistance where permitted. User overrides work, and the rules-only fallback works if the LLM is unavailable. Acceptance measures whether these workflows work correctly.
- **Statement views** — The expense statement filters correctly by category, period, and account. The bank statement view shows income and expenditure for the available data.
- **Sync and security** — Scheduled refreshes respect provider limits and consent validity. Access controls, encryption, monitoring, and backups are in place.
- **Formal sign-off** — After a UAT demonstration, the client’s designated point of contact provides written confirmation by email or signed UAT report. [Acceptance criteria](../SOW/sow.md#acceptance)

## Commercial terms, scope changes, and warranty

- **Fees and payment** — Quotation A00064 (r2) and the client purchase order that references it govern fees, payment terms, and taxes for the Stage 1 MVP. If the purchase order references the quotation and the quotation identifies a specific SOW version, issuance of the purchase order constitutes approval of that version, including while the SOW signature is pending. [Pricing and payment](../SOW/sow.md#pricing) · [SOW approval terms](../SOW/sow.md#ip)
- **Scope changes** — The client submits a written change request. Arobix assesses feasibility, including regulatory and partner constraints, and shares the impact on scope, timeline, and commercials. Work starts after written client approval and purchase authorization. Approved changes are recorded in a revised SOW. [Change request policy](../SOW/sow.md#change-request)
- **Bug-fix warranty** — Arobix fixes defects against the agreed scope at no additional charge when they are reported within the warranty window after production launch. The window length is TBD with the client. The SOW routes new features, AA or LLM provider changes, third-party outages, bank-side data gaps, and post-launch Android OS or device changes through the change request policy. Ongoing post-launch maintenance and support can be quoted separately. [Warranty, support, and maintenance](../SOW/sow.md#support)

## Intellectual property and financial data

- **Client ownership** — Once the fees are paid in full, the custom source code, application assets, and documentation created for the app become the exclusive property of K9Arobix. Pre-existing Arobix tools and third-party open-source libraries and frameworks remain subject to their respective licenses.
- **Third-party services** — AA or partner services and the LLM service are used under the providers’ terms through accounts or arrangements held by the client.
- **End-user financial data** — Bank and transaction data belong to the end users. The app processes that data under valid consent and for permitted use. K9Arobix is responsible for handling the data as platform operator in line with applicable regulations and partner terms. [Intellectual property and data ownership](../SOW/sow.md#ip)
