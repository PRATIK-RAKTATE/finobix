# Contributing

This repository contains the Stage 1 MVP for a personal finance app. The native Android app and web dashboard use a shared backend to show account balances, bank statements, and categorized expenses. Use the Stage 1 requirements and UAT cases to check changes that affect product behavior. [Product requirements](../PRD/prd.md) · [Functional requirements](../FRD/frd.md) · [Technical requirements](../TRD/trd.md) · [Non-functional requirements](../NFR/nfr.md) · [UAT plan](../UAT/uat.md)

## Branching and commits

1. Start a short-lived branch from the latest `main`. Use one branch per feature, fix, or documentation change.
2. Use a lowercase, hyphenated branch name with a prefix from the table. Add an issue or requirement ID when it helps reviewers find the context.
3. Keep commits focused on the change. Write an imperative message that describes the outcome, for example `Preserve balance timestamps after failed refreshes`.
4. Open a pull request into `main`. Merge after review, resolution of blocking feedback, and completion of the applicable checks. Keep unrelated cleanup in a separate branch.

| Prefix | Use | Example |
| --- | --- | --- |
| `feat/` | Stage 1 functionality | `feat/expense-category-filter` |
| `fix/` | Defects or regressions | `fix/balance-refresh-timestamp` |
| `docs/` | Documentation | `docs/uat-test-plan` |
| `test/` | Tests and fixtures | `test/statement-reconciliation` |
| `chore/` | Build, environment, CI/CD, or maintenance work | `chore/android-build-pipeline` |

## Code comments

- Explain why the code behaves a certain way when the reason is hard to infer. Use comments for provider constraints, consent checks, data reconciliation, and failure or retry behavior where the reasoning matters.
- Keep comments close to the relevant code. Use clear names and readable control flow for behavior that the code can already express.
- Document inputs, outputs, assumptions, or error behavior at shared boundaries when callers need that information. This is especially useful for provider mapping, statement normalization, and category overrides.
- Update comments when their behavior or assumptions change. Reference the relevant requirement or tracked issue when it supplies context future contributors need.
- Use sanitized examples in comments and fixtures. Keep credentials, account identifiers from real users, and raw financial records out of commits, comments, and shared review evidence.

For example, a retry comment can explain the need for a second consent check.

```text
// Check consent again because it can expire while a retry is queued.
```

## Pull requests and review comments

- Describe the user or operational impact and reference the affected requirement, UAT case, or issue when applicable.
- State what you verified and where. For Android or web behavior, include the relevant device or browser when it affects the result. For integration changes, record the test environment and use representative test data.
- Call out changes to provider contracts, consent handling, statement formats, migrations, or deployment configuration so reviewers can check the impact.
- In review comments, point to the specific behavior or line, explain why it matters, and distinguish a blocking issue from a suggestion or question. Record the resolution when the discussion changes an implementation decision.
- Run the relevant existing checks before requesting review. Include test results or sanitized evidence for behavior that requires a device, partner environment, or UAT walkthrough.

## Stage 1 constraints to check during review

- **Android and web** — Keep the English-language core flows consistent across the clients. Verify supported Android biometrics and standard web authentication when access behavior changes.
- **Bank linking and sync** — Use the single agreed authorized bank API or AA / FIU route. Verify valid consent and permitted use for fetches, including scheduled refreshes and retries. Respect provider limits. Live-bank activation requires provider production approval.
- **Balances and statements** — Preserve the meaning of each balance’s last-updated timestamp. Normalize statements in the agreed partner format and reconcile records against the source. Limited CSV import depends on an agreed format. Verify the bank statement’s income and expenditure and the expense filters for category, period, and account when affected.
- **Expense categorization** — Keep the fixed starter categories, rules-based fallback, and user overrides working. Use LLM assistance only where permitted and configured.
- **Data protection and operations** — Verify affected access controls, encryption, key management, monitoring, backups, environment configuration, and CI/CD. Update handover or QA notes when a change affects the deployed setup.

Use the written change request process for changes to the agreed scope. Record approved changes in the revised scope documentation. Stage 1 acceptance requires a UAT demonstration and written confirmation from the designated point of contact. [UAT plan](../UAT/uat.md)
