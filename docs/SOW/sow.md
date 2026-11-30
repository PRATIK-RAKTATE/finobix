**STATEMENT OF WORK**  
Arobix AI Pvt Ltd

# Personal Finance App — Stage 1 MVP

Android app and web dashboard for account balances and categorized expenses, built from bank SMS alerts read on the user's Android device and bill / transaction emails read from the user's mailbox with their consent (Project 03)

| | |
| --- | --- |
| SOW NO. | 000124 |
| CLIENT | K9Arobix |
| DATE | 28 Nov 2026 |
| VERSION | 1.1.0 (draft, pending Client approval) |
| SUPERSEDES | 1.0.0 dated 29 Oct 2026 |
| PROJECT NAME | Personal Finance App — Stage 1 MVP |

> **Revision note (v1.1.0):** Stage 1 no longer uses an Account Aggregator (AA) or bank API. Bank and expense data now comes from (a) bank and card SMS alerts read on the user's Android device and (b) bill, receipt and transaction emails read from the user's mailbox, both under explicit user consent. The AA route moves to Out of Scope (Section 10). This revision follows the Change Request process in Section 9. It takes effect only after the Client's written approval and, if commercials change, a revised quotation.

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

This Statement of Work ("SOW") defines the scope, deliverables, responsibilities, timeline and acceptance terms for the design and development of the **Personal Finance App — Stage 1 MVP**, commissioned by **K9Arobix** and executed by **Arobix AI Pvt Ltd**. It is issued against Arobix Quotation No. **A00064 (r2)** dated 29 Oct 2026, subject to any revision of that quotation arising from this change.

Stage 1 gives users a single view of their account balances and categorized expenses, through an Android app and a web dashboard on a shared backend. The data is derived from the user's own bank / card SMS alerts and bill / transaction emails, which the user explicitly permits the app to read. No bank or Account Aggregator connection is used in Stage 1.

1. **Connect**  
   Onboarding, login with biometric access, permission to read financial SMS on Android, and consent-based connection of the user's email mailbox.
2. **See**  
   A combined account balance dashboard built from balances reported in bank SMS / emails, each with the time it was last reported.
3. **Understand**  
   Expense categorization using rules and an LLM where permitted, with user overrides, plus a filterable expense statement.

<a name="scope"></a>

## 2. Scope & Deliverables

Arobix AI Pvt Ltd will deliver the following Stage 1 MVP modules:

| Module | Key Deliverables & Functionality |
| --- | --- |
| 1. Android App & Web Dashboard | English-only core screens on Android and web, served by a shared backend. SMS capture runs only in the Android app; the web dashboard shows the data synced from it and from email. |
| 2. Onboarding, Login & Biometric Access | User onboarding, login using the biometrics the Android device supports, and standard web authentication. |
| 3. SMS Capture & Parsing (Android) | With the user's runtime permission, read incoming and historical SMS on the device. Filter financial messages by sender ID on the device, exclude OTP and personal messages, and parse transaction and balance details for **the agreed list of launch banks / card issuers** using agreed message templates. Only parsed financial records are sent to the backend. Depends on Google Play approval of the SMS permission (Section 11). |
| 4. Email Connection & Parsing | Consent-based connection of **one email provider (Gmail)** using OAuth with read-only access. Identify bill, receipt and bank / card transaction emails from **the agreed list of senders**, and extract amount, date, merchant / biller and account details from the email body. Depends on Google OAuth verification of the restricted Gmail scope (Section 11). |
| 5. Combined Account Balance Dashboard | Balances per account as reported in the most recent SMS / email that contains a balance, each with the time that message was received. Accounts with no reported balance show transactions only. |
| 6. Ingestion, Normalization & De-duplication | Normalize SMS and email records into one transaction model. De-duplicate the same transaction arriving through both SMS and email. Limited CSV import in one format if that format is agreed upfront. |
| 7. Expense Categorization | Fixed starter categories, rules and an LLM service where permitted, with user overrides and a rules-based fallback. |
| 8. Expense Statement | Expense view filterable by category, period and account. |
| 9. Sync Scheduling & Backend APIs | Background SMS sync from the device, scheduled / push-based email sync within email provider quotas, caching and retries. Users can revoke SMS or email access at any time, and sync stops when they do. |
| 10. Data Protection & Operational Setup | Access controls, encryption, key management, secure storage of email OAuth tokens, monitoring, backups, CI/CD and environments. |
| 11. QA, Project Management & UAT | Requirements, architecture and database design; QA with representative SMS and email samples; UAT; project management and coordination. |

**Handover deliverables:** the Android app build, the production-deployed web dashboard and backend, the source code repository, architecture and database design documentation, the list of supported SMS / email templates, deployment and environment configuration notes, and a QA / UAT summary.

<a name="technical"></a>

## 3. Technical Requirements

### Platform

Native Android app and web dashboard, both in English, on a shared backend and API layer. SMS reading is available only on Android.

### Consent & Data Collection

- **SMS:** Read only after the user grants the Android SMS permission, with an in-app explanation shown first. Messages are filtered on the device; only financial messages from recognized sender IDs are parsed and uploaded. OTPs, personal messages and full message stores are not uploaded.
- **Email:** Read only after the user completes the email provider's OAuth consent, using the narrowest read-only scope available. Only emails matching the agreed sender list are processed. The user can disconnect the mailbox at any time, and the stored tokens are then deleted.
- The app shows a consent notice and privacy policy covering what is read, why, and how long it is kept, in line with the Digital Personal Data Protection Act, 2023 and Google Play / Google API policies.

### Data Freshness

Balances and transactions are only as current as the latest SMS or email received. The dashboard shows when each balance was last reported. Real-time or complete data is not guaranteed.

### Data Protection

Role-based access controls, encryption of financial data and OAuth tokens, key management, monitoring, backups, and separate environments with CI/CD.

### Categorization Quality

Rules with fixed starter categories, plus an LLM service where permitted. Users can override any category, and a rules-only fallback is available. No custom ML model training.

External integrations and what each one requires:

| Integration | Purpose | Requires from Client |
| --- | --- | --- |
| Android SMS permission (Google Play) | Reading bank / card SMS on the device | Google Play developer account; approval of the Play Permissions Declaration for SMS; published privacy policy |
| Gmail API (read-only, restricted scope) | Reading bill and transaction emails | Google Cloud project; OAuth consent screen and app verification; the third-party security assessment Google requires for restricted scopes, and its fees |
| LLM service (where permitted) | Expense categorization assistance | Service access and confirmation that sending masked transaction data to it is permitted |
| CSV import (optional, limited) | Statement import in one pre-agreed format | Agreement on the CSV format upfront |

**Engineering approach:** AI-assisted tooling supports coding, tests and documentation. The Arobix team validates parsed financial data, access controls, de-duplication and reconciliation of records, and categorization quality.

<a name="responsibilities"></a>

## 4. Client & Arobix Responsibilities

### K9Arobix (Client)

- Own the Google Play developer account and the Google Cloud project, and submit (with Arobix support) the Play SMS Permissions Declaration and the Gmail OAuth verification and security assessment. Submission should start in week one.
- Make sure the user-consent framework and the intended data use are permitted under the applicable regulations and platform policies, and publish the privacy policy.
- Confirm the list of launch banks / card issuers for SMS and the list of email senders (banks, billers, merchants) to support.
- Provide representative, anonymized SMS and email samples for each supported bank / sender for development, QA and UAT.
- Agree the CSV format, if required, before ingestion work starts.
- Procure and pay for all third-party services directly: Google Play and Google Cloud fees, the Gmail security assessment, LLM services, hosting and cloud infrastructure.
- Give timely feedback and approvals during reviews and UAT, and name a primary Point of Contact.

### Arobix AI Pvt Ltd (Vendor)

- Produce the requirements, architecture and database design.
- Design, develop and integrate the Android app, web dashboard and shared backend for the 11 modules in Section 2.
- Build SMS and email parsers for the agreed banks and senders, and integrate the Gmail API and the LLM service using the access the Client provides.
- Prepare the technical material for the Play SMS declaration and the Gmail verification (permission rationale, demo video, data-flow description).
- Validate parsed financial data, access controls, de-duplication and reconciliation of records, and categorization quality.
- Set up data protection controls, monitoring, backups, CI/CD and environments.
- Carry out QA with representative SMS and email samples, support UAT and deploy. Provide project management, coordination and regular progress updates.

**Communication & reporting:** Client POC — Karaan Handa. Arobix POC — Ashutosh Kurhe. The progress-update cadence and review channel will be agreed at kickoff.

<a name="implementation"></a>

## 5. Implementation & Deployment

Implementation follows a phased delivery approach. Google Play and Google API approvals run in parallel with development:

1. **Kickoff, Requirements & Approvals:** Confirm requirements, the launch bank / card list and the email sender list. Collect sample messages. Start the Play SMS declaration and Gmail verification in week one. Produce the architecture and database design.
2. **Foundation:** Build the shared backend, onboarding and login (with Android biometrics), the core Android and web screens, and the data protection setup.
3. **SMS & Email Ingestion:** Build on-device SMS capture and parsing, the Gmail connection and email parsing, normalization, de-duplication, and sync scheduling with caching and retries.
4. **Insights:** Build the combined balance dashboard, expense categorization with overrides, and the expense statement filters.
5. **QA & UAT:** Run QA with representative SMS and email samples, reconcile parsed records against the samples, review categorization quality, and run UAT with the Client.
6. **Deployment & Store Readiness:** Deploy to production environments. SMS reading goes live in the public Play Store build only after Google Play approves the SMS permission. Gmail reading opens to all users only after Google completes OAuth verification; until then it is limited to approved test users.

<a name="timeline"></a>

## 6. Timeline & Milestones

**Overall duration:** approximately 6–8 weeks of development from kickoff, to be reconfirmed in Arobix's impact assessment for this change, since parser effort depends on the number of banks and senders agreed. Google Play review of the SMS permission and Google's OAuth verification and security assessment for Gmail take time outside Arobix's control. Their timing is not a commitment from Google.

| Milestone | Name | Completion Output |
| --- | --- | --- |
| M1 | Kickoff & Design | Requirements, architecture and database design approved; bank / sender lists and sample messages agreed; Play and Gmail approval submissions started. |
| M2 | Foundation | Backend, onboarding and login with biometrics, core app and web screens, and data protection setup are working. |
| M3 | SMS & Email Ingestion | SMS capture and parsing, Gmail connection and parsing, normalization, de-duplication and sync scheduling are working for the agreed banks and senders. |
| M4 | Insights | Balance dashboard, categorization and expense statement are working. |
| M5 | QA, UAT & Deployment | QA with representative data, UAT sign-off and production deployment complete. |

**Note on delay dependencies:** A week-wise plan will be shared at kickoff and baselined once the Client approves it. If Google Play does not approve the SMS permission, SMS reading will not ship in the Play Store build, and the scope will be changed to email and statement / CSV import through the Change Request process. If Gmail verification is not completed, email reading stays limited to test users, or the scope will be changed to a user-forwarding inbox. Delays in approvals, sample data, Client inputs or UAT feedback will extend the schedule by a corresponding amount.

<a name="acceptance"></a>

## 7. Acceptance Criteria

Acceptance will be verified against the following criteria during UAT, using representative SMS and email samples:

- **Access:** Users can sign up and log in on Android (with device-supported biometrics) and on the web (standard authentication).
- **SMS Capture:** After granting permission, financial SMS from the agreed banks / card issuers are detected and parsed into transactions and balances. OTPs and non-financial messages are not uploaded. Revoking the permission stops capture.
- **Email Connection:** Users can connect and disconnect Gmail through OAuth consent. Emails from the agreed senders are detected and parsed. Disconnecting stops access and removes stored tokens.
- **Balance Dashboard:** Combined balances are displayed from the latest SMS / email that reports a balance, each with a correct last-reported timestamp.
- **Ingestion:** Parsed SMS and email records, and the agreed CSV format if in scope, are normalized. Duplicates arriving from both SMS and email are merged. Parsed records reconcile with the sample messages.
- **Categorization:** Transactions are assigned starter categories through rules and the LLM where permitted. Users can override categories, and the rules fallback works if the LLM is unavailable. Acceptance is based on this workflow working correctly, not on perfect automatic accuracy.
- **Expense Statement:** The expense statement filters correctly by category, period and account.
- **Sync & Security:** Background SMS sync and scheduled / push email sync work within provider quotas. Access controls, encryption, monitoring and backups are in place.
- **Formal Sign-off:** Written confirmation (email or a signed UAT report) from the Client's designated POC after a UAT demonstration.

<a name="pricing"></a>

## 8. Pricing & Payment Terms

**Commercial reference:** Fees, payment terms and taxes for this engagement are governed by Arobix Quotation No. **A00064 (r2)** dated 29 Oct 2026, or its revision if this change alters the commercials, and the Client's Purchase Order that references it. This SOW does not restate commercial figures.

- The quotation covers only the Stage 1 MVP scope in Section 2.
- The Client procures and pays for third-party services directly with each provider: Google Play and Google Cloud fees, the Gmail restricted-scope security assessment, LLM services, hosting and cloud infrastructure.
- Post-launch maintenance and support, later stages, the optional Stage 2-lite and any scope change are quoted separately (see Sections 9, 10 and 12).

<a name="change-request"></a>

## 9. Change Request Policy

Any feature, modification or integration outside the Stage 1 scope in Section 2, including the later-stage items in Section 10, follows this Change Request (CR) process:

- The Client sends a written request describing the change.
- Arobix AI Pvt Ltd assesses feasibility, including regulatory and platform-policy constraints, and shares an impact assessment covering scope, timeline and commercials.
- Work on a CR starts only after the Client's written approval and purchase authorisation.
- Approved CRs, including any scope change under Sections 6 and 11, are added to this SOW as a revised version.

<a name="out-of-scope"></a>

## 10. Out of Scope

The following are explicitly excluded from this SOW:

**Later stages (quoted separately if required):**

| Stage | Features |
| --- | --- |
| Stage 2 | Account Aggregator / bank API linking; bill capture with OCR and missing-bill reminders; additional email providers (Outlook, Yahoo, etc.); credit-card statement aggregation; hidden cash section. |
| Stage 2-lite (optional) | A reduced Stage 2 package, quoted separately. |
| Stage 3 | Card rewards and transfer recommendations. |
| Stage 4 | Investment recommendations, and SIP and lump-sum execution. |
| Platforms & Admin | iOS app, regional languages and a full admin panel. |

**Other exclusions:** parsers for banks, card issuers or senders not on the agreed lists; parsing of email attachments, including password-protected PDF statements; parsers for arbitrary PDFs or free-form messages; custom ML model training; more than one email provider; guaranteed complete or real-time data; ongoing maintenance and support after launch (see Section 12); independently commissioned audits other than the Gmail security assessment the Client procures; procurement of, and fees for, Google, LLM, hosting and cloud services.

**Not feasible (official restrictions):**

| Request | Reason | Feasible Alternative |
| --- | --- | --- |
| Reading SMS on iOS, or on Android without Google Play approval of the SMS permission | iOS gives apps no SMS access; Google Play restricts SMS permissions to approved uses. | Email parsing and user-uploaded statements / CSV. |
| Uploading the user's full SMS inbox or full mailbox | Goes beyond the minimum data the stated purpose needs, and conflicts with platform policy and data-protection principles. | On-device filtering; only financial messages from agreed senders are processed. |
| Reading all personal WhatsApp chats through the business API or by scraping | Not an established route, and prohibited by platform terms. | Bills or messages that users explicitly share with the business account. |
| Fetching complete personal PhonePe / Google Pay history through merchant payment APIs | No authorized all-history connector has been established for this project. | UPI debit SMS / emails from the user's bank, or exports provided by the user. |

<a name="assumptions"></a>

## 11. Assumptions, Dependencies & Limitations

### Assumptions

- One agreed list of launch banks / card issuers for SMS, and one agreed list of email senders.
- One email provider (Gmail).
- Representative, anonymized SMS and email samples for every supported template are provided by the Client.
- No custom ML training; parsing uses templates / rules, and categorization uses rules plus a managed LLM where permitted.
- English-only Android app and web dashboard.

### Dependencies

- Google Play approval of the SMS permission for the app's declared use.
- Google OAuth verification and the security assessment for the restricted Gmail read-only scope.
- Valid user consent (SMS permission and email OAuth) and permitted use under applicable regulations.
- LLM service access, where its use is permitted.
- Timely Client feedback during reviews and UAT.

### Limitations & re-scoping:

- Data is only as complete and current as the SMS and emails the user receives. Banks that do not send balances in alerts will show no balance. Messages deleted before the app is installed, or received while permission is revoked, may be missed.
- Banks and senders change message formats without notice; parsers cover the templates agreed and sampled during the project.
- Android versions and OEM-specific behaviour may restrict background SMS access or hide certain messages (for example OTPs) from non-default SMS apps.
- Expense categorization relies on user correction; perfect automatic accuracy is not guaranteed.
- Google Play and Google API review timelines are outside Arobix's control and are not provider commitments.
- If the SMS permission or Gmail verification is refused, the scope will be changed as described in Section 6 before the affected features are promised.

<a name="support"></a>

## 12. Warranty, Support & Maintenance

- **Bug-fix Warranty:** Defects against the agreed scope in Section 2, reported within **[TBD — confirm with client]** of production launch, will be fixed at no additional charge.
- **Post-launch Maintenance & Support:** Not included in this SOW. It can be quoted separately. Parser updates for bank / sender format changes after launch fall under maintenance.
- **Exclusions:** New features; changes to SMS or email formats by banks or senders after UAT; Google Play or Google API policy changes; LLM provider changes; third-party outages; and Android OS or device changes after launch are not covered by the warranty. They are handled under the Change Request policy.

<a name="ip"></a>

## 13. Intellectual Property & Data Ownership

- **Client Ownership:** Once the fees under Section 8 are paid in full, all custom source code, application assets and documentation created specifically for this app become the exclusive property of **K9Arobix**.
- **Pre-existing IP & Libraries:** Third-party open-source libraries, frameworks and pre-existing Arobix tools remain subject to their respective licences.
- **Third-party Services:** Google Play, Google APIs and LLM services are used under their providers' terms through accounts or arrangements held by the Client.
- **End-user Financial Data:** SMS, email and transaction data belongs to the end users and is processed only under their valid consent and for the stated purpose. As the operator of the platform, the Client is responsible for handling it in line with the applicable regulations and platform policies.

**Note:** If the Client's PO references the quotation, and the quotation references this SOW with a specific version, that SOW version shall be deemed approved upon issuance of the PO, even if the SOW signature is pending.

<a name="signoff"></a>

## 14. Approval & Sign-off

| | Client | Vendor |
| --- | --- | --- |
| Name | | |
| Designation | | |
| Signature | | |
| Date | | |
