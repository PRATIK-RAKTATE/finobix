# Personal Finance App Stage 1 MVP Technical Requirements Document

| Project detail | Value |
| --- | --- |
| Project | Personal Finance App, Project 03 |
| Client | K9Arobix |
| Delivery partner | Arobix AI Pvt Ltd |
| Status | Draft for engineering review |
| Scope baseline | SOW 000124, v1.0.0, dated 29 October 2026 |

The native Android app and web dashboard use a shared backend for account access, consent-based bank linking, balance and statement retrieval, and expense categorization. The requirements below trace to the PRD and SOW. The logical design, API contracts, and failure-handling rules are proposed engineering details for review. Partner-specific behavior is resolved against the agreed provider’s contract. [Product Requirements Document](../PRD/prd.md) · [Statement of Work](../SOW/sow.pdf)

## 1. Technical requirements

| ID | Requirement | PRD reference |
| --- | --- | --- |
| TR-01 | Serve the English-only core screens on native Android and the web through one shared backend and API layer. | FR-01 |
| TR-02 | Support onboarding, sign-up, and login. Use device-supported biometric access on Android and standard authentication on the web. | FR-02 |
| TR-03 | Link accounts and fetch available balances and statements through one authorized bank API or eligible Account Aggregator (AA) / FIU route. Fetch bank data only under valid consent and for permitted use. | FR-03, FR-04, OP-03, OP-04 |
| TR-04 | Return available balances for the combined dashboard with a correct last-updated timestamp for each balance. | FR-05 |
| TR-05 | Ingest and normalize statements in one agreed partner format and reconcile imported records against the source. Support a single limited CSV format if agreed upfront. | FR-06, FR-07 |
| TR-06 | Assign fixed starter categories using rules with managed LLM assistance where permitted and available. Support user overrides and a rules-only fallback. | FR-08, FR-09, FR-10 |
| TR-07 | Provide an expense view with category, period, and account filters and a bank statement view showing income and expenditure for available account data. | FR-11, FR-12 |
| TR-08 | Schedule refreshes, cache data, and handle retries within partner limits and consent validity. | FR-13 |
| TR-09 | Enforce role-based access controls, encrypt financial data, and implement key management. Process end-user financial data under valid consent for permitted use. | OP-01, OP-03 |
| TR-10 | Set up monitoring, backups, separate environments, and CI/CD. | OP-02 |
| TR-11 | Produce the architecture and database design. Validate financial data, access controls, reconciliation, and categorization, and run QA and UAT with representative bank data. | OP-05, OP-06 |

[SOW §2](../SOW/sow.md#scope) · [SOW §3](../SOW/sow.md#technical) · [SOW §7](../SOW/sow.md#acceptance) · [SOW §13](../SOW/sow.md#ip)

## 2. Logical architecture

The backend owns access checks and data processing for both clients. The boxes below represent application responsibilities and external boundaries. The deployment topology and technology choices are open design decisions.

```mermaid
flowchart LR
    A[Native Android app] --> API[Shared backend API]
    W[Web dashboard] --> API
    API --> P[Account and statement processing]
    S[Scheduled refresh] --> P
    P --> B[Agreed bank or AA route]
    C[Agreed CSV import if included] --> P
    P --> D[(Application data store)]
    P --> K[Expense categorization]
    K --> D
    K -. Where permitted .-> L[Managed LLM service]
```

| Component | Responsibility |
| --- | --- |
| Android app and web dashboard | Handle user interaction for access, bank linking, balances, and statements. Android uses the device biometric capability. Both clients consume the shared API. |
| Backend API | Authenticate callers, enforce access to financial records, expose dashboard and statement reads, and validate category override requests. |
| Bank integration | Handle the agreed provider’s consent and account-linking flow. Retrieve balances and statements and interpret provider responses and limits. |
| Ingestion and normalization | Validate data against the agreed source format, associate it with the correct linked account, normalize transactions, and reconcile imports with source records. Reuse normalization for the agreed CSV format if included. |
| Scheduled refresh | Select eligible accounts, initiate fetches, apply retry policy, and record sync outcomes. |
| Expense categorization | Apply starter-category rules, use the permitted LLM service for assistance, and preserve user overrides when applying automated results. |
| Application data store and cache | Store the consent state, data needed by the views, categorization results, and sync state. Scope cached results to the authorized user and account. |

## 3. Bank data flow and failure handling

### Linking, fetching, and refreshing

1. Authenticate the user. Associate the provider’s linking result and consent reference with the correct user and account. Confirm the partner’s permitted consent states and validation mechanism during integration design.
2. Before each fetch, including a scheduled attempt or retry, check that the route is enabled for the environment, the consent permits the fetch, and the request fits the provider’s limits.
3. Retrieve available balance and statement data. Accept each returned balance with its agreed source and timestamp semantics. A failed refresh must preserve the previous balance and its original last-updated timestamp, subject to the applicable consent and retention policy.
4. Normalize returned statement records, reconcile them with the source, and make successfully ingested data available for statement and expense queries.
5. Record refresh success or failure independently of the balance timestamp. Schedule retries for retryable failures within the provider’s limits and recheck consent when the retry executes.

### Ingestion and reconciliation

- Document the agreed partner field mapping and version or format identifier, if supplied. Define how source account references, transaction dates, amounts, direction, and source record identifiers map to normalized records. Use the same agreed definitions for expense filters and the bank statement view.
- Validate the source format and account association before publishing normalized data. Define reconciliation checks against the available source records, including record counts and amounts where supported by the format. Make mismatches visible for QA and operational review.
- Use stable source identifiers where available, and agree on a deduplication rule when the source lacks them. Reprocessing the same source records must avoid creating duplicate statement entries or replacing user category overrides. Preserve distinct transactions that happen to share the same date and amount.
- If CSV import is agreed, validate that single format and reconcile imported records against the CSV source. Confirm the format and how imports enter the system before implementing it.

### Expected behavior when data is missing or delayed

| Condition | Proposed technical behavior |
| --- | --- |
| Consent is expired, revoked, or cannot be verified as valid | Stop the affected provider fetch and prevent retries from bypassing consent checks. Apply the agreed partner policy for reading or retaining previously fetched data. |
| Provider limits or transient errors delay a refresh | Defer or retry within the applicable limits. Preserve the timestamp of the last successfully retrieved balance. |
| Provider omits a balance | Treat it as unavailable and preserve the distinction between missing data and a reported zero balance. |
| A replay or overlapping refresh returns previously imported transactions | Reconcile using the agreed identity rule and keep statement results consistent across attempts. |
| A record fails normalization or reconciliation | Surface the failure for review and publish only results that meet the agreed reconciliation criteria. |
| LLM is unavailable or its use is unapproved | Continue with the rules-based categorization path. |
| A user overrides an automatically assigned category | Use the override as the effective category in the expense view and its filters. Preserve the override during refreshes and recategorization. |

[SOW §3](../SOW/sow.md#technical) · [SOW §7](../SOW/sow.md#acceptance) · [SOW §11](../SOW/sow.md#assumptions)

## 4. Logical data model and API contracts

### Data model

The following records describe data the design needs to represent. The physical schema, field types, keys, and data retention rules are part of the database design.

| Record | Key information and relationships |
| --- | --- |
| User | Application user identity and the access information needed for authentication and authorization. |
| Linked account | Belongs to a user and maps to an account reference from the agreed provider. |
| Consent | Relates the account link to provider consent evidence and the validity and permitted use needed to authorize fetches. |
| Balance | Relates to an account and carries the provider balance amount and the timestamp displayed as last updated. Preserve currency where supplied and use a representation that preserves monetary precision. |
| Statement transaction | Relates to an account and contains the normalized date, amount, income or expenditure direction, and source reference needed for reconciliation. |
| Expense category and assignment | References a fixed starter category and a transaction. Track the automatic assignment and any user override so the effective category is unambiguous. |
| Import and refresh result | Records the source, affected account, outcome, and information needed to reconcile an import or diagnose a refresh. |

### Shared API operations

| Operation | Contract to define |
| --- | --- |
| Sign up and log in | Account identity, authenticated session behavior, standard web authentication, and Android biometric login behavior. |
| Start and complete bank linking | Link the result from the agreed provider to the authenticated user and apply the provider’s consent contract. |
| Read combined balances | Return available account balances and the last-updated timestamp for each balance. |
| Read bank statement | Return income and expenditure for the authorized account data. |
| Read expense statement | Apply category, period, and account filters to the authorized data using the effective expense category. |
| Override an expense category | Validate the transaction belongs to the requesting user and the selected category is valid. Return the resulting effective category. |

Define request and response schemas, identifiers, error responses, timestamp and period semantics, and the handling of unavailable data as part of the API design. Use the same semantics on Android and the web. The provider callback or equivalent follows the agreed partner contract.

## 5. Protection and operations

| Area | Technical baseline |
| --- | --- |
| Authentication and access | Use device-supported biometric access on Android and standard web authentication. Enforce roles and account ownership on the backend for protected operations. Validate the user-to-account mapping before serving data or accepting an override. |
| Encryption and key management | Encrypt financial data and document protection in transit and at rest, key access, and key management procedures in the environment design. |
| Consent and third-party processing | Verify the permitted use of data for the bank integration and LLM service. Send financial data to an LLM only within the permission and input rules agreed with K9Arobix. Use the client’s provider accounts or arrangements and approved service credentials. |
| Environment separation and CI/CD | Maintain separate environments with environment-specific configuration, service credentials, and deployment controls. Automate build, test, and deployment steps through CI/CD. |
| Monitoring | Monitor application availability, provider sync outcomes, import or reconciliation failures, LLM fallback, and backup status. Design logs and telemetry to avoid exposing financial records or service credentials. |
| Backups | Protect backups that contain financial data. Document backup scope, retention, and restore steps and verify a restore as part of technical readiness. |

K9Arobix operates the platform and handles end-user financial data under applicable regulations and partner terms. Keep the handling of cached data, imports, logs, and backups aligned with the agreed retention and consent policy. [SOW §3](../SOW/sow.md#technical) · [SOW §4](../SOW/sow.md#responsibilities) · [SOW §13](../SOW/sow.md#ip)

## 6. Technical verification and release

| Area | Representative verification | PRD checks |
| --- | --- | --- |
| Client access | Sign up and log in on Android and the web. Verify device-supported biometrics and that the backend enforces user and account scope. | UAT-01, UAT-07 |
| Consent and bank retrieval | Link and retrieve statements end to end in the partner’s available environment. Verify that an invalid consent state prevents new fetches, including retries. | UAT-02, UAT-07 |
| Balances | Compare displayed balances and timestamps to the agreed provider data. Verify that a failed or incomplete refresh does not mark previous data as current. | UAT-03 |
| Ingestion and statement views | Reconcile normalized partner records and the agreed CSV when included. Repeat an import and verify consistent results. Check income and expenditure and each expense filter against representative records. | UAT-04, UAT-06 |
| Categorization | Verify rule assignment, permitted LLM assistance, user overrides, and the rules-only fallback when the LLM is unavailable. Confirm the effective category drives the category filter. | UAT-05, UAT-06 |
| Operations | Verify provider limit handling, access controls, financial-data encryption, monitoring, backups, environment separation, and CI/CD. | UAT-07 |
| Acceptance | Demonstrate UAT with representative bank data and capture written client sign-off by email or signed UAT report. | UAT-08 |

The release handover includes the Android app build, the production-deployed web dashboard and backend, the source code repository, architecture and database design documentation, deployment and environment configuration notes, and the QA and UAT summary. **Live-bank enablement requires the partner’s production approval.** If partner eligibility or access cannot be secured, move to statement-import-only scope through the SOW change request process. [SOW §2](../SOW/sow.md#scope) · [SOW §5](../SOW/sow.md#implementation) · [SOW §7](../SOW/sow.md#acceptance) · [SOW §9](../SOW/sow.md#change-request) · [SOW §11](../SOW/sow.md#assumptions)

## 7. Open engineering decisions

| Topic | Decision to confirm |
| --- | --- |
| Bank partner and consent | Authorized route, launch-bank coverage, credentials and environments, partner consent states and validity checks, available data, and production approval. |
| Provider contracts and sync | Statement format, account and transaction identifiers, date and timestamp meanings, refresh cadence, rate limits, retry policy, and cache behavior. |
| CSV | Whether limited import is included, the single accepted format, and how imports are submitted. |
| Categorization | Starter category list and rules, permitted LLM service and inputs, and the mapping from service output to valid starter categories. |
| Client access and shared API | Android device and biometric support, standard web authentication method, session behavior, and concrete API contracts. |
| Infrastructure | Hosting and environments, backend and storage technologies, CI/CD setup, monitoring and alert ownership, and backup and restore targets. |
| Financial-data handling | Approved storage for raw and normalized data, cache access after consent changes, retention and deletion rules, encryption design, and access roles. |

Confirm partner and data decisions with K9Arobix and the provider. Arobix produces the architecture and database design as part of kickoff and design. [SOW §4](../SOW/sow.md#responsibilities) · [SOW §6](../SOW/sow.md#timeline) · [SOW §11](../SOW/sow.md#assumptions)
