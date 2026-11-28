**STATEMENT OF WORK**  
Arobix AI Pvt Ltd

# Personal Finance App — Stage 1 MVP

Android app and web dashboard for account balances, bank statements and categorized expenses, with consent-based bank linking through an authorized Account Aggregator route (Project 03)

| | |
| --- | --- |
| SOW NO. | 000124 |
| CLIENT | K9Arobix |
| DATE | 29 Oct 2026 |
| VERSION | 1.0.0 |
| PROJECT NAME | Personal Finance App — Stage 1 MVP |

## Table of Contents

1. [Project Overview](#overview)
2. [Scope & Deliverables](#scope)
3. [Technical Requirements](#technical)
4. [Client & Arobix Responsibilities](#responsibilities)
5. [Implementation & Deployment](#implementation)
6. [Timeline & Milestones](#timeline)
7. [Acceptance Criteria](#acceptance)
8. [Pricing & Payment Terms](#pricing)
9. [Change Request Policy](#change-request)
10. [Out of Scope](#out-of-scope)
11. [Assumptions, Dependencies & Limitations](#assumptions)
12. [Warranty, Support & Maintenance](#support)
13. [Intellectual Property & Data Ownership](#ip)
14. [Approval & Sign-off](#signoff)

<a name="overview"></a>

## 1. Project Overview

This Statement of Work ("SOW") defines the scope, deliverables, responsibilities, timeline and acceptance terms for the design and development of the **Personal Finance App — Stage 1 MVP**, commissioned by **K9Arobix** and executed by **Arobix AI Pvt Ltd**. It is issued against Arobix Quotation No. **A00064 (r2)** dated 29 Oct 2026.

Stage 1 gives users a single view of their account balances, bank statements and categorized expenses, through an Android app and a web dashboard on a shared backend. Live bank access depends on an authorized bank API or an eligible Account Aggregator (AA) arrangement, valid user consent and permitted use.

1. **Connect**  
   Onboarding, login with biometric access, and consent-based bank linking and statement retrieval through one AA route.
2. **See**  
   A combined account balance dashboard with last-updated timestamps, and a bank statement view of income and expenditure.
3. **Understand**  
   Expense categorization using rules and an LLM where permitted, with user overrides, plus a filterable expense statement.

<a name="scope"></a>

## 2. Scope & Deliverables

Arobix AI Pvt Ltd will deliver the following Stage 1 MVP modules:

| Module | Key Deliverables & Functionality |
| --- | --- |
| 1. Android App & Web Dashboard | English-only core screens on Android and web, served by a shared backend. |
| 2. Onboarding, Login & Biometric Access | User onboarding, login using the biometrics the Android device supports, and standard web authentication. |
| 3. Consent-based Bank Linking & Statement Retrieval | Bank linking and account-statement retrieval through **one AA route**. This depends on an authorized bank API or eligible AA / FIU arrangement, valid consent and permitted use; supported banks and production approval are to be confirmed. |
| 4. Combined Account Balance Dashboard | Balances from available provider data, each with a last-updated timestamp. How current the data is depends on the source. |
| 5. Statement Ingestion & Normalization | Ingestion of **one agreed partner format**, plus a limited CSV import if its format is agreed upfront. |
| 6. Expense Categorization | Fixed starter categories, rules and an LLM service where permitted, with user overrides and a rules-based fallback. |
| 7. Expense Statement | Expense view filterable by category, period and account. |
| 8. Bank Statement View | Income and expenditure details for the account data available. |
| 9. Sync Scheduling & Backend APIs | Caching, retries and refreshes within provider limits and consent validity. |
| 10. Data Protection & Operational Setup | Access controls, encryption, key management, monitoring, backups, CI/CD and environments. |
| 11. QA, Project Management & UAT | Requirements, architecture and database design; QA with representative bank data; UAT; project management and coordination. |

**Handover deliverables:** the Android app build, the production-deployed web dashboard and backend, the source code repository, architecture and database design documentation, deployment and environment configuration notes, and a QA / UAT summary.

<a name="technical"></a>

## 3. Technical Requirements

### Platform

Native Android app and web dashboard, both in English, on a shared backend and API layer.

### Consent & Data Freshness

Bank data is fetched only under valid user consent and refreshed within provider limits and consent validity. The dashboard shows the last-updated time for each balance.

### Data Protection

Role-based access controls, encryption of financial data, key management, monitoring, backups, and separate environments with CI/CD.

### Categorization Quality

Rules with fixed starter categories, plus an LLM service where permitted. Users can override any category, and a rules-only fallback is available. No custom ML model training.

External integrations and what each one requires:

| Integration | Purpose | Requires from Client |
| --- | --- | --- |
| Account Aggregator / authorized bank API (one route) | Consent-based bank linking, balance and statement retrieval | Eligible AA / FIU arrangement or authorized bank API; confirmation of partner eligibility, supported banks and production approval |
| LLM service (where permitted) | Expense categorization assistance | Service access and confirmation that its use is permitted |
| CSV import (optional, limited) | Statement import in one pre-agreed format | Agreement on the CSV format upfront |

**Engineering approach:** AI-assisted tooling supports coding, tests and documentation. The Arobix team validates financial data, access controls, reconciliation of imported records and categorization quality.

<a name="responsibilities"></a>

## 4. Client & Arobix Responsibilities

### K9Arobix (Client)

- Secure an authorized bank API or an eligible AA / FIU arrangement, and confirm partner eligibility, supported launch banks and production approval. Partner onboarding should start in week one.
- Make sure the user-consent framework and the intended data use are permitted under the applicable regulations and partner terms.
- Provide representative bank test data for QA and UAT.
- Agree the partner statement format, and the CSV format if required, before ingestion work starts.
- Procure and pay for all third-party services directly: AA / partner usage, LLM services, hosting and cloud infrastructure.
- Give timely feedback and approvals during reviews and UAT, and name a primary Point of Contact.

### Arobix AI Pvt Ltd (Vendor)

- Produce the requirements, architecture and database design.
- Design, develop and integrate the Android app, web dashboard and shared backend for the 11 modules in Section 2.
- Integrate the agreed AA route and the LLM service using the access the Client provides.
- Validate financial data, access controls, reconciliation of imported records and categorization quality.
- Set up data protection controls, monitoring, backups, CI/CD and environments.
- Carry out QA with representative bank data, support UAT and deploy. Provide project management, coordination and regular progress updates.

**Communication & reporting:** Client POC — Karaan Handa. Arobix POC — Ashutosh Kurhe. The progress-update cadence and review channel will be agreed at kickoff.

<a name="implementation"></a>

## 5. Implementation & Deployment

Implementation follows a phased delivery approach. Partner onboarding runs in parallel with development:

1. **Kickoff, Requirements & Partner Onboarding:** Confirm requirements and start AA / partner onboarding in week one. Agree the partner statement format and the CSV format. Produce the architecture and database design.
2. **Foundation:** Build the shared backend, onboarding and login (with Android biometrics), the core Android and web screens, and the data protection setup.
3. **Bank Linking & Ingestion:** Build consent-based linking through the agreed AA route, statement retrieval, ingestion and normalization, and sync scheduling with caching and retries.
4. **Insights:** Build the combined balance dashboard, bank statement view, expense categorization with overrides, and the expense statement filters.
5. **QA & UAT:** Run QA with representative bank data, reconcile imported records, review categorization quality, and run UAT with the Client.
6. **Deployment & Live-bank Readiness:** Deploy to production environments. Live-bank features go live only after the partner grants production approval.

<a name="timeline"></a>

## 6. Timeline & Milestones

**Overall duration:** approximately 6–8 weeks of development from kickoff. AA / partner onboarding may take 2–3 months. That figure is an unconfirmed planning allowance, not a commitment from the provider. Live-bank launch depends on partner production approval.

| Milestone | Name | Completion Output |
| --- | --- | --- |
| M1 | Kickoff & Design | Requirements, architecture and database design approved; partner onboarding started; statement formats agreed. |
| M2 | Foundation | Backend, onboarding and login with biometrics, core app and web screens, and data protection setup are working. |
| M3 | Bank Linking & Ingestion | Consent-based linking, statement retrieval, normalization and sync scheduling are working on the partner's available environment. |
| M4 | Insights | Balance dashboard, statement view, categorization and expense statement are working. |
| M5 | QA, UAT & Deployment | QA with representative data, UAT sign-off and production deployment complete. |

**Note on delay dependencies:** A week-wise plan will be shared at kickoff and baselined once the Client approves it. If partner eligibility or access cannot be secured, the scope will be changed to statement import before any live-bank features are promised. Delays in partner onboarding, test data, Client inputs or UAT feedback will extend the schedule by a corresponding amount.

<a name="acceptance"></a>

## 7. Acceptance Criteria

Acceptance will be verified against the following criteria during UAT, using representative bank test data:

- **Access:** Users can sign up and log in on Android (with device-supported biometrics) and on the web (standard authentication).
- **Bank Linking:** Consent-based linking and statement retrieval work end-to-end through the agreed AA route on the partner's available environment. Production live-bank launch depends on partner production approval.
- **Balance Dashboard:** Combined balances are displayed from the available provider data, each with a correct last-updated timestamp.
- **Ingestion:** Statements in the agreed partner format, and the agreed CSV format if in scope, are ingested and normalized, and imported records reconcile with the source data.
- **Categorization:** Transactions are assigned starter categories through rules and the LLM where permitted. Users can override categories, and the rules fallback works if the LLM is unavailable. Acceptance is based on this workflow working correctly, not on perfect automatic accuracy.
- **Statements:** The expense statement filters correctly by category, period and account, and the bank statement view shows income and expenditure for the available data.
- **Sync & Security:** Scheduled refreshes respect provider limits and consent validity. Access controls, encryption, monitoring and backups are in place.
- **Formal Sign-off:** Written confirmation (email or a signed UAT report) from the Client's designated POC after a UAT demonstration.

<a name="pricing"></a>

## 8. Pricing & Payment Terms

**Commercial reference:** Fees, payment terms and taxes for this engagement are governed by Arobix Quotation No. **A00064 (r2)** dated 29 Oct 2026 and the Client's Purchase Order that references it. This SOW does not restate commercial figures.

- The quotation covers only the Stage 1 MVP scope in Section 2.
- The Client procures and pays for third-party services directly with each provider: AA / partner usage, LLM services, hosting and cloud infrastructure.
- Post-launch maintenance and support, later stages, the optional Stage 2-lite and any scope change are quoted separately (see Sections 9, 10 and 12).

<a name="change-request"></a>

## 9. Change Request Policy

Any feature, modification or integration outside the Stage 1 scope in Section 2, including the later-stage items in Section 10, follows this Change Request (CR) process:

- The Client sends a written request describing the change.
- Arobix AI Pvt Ltd assesses feasibility, including regulatory and partner constraints, and shares an impact assessment covering scope, timeline and commercials.
- Work on a CR starts only after the Client's written approval and purchase authorisation.
- Approved CRs, including any change to statement-import-only scope under Section 11, are added to this SOW as a revised version.

<a name="out-of-scope"></a>

## 10. Out of Scope

The following are explicitly excluded from this SOW:

**Later stages (quoted separately if required):**

| Stage | Features |
| --- | --- |
| Stage 2 | Bill capture, email / SMS parsing, OCR and missing-bill reminders; credit-card statement aggregation; hidden cash section. |
| Stage 2-lite (optional) | A reduced Stage 2 package, quoted separately. |
| Stage 3 | Card rewards and transfer recommendations. |
| Stage 4 | Investment recommendations, and SIP and lump-sum execution. |
| Platforms & Admin | iOS app, regional languages and a full admin panel. |

**Other exclusions:** parsers for arbitrary PDFs or emails; custom ML model training; more than one AA / partner route; guaranteed real-time data for every bank; ongoing maintenance and support after launch (see Section 12); independently commissioned audits; procurement of, and fees for, AA / partner, LLM, hosting and cloud services.

**Not feasible (official restrictions):**

| Request | Reason | Feasible Alternative |
| --- | --- | --- |
| Fetching bank statements without an authorized bank API or eligible AA arrangement and valid consent | Unrestricted access to arbitrary customer accounts cannot be promised. | A bank-approved API or eligible AA route, or statements uploaded by the user. |
| Reading all personal WhatsApp chats through the business API or by scraping | Not an established route, and prohibited by platform terms. | Bills or messages that users explicitly share with the business account. |
| Fetching complete personal PhonePe / Google Pay history through merchant payment APIs | No authorized all-history connector has been established for this project. | Authorized bank data or exports provided by the user. |

<a name="assumptions"></a>

## 11. Assumptions, Dependencies & Limitations

### Assumptions

- One agreed AA / partner route and one agreed partner statement format.
- Supported launch banks are confirmed with the partner.
- Representative bank test data is provided by the Client.
- No custom ML training; categorization uses rules plus a managed LLM where permitted.
- English-only Android app and web dashboard.

### Dependencies

- Authorized bank API or eligible AA / FIU arrangement, valid user consent and permitted use.
- Partner eligibility, supported banks and production approval.
- LLM service access, where its use is permitted.
- Timely Client feedback during reviews and UAT.

### Limitations & re-scoping:

- Bank data is shown with the freshness and coverage the authorized provider supports. Real-time data for every bank is not guaranteed.
- Expense categorization relies on user correction; perfect automatic accuracy is not guaranteed.
- Partner onboarding (estimated at 2–3 months) is outside Arobix's control and is not a provider commitment.
- If partner eligibility or access cannot be secured, the scope will be changed to statement import before any live-bank features are promised.

<a name="support"></a>

## 12. Warranty, Support & Maintenance

- **Bug-fix Warranty:** Defects against the agreed scope in Section 2, reported within **[TBD — confirm with client]** of production launch, will be fixed at no additional charge.
- **Post-launch Maintenance & Support:** Not included in this SOW. It can be quoted separately.
- **Exclusions:** New features, changes caused by the AA / partner or LLM provider (including API, consent or data-format changes), third-party outages, bank-side data gaps and Android OS or device changes after launch are not covered by the warranty. They are handled under the Change Request policy.

<a name="ip"></a>

## 13. Intellectual Property & Data Ownership

- **Client Ownership:** Once the fees under Section 8 are paid in full, all custom source code, application assets and documentation created specifically for this app become the exclusive property of **K9Arobix**.
- **Pre-existing IP & Libraries:** Third-party open-source libraries, frameworks and pre-existing Arobix tools remain subject to their respective licences.
- **Third-party Services:** AA / partner and LLM services are used under their providers' terms through accounts or arrangements held by the Client.
- **End-user Financial Data:** Bank and transaction data belongs to the end users and is processed only under their valid consent and for permitted use. As the operator of the platform, the Client is responsible for handling it in line with the applicable regulations and partner terms.

**Note:** If the Client's PO references the quotation, and the quotation references this SOW with a specific version, that SOW version shall be deemed approved upon issuance of the PO, even if the SOW signature is pending.

<a name="signoff"></a>

## 14. Approval & Sign-off

| | Client | Vendor |
| --- | --- | --- |
| Name | | |
| Designation | | |
| Signature | | |
| Date | | |
