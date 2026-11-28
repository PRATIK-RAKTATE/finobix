# Personal Finance App Stage 1 MVP User Acceptance Testing

| Project detail | Value |
| --- | --- |
| Project | Personal Finance App, Project 03 |
| Client | K9Arobix |
| Delivery partner | Arobix AI Pvt Ltd |
| Scope baseline | SOW 000124, v1.0.0, dated 29 October 2026 |
| Document status | Test plan and sign-off template |
| Test execution | Pending |

Use this plan to demonstrate and verify the eight Stage 1 acceptance criteria. Run the applicable cases with representative bank test data, record actual results and evidence, and capture the client’s written decision after the UAT demonstration. [SOW acceptance criteria](../SOW/sow.md#acceptance) · [PRD acceptance criteria](../PRD/prd.md#7-uat-and-acceptance-criteria) · [Functional requirements](../FRD/frd.md) · [Non-functional requirements](../NFR/nfr.md)

## 1. Participants and test setup

| Participant | Responsibility |
| --- | --- |
| K9Arobix and designated contact Karaan Handa | Provide representative bank test data, confirm the agreed scope and dependencies, participate in UAT, and provide written confirmation of the acceptance decision. |
| Arobix AI Pvt Ltd and delivery contact Ashutosh Kurhe | Prepare the build and test environment, demonstrate the workflows, provide technical and reconciliation evidence, record findings, and support retesting. |

Record the Android build, Android device and version, web build and browser, shared backend build, app environment, partner environment, test window, tester names, and test dataset reference for each run. Record a new run or retest against the build actually tested. [SOW responsibilities](../SOW/sow.md#responsibilities)

| Prerequisite | What to have ready |
| --- | --- |
| Client access | A native Android test build, a device with supported biometrics configured for the agreed flow, the web dashboard with standard authentication, and the shared backend. |
| Bank route | The single agreed authorized bank API or AA / FIU route, supported test bank accounts, a working partner environment, and the consent conditions needed for the linking and sync cases. Record partner production approval separately. |
| Financial test data | At least two accounts with known balances and different last-updated times, and statements containing income and expenditure across accounts, periods, and categories. Keep the source statements and expected balance timestamps available for comparison. |
| Access-control data | Two test users with separate financial records so the team can verify that protected reads and category changes stay within the authorized account scope. |
| Statement and expense settings | One agreed partner statement format, reconciliation checks, fixed starter categories, and the agreed date and period rules. The FRD worked example can be adapted to the representative dataset. |
| CSV and LLM | Confirm whether one limited CSV format is agreed for UAT. Confirm whether LLM use is permitted and access is provided. Prepare a controlled way to demonstrate the rules-only path. |
| Operational evidence | Refresh scheduling and retry observations, provider limits, access-control results, and evidence that financial-data encryption, monitoring, and backups are in place. |

Mark a case **Blocked** when an in-scope dependency prevents execution. Mark a conditional case or review check **Not applicable** when it falls outside the confirmed test scope. Record the reason in either case. Demonstrate bank linking and statement retrieval end to end in the partner’s available environment. [SOW dependencies](../SOW/sow.md#assumptions) · [FRD worked example](../FRD/frd.md#worked-example-for-statement-and-filter-testing)

## 2. Test cases

Use the same representative data on Android and the web where both clients show the workflow. Record the platform and evidence for each applicable run. Cases marked **Review check** cover proposed behavior and enter acceptance only if the parties agree to that behavior.

### UAT-01 Access

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-01A · Android sign-up and login | Open the Android app. Complete sign-up with the agreed test inputs. Return to the login flow and authenticate. | The user can sign up and sign in on Android. The authenticated user reaches the core experience in English. |
| UAT-01B · Android biometrics | Use a device with supported biometrics configured. Follow the agreed biometric login flow and authenticate using the device. | Device-supported biometric login succeeds for the test user. |
| UAT-01C · Web sign-up and login | Open the web dashboard. Complete sign-up and authenticate using the agreed standard web login method. | The user can sign up and sign in on the web. The authenticated user reaches the core experience in English. |

### UAT-02 Consent-based bank linking and statement retrieval

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-02A · Link and retrieve end to end | Sign in. Start linking for a supported bank in the agreed partner environment. Complete the partner’s consent flow. Retrieve the statement for the linked test account and compare its account reference with the fixture. | Linking and statement retrieval succeed through the single agreed route under valid consent. The returned statement corresponds to the linked account. |
| UAT-02B · Retrieval without valid consent | In the agreed partner environment or a controlled QA setup, attempt retrieval in a denied, incomplete, expired, or otherwise invalid consent state that the test setup supports. | The system withholds the bank fetch. Record the consent condition exercised and the evidence that the fetch was withheld. |

### UAT-03 Combined balance dashboard

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-03A · Balances and timestamps | Open the balance dashboard after retrieval. Compare the displayed accounts, balances, and last-updated timestamps with the corresponding provider fixture. Use at least two accounts with different update times. | Available balances appear together. Each balance and timestamp match the corresponding source data and the agreed timestamp semantics. |
| UAT-03B · Failed or incomplete refresh | **Review check.** With an existing balance, exercise an agreed failed or incomplete refresh scenario. Reopen the dashboard and compare the shown timestamp with the previous one. | Where previously fetched data can still be shown, the prior balance keeps its original last-updated timestamp. The display follows the agreed behavior for unavailable balances. |

### UAT-04 Statement ingestion and reconciliation

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-04A · Partner format | Ingest the representative statement in the agreed partner format. Compare normalized records with the source using the agreed reconciliation checks, including account, date, amount, and direction where supplied. | The statement is ingested and normalized. The imported records reconcile with the source. |
| UAT-04B · Limited CSV | **Conditional.** Submit a representative file through the agreed intake method using the single agreed CSV format. Compare normalized records with the source CSV. | The test CSV is ingested and normalized. The imported records reconcile with the CSV and associate with the intended account according to the agreed rules. |
| UAT-04C · Repeated import | **Review check.** Reprocess the same representative source records using the agreed replay behavior. Compare the resulting statement with the prior result and the source. | Reprocessing keeps the statement consistent and avoids duplicate entries for the same source records under the agreed identity rule. |

### UAT-05 Categorization, overrides, and fallback

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-05A · Starter rules | Process representative expenses matching agreed categorization rules. Inspect their assigned categories. | Rules assign valid starter categories and the expense workflow shows the assignments. |
| UAT-05B · LLM assistance | **Conditional.** With permitted use and client-provided access, process the agreed LLM test examples. Review the allowed test evidence and the resulting categories. | The permitted service assists the categorization flow and the recorded results use agreed starter categories. |
| UAT-05C · Override | Select a categorized expense. Replace its category with another agreed starter category. Reopen or refresh the relevant expense view after the change is applied. | The expense view reflects the user’s chosen category. |
| UAT-05D · Rules-only fallback | Exercise the rules-only path in the agreed test configuration. Where the LLM integration is enabled, simulate its unavailability in the test environment and process a representative expense. | The rules-only path remains usable and assigns the expected starter category for the selected fixture. |

Assess the assignment, override, and fallback workflows against the agreed examples. [SOW categorization acceptance](../SOW/sow.md#acceptance)

### UAT-06 Statement views and filters

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-06A · Income and expenditure | Open the bank statement for a fixture account with both income and expenditure. Compare the records shown with the normalized source. | The bank statement shows the available income and expenditure for the account with the correct direction. |
| UAT-06B · Category filter | Open the expense statement. Select a category from the fixture and compare the results with the expected expenses for that category. | Results match the selected category. |
| UAT-06C · Period filter | Select a period with fixture records inside and outside it. Where available, exercise a record on a period boundary. | Results match the selected period using the agreed date and boundary rules. |
| UAT-06D · Account filter | Select each of two fixture accounts and compare the displayed expenses with the expected set for the selection. | Results match the selected account. |
| UAT-06E · Combined filters and override | **Review check.** Use the FRD worked example or an equivalent fixture. Select a category, period, and account to return one matching expense. Override that expense to another category and repeat the searches. | The original filter returns the expected matching expense before the override. After the override, the expense appears under its new category according to the agreed filter behavior. |

### UAT-07 Scheduled sync and security controls

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-07A · Scheduled refresh | With valid consent in the agreed test environment, observe a scheduled refresh and compare the result with the available provider data. | The eligible refresh runs within the agreed limits. Returned data and timestamps reflect the corresponding account’s available update. |
| UAT-07B · Provider limits and retries | Exercise a transient or rate-limit response in the test setup. Inspect the timing of subsequent attempts and the applicable provider policy. | Retries and deferred attempts stay within the provider’s limits and follow the agreed refresh policy. |
| UAT-07C · Consent changes before a retry | Queue a refresh or retry in a controlled test. Make consent invalid before the next attempt and observe the outcome. | The pending operation respects consent validity at execution time and the affected provider fetch is withheld. |
| UAT-07D · Role-based access | Use the two separate test users. Verify that each can access their authorized balances, statements, and expenses. Attempt protected reads and a category override through the test setup for a record outside the user’s access. | Each user can act within their permissions. Requests outside those permissions expose no financial record and leave the other user’s data unchanged. |
| UAT-07E · Encryption | Review evidence from the tested environment that financial-data encryption is in place. Check the evidence against the approved design and review key management as part of the technical supporting evidence. | The tested financial-data paths are protected according to the approved encryption design. |
| UAT-07F · Monitoring and backups | Review monitoring configuration and an observed operational signal. Review the backup configuration and evidence of a completed backup in the applicable environment. | Monitoring and backups are in place. Attach evidence to the UAT summary. |

### UAT-08 Client demonstration and written sign-off

| Case | Steps | Expected result |
| --- | --- | --- |
| UAT-08A · Demonstration and confirmation | Demonstrate the in-scope Stage 1 workflows, present results and open findings, and record the decision of the client’s designated contact. | Formal acceptance is evidenced by written confirmation from the client’s designated contact after the demonstration, by email or signed UAT report. |

## 3. Execution and defect records

Record **Pass** when the observed result meets the expected result. Record **Fail** when it differs. Use **Blocked** when a prerequisite prevents testing, **Not applicable** for conditional cases and review checks outside the confirmed test scope, and **Not run** for an applicable case awaiting execution. Preserve the original result and record the retest separately against its build. Keep sensitive financial data and credentials out of shared evidence.

| Case ID | Build and platform | Test date and tester | Actual result | Status | Evidence or issue ID |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

For a failed or blocked case, record the affected workflow, build and environment, expected and observed behavior, business impact, and evidence. Assign an owner and record the fix, retest result, or agreed disposition.

| Issue ID | Case ID | Impact and description | Owner | Disposition and retest |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

## 4. UAT summary and client sign-off

Complete the fields after the demonstration. Attach the result log, unresolved issues, and any agreed exclusions or scope changes. Review remaining failures and blockers with the client before recording the acceptance decision.

| Field | Record |
| --- | --- |
| Tested builds and environments |  |
| Test window and demonstration date |  |
| Dataset and result log references |  |
| Results by status |  |
| Outstanding findings and agreed disposition |  |
| Conditional cases and scope decisions |  |
| Client acceptance decision |  |
| Client approver name and role |  |
| Date and signature or confirmation email reference |  |

Track partner production approval separately from UAT sign-off. Enable live-bank features only after the partner grants production approval. If partner eligibility or access cannot be secured, a change to statement-import-only scope follows the written change request process and is recorded in a revised SOW. [SOW deployment](../SOW/sow.md#implementation) · [SOW sign-off requirements](../SOW/sow.md#acceptance) · [SOW change request policy](../SOW/sow.md#change-request)
