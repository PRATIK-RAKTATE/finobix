# Personal Finance App Stage 1 MVP Non-Functional Requirements Document

| Project detail | Value |
| --- | --- |
| Project | Personal Finance App, Project 03 |
| Client | K9Arobix |
| Delivery partner | Arobix AI Pvt Ltd |
| Status | Draft for engineering and client review |
| Scope baseline | SOW 000124, v1.0.0, dated 29 October 2026 |

These requirements define how the native Android app, web dashboard, shared backend, and agreed integrations protect financial data, maintain reliable results, and support release and handover. The **requirements** reflect the Stage 1 SOW. The **verification checks** describe how QA and engineering can show that the requirements are met. The document identifies **proposed controls** and lists service-level and sizing targets for agreement. [Statement of Work](../SOW/sow.pdf) · [Product requirements](../PRD/prd.md) · [Functional requirements](../FRD/frd.md) · [Technical requirements](../TRD/trd.md)

## 1. Security, consent, and data protection

| ID | Requirement | Verification check |
| --- | --- | --- |
| NFR-01 | Enforce role-based access controls for financial data and actions. The shared backend applies access controls to balances, bank statements, expense results, and category overrides. | Use separate test users and accounts. Verify that an authorized user can perform the intended operation and that a user without permission receives neither the financial data nor the ability to modify it. |
| NFR-02 | Encrypt financial data. Document where data is stored or transferred and how the approved design protects it across the app, web, backend, and integration boundaries. | Review environment configuration and data flows. Verify encryption for the approved storage and transfer paths. Include applicable stores, caches, and backups in the review. |
| NFR-03 | Implement key management for financial-data protection. Document how keys are provisioned, accessed, and managed in each environment. | Review key configuration and authorized access. Verify that the application and operational roles use keys according to the environment design. |
| NFR-04 | Fetch bank data through the single authorized route only under valid user consent and for permitted use. Apply the consent restriction to initial retrieval, scheduled refreshes, and retries. | Test valid consent and an expired or otherwise invalid consent state using the agreed partner environment or a controlled test. Verify that the product withholds the fetch when consent is invalid, including when consent changes between scheduling and a retry. |
| NFR-05 | Process end-user bank and transaction data under valid consent and for permitted use. K9Arobix handles the data as platform operator under applicable regulations and partner terms. Any managed LLM assistance is conditional on permitted use and client-provided access. | Review the data flow and provider arrangements against the agreed use. Verify that the rules-only categorization path works when LLM access or permission is absent and that the system sends data to the service only within the approved use. |

**Proposed controls for review.** The TRD proposes encryption in transit and at rest, restricting key and service credential access by environment, and excluding financial payloads and credentials from ordinary logs and telemetry. Agree on the handling of raw statements, normalized records, caches, logs, and backups, including retention and access after consent changes. [SOW §3](../SOW/sow.md#technical) · [SOW §4](../SOW/sow.md#responsibilities) · [SOW §13](../SOW/sow.md#ip) · [TRD protection and operations](../TRD/trd.md#5-protection-and-operations)

## 2. Reliability, freshness, and data integrity

| ID | Requirement | Verification check |
| --- | --- | --- |
| NFR-06 | Run scheduled refreshes, caching, and retries within provider limits and consent validity. The agreed provider determines data coverage and available refresh frequency. | Exercise scheduled refreshes with valid consent, a provider limit, and a transient failure. Check that subsequent attempts respect the provider’s rules and that consent remains valid when each attempt runs. |
| NFR-07 | Show a correct last-updated timestamp for every balance shown in the dashboard. The timestamp follows the agreed semantics for the data source. | Use representative accounts with different update times. Compare each displayed balance and timestamp to the corresponding source fixture. Exercise an incomplete or failed refresh against the agreed display behavior. |
| NFR-08 | Reconcile normalized statement records with the agreed partner source. Apply the same requirement to the one pre-agreed CSV format if CSV import is included. | Compare normalized records to representative source data using the agreed fields and reconciliation rules. Include account association, date, amount, and income or expenditure direction where those fields are available. Investigate reconciliation discrepancies before acceptance. |
| NFR-09 | Keep rules-based categorization available when the LLM is unavailable. Support category correction by the user. Acceptance covers category assignment, overrides, and fallback behavior. | Exercise starter-category assignment under rules, test LLM assistance where permitted, and simulate service unavailability. Verify that the fallback assigns categories by rules and the user can override an assigned category. |

**Proposed failure handling for review.** Preserve a previously retrieved balance’s value and timestamp after failed refresh when that balance can still be shown under the applicable consent rules. Keep a missing balance distinguishable from a reported zero. Agree on source record identity and replay behavior so repeated processing produces a consistent statement. Preserve an accepted category override through refresh or reprocessing of the same record. [SOW §3](../SOW/sow.md#technical) · [SOW §7](../SOW/sow.md#acceptance) · [SOW §11](../SOW/sow.md#assumptions) · [TRD bank data flow](../TRD/trd.md#3-bank-data-flow-and-failure-handling) · [FRD workflows](../FRD/frd.md#2-functional-requirements-and-workflows)

## 3. Platform compatibility and consistency

| ID | Requirement | Verification check |
| --- | --- | --- |
| NFR-10 | Deliver English-only core screens on native Android and the web through a shared backend and API layer. Android biometric access follows supported device capability. Web access uses standard authentication. | Review the core workflows on Android devices and web browsers in the agreed test matrix. Verify English core screens, supported biometric access on Android, and standard web authentication. Check that available balances, timestamps, and statement or filter results match when both clients use the same authorized data. |

Agree on the minimum Android version, representative devices, supported browsers, and the behavior when Android biometrics are unavailable before baselining the test matrix. [SOW §§2–3](../SOW/sow.md#scope) · [SOW §7](../SOW/sow.md#acceptance) · [FRD workflows](../FRD/frd.md#2-functional-requirements-and-workflows)

## 4. Operations, recovery, and maintainability

| ID | Requirement | Verification check |
| --- | --- | --- |
| NFR-11 | Set up monitoring for the deployed application and backend. | Review the monitoring configuration and exercise representative conditions. Proposed signals include application availability, bank sync outcomes, reconciliation failures, LLM fallback, and backup status. Verify that support staff can distinguish application failures from provider failures using approved operational data. |
| NFR-12 | Set up backups for the agreed application data and environment. Document backup coverage and recovery steps in the deployment and environment notes. | Verify backup configuration and evidence that a backup completed. The TRD also proposes a test restore to verify that the documented procedure recovers the expected data in a controlled environment. |
| NFR-13 | Maintain separate environments with configuration and controls appropriate to each environment. Use the partner’s available environment for end-to-end integration testing. | Review environment boundaries, data access, and client or provider configuration. Confirm the environment used for bank testing and verify that production live-bank activation depends on partner approval. |
| NFR-14 | Set up CI/CD for the agreed deliverables and deployment environments. | Review the pipeline configuration and demonstrate the agreed build, test, and deployment steps. Verify that the Android build and deployed web/backend can be identified from the handover materials. |
| NFR-15 | Provide engineering documentation and handover artifacts sufficient to inspect the implementation and understand the deployed setup. | Confirm delivery of the Android app build, production-deployed web dashboard and backend, source repository, architecture and database design documentation, deployment and environment configuration notes, and QA and UAT summary. |
| NFR-16 | Validate financial data, access controls, imported-record reconciliation, and categorization using representative bank data. Support client user acceptance testing (UAT) and formal sign-off. | Retain a QA and UAT summary that identifies the environment, representative data used, verification outcomes, and agreed findings. Confirm written client approval by email or signed UAT report after the UAT demonstration. |

The SOW includes operational setup and a bug-fix warranty window to be agreed with K9Arobix. Post-launch maintenance and support can be quoted separately. Define monitoring and backup ownership as part of the environment and handover design. [SOW §2](../SOW/sow.md#scope) · [SOW §§3–4](../SOW/sow.md#technical) · [SOW §7](../SOW/sow.md#acceptance) · [SOW §12](../SOW/sow.md#support) · [TRD protection and operations](../TRD/trd.md#5-protection-and-operations)

## 5. Service levels and test conditions to agree

The SOW specifies provider-bounded refreshes, correct timestamps, and operational controls. Set numerical targets against the agreed workloads, environment, and partner limits. Use the proposed measures below to define the performance, availability, and recovery tests once those targets are agreed.

| Quality area | Proposed measure or test | Target or input to confirm |
| --- | --- | --- |
| Interactive response time | Measure 95th-percentile response time for the balance dashboard, bank statement retrieval from application data, expense filters, and saving a category override. Record end-to-end and application processing time where available. | Response-time target per workflow, representative client and network conditions, and data size. |
| Capacity | Exercise concurrent reads while scheduled sync and statement ingestion are running. Record throughput, failed requests, and effects on user-facing response time. | Expected concurrent users, accounts per user, statement volume, and peak refresh workload. |
| Sync processing and freshness | Measure scheduled attempt timing and elapsed time from successful provider retrieval to dashboard or statement availability. Record provider delays and available data age separately from application processing. | Provider limits, permitted refresh cadence, retry policy, and an expected processing time after successful retrieval. |
| Application availability | Track the availability of the app’s backend and web endpoints during an agreed measurement window. Record provider availability and its impact on live bank retrieval separately. | Availability target, measurement window, and treatment of planned maintenance and provider failures. |
| Backup and recovery | Measure what data is recoverable from a selected backup and the time needed to restore it in a controlled environment. | Backup frequency and retention, maximum acceptable data loss interval (RPO), and target recovery time (RTO). |
| Monitoring and alerting | Trigger an agreed failure and verify it is recorded and routed as designed. | Alert thresholds, notification channels, recipients, and escalation ownership. |
| Data protection policy | Review how financial data and credentials are handled across processing, storage, cache, telemetry, and backup. Verify the approved rules on each applicable path. | Key lifecycle, retention and deletion periods, access after consent changes, and approved fields for LLM processing if used. |

[SOW §3](../SOW/sow.md#technical) · [SOW §11](../SOW/sow.md#assumptions) · [TRD open engineering decisions](../TRD/trd.md#7-open-engineering-decisions)

## 6. Acceptance and traceability

| Requirement area | NFRs | Related PRD checks | Evidence |
| --- | --- | --- | --- |
| Access, encryption, keys, and consent | NFR-01, NFR-02, NFR-03, NFR-04, NFR-05 | UAT-01, UAT-02, UAT-07 | Access checks, encryption and key configuration review, consent scenarios, and permitted-use review. |
| Sync, balance freshness, and financial data integrity | NFR-06, NFR-07, NFR-08 | UAT-03, UAT-04, UAT-06, UAT-07 | Scheduled sync results, timestamp comparisons, and reconciliation against source data. |
| Categorization continuity and client compatibility | NFR-09, NFR-10 | UAT-01, UAT-05, UAT-06 | Rules-only fallback, category overrides, and Android and web coverage. |
| Operations, recovery, and release | NFR-11, NFR-12, NFR-13, NFR-14, NFR-15, NFR-16 | UAT-07, UAT-08 | Monitoring and backup evidence, environment and CI/CD review, handover artifacts, and written UAT sign-off. |

QA and UAT use representative bank data. End-to-end bank integration is verified in the partner’s available environment. Live-bank features can be enabled only after partner production approval. If the authorized route cannot be secured, follow the SOW change request process for statement-import-only scope. [SOW §5](../SOW/sow.md#implementation) · [SOW §7](../SOW/sow.md#acceptance) · [SOW §9](../SOW/sow.md#change-request) · [SOW §11](../SOW/sow.md#assumptions) · [PRD acceptance criteria](../PRD/prd.md#7-uat-and-acceptance-criteria)
