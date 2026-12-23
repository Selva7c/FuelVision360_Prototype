# FuelVision 360 — Production, Testing, Excel & Migration Handbook

## 1. Purpose

This handbook describes the controls required to operate FuelVision safely with real petrol-station data. It is written for a product owner who needs to understand what must happen, why it matters and what evidence to request.

## 2. Production-readiness is a chain, not a single green tick

A production-ready decision needs evidence across:
1. Business requirements and owner/accountant approval.
2. Correct calculations and Excel reconciliation.
3. Functional testing of all critical screens.
4. Role and station-isolation security.
5. Backend and database integrity.
6. Deployment verification.
7. Backup and restore rehearsal.
8. Monitoring, support and incident response.
9. Real-station pilot and sign-off.

A CI pass is one part of this chain, not the final approval.

## 3. Workbook verification — required process

The actual source workbook is the business reference for the first station. Preserve the original file unchanged and record its SHA-256 checksum, file name, received date, baseline business date and approver.

### Step 1 — preserve and identify
- Keep a read-only original copy.
- Calculate a SHA-256 checksum.
- Record file size and modified date.
- Identify all worksheets, hidden sheets, hidden rows/columns, formulas, named ranges, merged cells and data types.
- Confirm which workbook version is approved.

### Step 2 — map workbook to application
For each relevant worksheet/column, record:
- Sheet and cell/range.
- Business meaning.
- Data type and units.
- Formula, if any.
- Application screen/field.
- Firestore entity/field.
- Transformation or rounding rule.
- Required/optional status.
- Validation and exception behavior.

### Step 3 — run a non-destructive dry run
- Parse workbook bytes without changing source.
- Validate sheet names, required headers, cell types, dates, numbers and duplicates.
- Show a preview of rows that would be imported.
- Report warnings and errors separately.
- Do not write to the operational database during preview.
- Make import deterministic and repeat-safe.

### Step 4 — reconcile calculations
Compare workbook and application values for representative records:
- MS and HSD quantities and values.
- Nozzle opening/closing meter readings.
- Testing/bypass quantities if applicable.
- Net saleable litres.
- Rate effective on the business date.
- Tanker receipts and closing stock.
- Tank dip and variance.
- Collections by channel and settlement.
- Credit ledger balances.
- Denomination count and physical cash.
- Expenses and petty cash.
- Daily expected cash and final difference.

For each comparison capture:
- Workbook value.
- Application value.
- Difference.
- Allowed tolerance and reason.
- Evidence screenshot/export.
- Reviewer and approval.

Do not decide a tolerance merely to make a test pass. The station accountant must approve the tolerance and formula.

### Step 5 — controlled import
Only after dry-run review and approval:
- Back up the destination.
- Import with deterministic IDs and an import batch ID.
- Record source file checksum and import actor.
- Avoid overwriting unrelated existing records.
- Record row-level success/failure.
- Reconcile totals after import.
- Retain a rollback/recovery plan.

### Workbook status in current repository assessment

The source imports an OOXML workbook reader and has workbook parser tests. A previous commit message describes a real workbook parser/validator/importer and SHA-256/dry-run features. However, the actual station workbook and a signed end-to-end reconciliation are not established as present in the inspected repository. Therefore workbook correctness is **not yet production verified**.

## 4. Testing strategy

### Unit tests
Test small calculation functions and validation logic in isolation. Examples: cash denomination total, meter reading calculation, rate selection, ledger balance and state transitions.

### Integration tests
Test multiple services working together, such as Authentication + Cloud Functions + named Firestore database.

### Security rules tests
Test allowed and denied requests for each role, station and record state. Include unauthenticated, unverified, deactivated and cross-station users.

### Browser end-to-end tests
Use a browser to simulate real user journeys through the UI. Test all five roles, restricted screens, data entry, approval, reports, responsive layout and console errors.

### Load/performance tests
Exercise representative data volumes and concurrency. A passing synthetic test is not a substitute for production monitoring.

### Manual acceptance tests
Station owner and accountant run real workflows with approved test data and sign off expected results.

## 5. Known CI Run #3 issue

Latest previously inspected Run #3:
https://github.com/Selva7c/FuelVision360_Prototype/actions/runs/51268479910

Gates 1–9 passed. Gate 10 failed before browser tests began because the workflow installed Chromium with `npx playwright install --with-deps chromium`, while the installed `@playwright/cli@0.1.22` expected its own `chrome-for-testing` executable. Gates 11–12 were skipped after the failure.

Required action:
- Correct the browser installation step to install the exact browser expected by the CLI.
- Preserve every E2E assertion and test case.
- Do not skip Gate 10 or weaken the tests.
- Re-run all 12 gates and inspect the actual results.
- Record the new commit SHA and run URL.

## 6. CI gates — what each checkpoint means

A **gate** is a named pass/fail checkpoint in the build/test/release workflow. A required gate should block release if it fails. A gate may run many individual test cases.

FuelVision currently configures 12 gates:
1. Root `npm ci`: reproducible frontend dependency install.
2. Functions `npm ci`: reproducible backend dependency install.
3. TypeScript check: catches type errors.
4. Firestore Rules lint: checks rules-file lint issues; not behavioral proof.
5. Frontend build: creates the production web bundle.
6. Functions build: compiles server-side functions.
7. Unit, financial, OOXML and load tests: checks business logic, workbook parsing and synthetic load.
8. Firestore Rules emulator: checks database allow/deny decisions.
9. Functions emulator integration: checks Auth, callable Functions and named Firestore database behavior together.
10. Browser E2E: exercises actual user journeys in a browser.
11. Dependency audit: checks known package vulnerabilities.
12. Secret scan: scans repository files for likely credentials.

**PASS** means the configured check completed. **FAIL** means it ran and failed. **SKIP** means it did not run; it is not a pass. **BLOCKED** means required evidence or input was unavailable. Record partial outcomes as PASS WITH EXCEPTION.

There is no universal gate count for every project. Identify project risks first, group related checks, ensure every material risk has an effective check, and make critical financial/security/data-loss checks release-blocking. Add gates when new risks appear, such as payments, Excel import, multi-tenancy or external integrations. Gate count is not a quality score.

### Owner-supplied local results (23 December 2026)

The owner reports Gates 1–6 passed; Gate 7 had 45 unit tests and 3/3 load tests pass but one workbook test was skipped/blocked because `17.12.2026.xlsx` was missing; Gate 8 passed 16/16; Gate 9 passed 25/25; Gate 10 passed locally; Gate 11 had no critical/high findings but nine moderate transitive UUID findings in Functions; Gate 12 found no likely secrets in 69 scanned files. These results have not been independently reproduced in this review. Gate 7 is PASS WITH EXCEPTION until the workbook test is run with an approved/sanitized fixture.

The checked-in GitHub workflow still uses `npx playwright install --with-deps chromium`, while the previous hosted failure reported that Playwright CLI expected `chrome-for-testing`. A local browser pass does not prove hosted CI setup. Fix the install step without weakening tests, then verify a new hosted run where all 12 gates execute.

## 7. Security checklist

### Identity and access
- Require verified identity.
- Use MFA for privileged accounts where supported.
- Keep roles server/database enforced.
- Deactivate departed staff promptly.
- Revoke refresh tokens/sessions as required.
- Review bootstrap Super Admin identity and remove any hard-coded personal account from reusable templates.

### Data access
- Default deny for unknown collections.
- Enforce stationId scope in every query/write and backend operation.
- Test cross-station access denial.
- Validate field allowlists and types.
- Do not rely on UI hiding.
- Ensure Cloud Functions independently authorize because Admin SDK bypasses Firestore rules.

### Financial integrity
- Use transactions for coupled updates.
- Use idempotency keys for retryable financial actions.
- Protect record versions against concurrent updates.
- Enforce state transitions and separation of duties.
- Write audit events server-side for authoritative mutations.
- Prevent silent edits to closed/verified dates.
- Display incomplete data when any required collection fails to load.

### Secrets and supply chain
- Never commit service-account private keys, passwords or private tokens.
- Run secret scanning and dependency audits.
- Rotate any credential ever committed to repository history.
- Keep production secrets in an approved secret manager/environment configuration.
- Pin dependencies and review lockfile changes.
- Review third-party package ownership and vulnerabilities.

### Privacy
- Minimise staff/customer personal data.
- Define retention and deletion rules.
- Restrict access to staff and credit customer data.
- Avoid exposing sensitive data in client logs and error messages.

## 7. Deployment checklist

Before deployment:
- Confirm target Firebase project ID and named database ID.
- Confirm correct environment configuration.
- Confirm Firestore rules and indexes are reviewed.
- Confirm Functions runtime, region, environment variables and required secrets.
- Confirm Auth providers and authorized domains.
- Confirm hosting target, domain and HTTPS.
- Confirm CI all 12 gates pass for the release commit.
- Confirm backup exists and rollback plan is documented.

After deployment:
- Verify deployed commit/build version.
- Test login and email verification.
- Test one allowed and one denied operation for each role.
- Test station isolation.
- Test a harmless read/write in a controlled test record.
- Confirm Functions logs and error monitoring.
- Confirm no test fixtures or demo users exist in production.
- Record deployment actor, timestamp, version and evidence.

Do not deploy directly from an unreviewed working branch. Use a reviewed release commit and explicit approval.

## 8. Backup and disaster recovery

A backup is useful only if it can be restored.

Define:
- **RPO (Recovery Point Objective):** maximum acceptable amount of recent data loss, expressed as time.
- **RTO (Recovery Time Objective):** maximum acceptable time to restore service.
- Backup frequency and retention.
- Who can initiate/restore backups.
- Where backup copies are stored.
- Encryption and access controls.
- How restore is tested.

Rehearsal:
1. Create a backup/export of a controlled test dataset.
2. Restore it into a separate isolated Firebase project/database.
3. Verify record counts, key totals, indexes, rules and relationships.
4. Run critical reports and financial reconciliation.
5. Record restore duration and missing/altered data.
6. Fix the process and repeat until accepted.

Never test restore by overwriting the live customer database.

## 9. Customer and station migration

The long-term idea is to support multiple customers/stations and potentially move a customer's operational database to a customer-owned Firebase project while retaining platform-level administration/configuration. This is an architectural intention, not a completed capability proven by the current source.

Before any real cutover, rehearse with **two separate Firebase test projects**:
1. Create source and destination test projects with matching named database setup.
2. Export and validate source records.
3. Import to destination with a documented mapping.
4. Compare record counts, key financial totals, user mappings, station IDs, indexes, rules and Functions.
5. Freeze writes or define a controlled cutover window.
6. Perform final delta sync.
7. Switch app configuration to destination.
8. Verify new sales/transactions write only to the destination.
9. Verify old source no longer receives writes.
10. Test user login and all roles in destination.
11. Test reports and audit history.
12. Exercise rollback to the source using a rehearsed procedure.
13. Verify backup and restore after migration.
14. Obtain owner/accountant sign-off.

Never assume that changing a Firebase project ID moves data. Data, users, rules, indexes, Functions, secrets, domains and integrations each need a migration plan.

## 10. Monitoring and support

Define operational alerts for:
- Cloud Function errors and latency.
- Permission-denied spikes.
- Failed/incomplete Firestore queries.
- Quota and billing thresholds.
- Repeated failed logins.
- Unexpected audit events.
- Failed backup/restore jobs.
- Import/reconciliation failures.

Every alert needs an owner, severity, first response, escalation and closure record.

## 11. Pilot and go-live acceptance

Recommended controlled pilot:
- Use the existing Excel process in parallel.
- Run representative shifts for MS/HSD.
- Compare every agreed financial and stock total daily.
- Include normal day, high-volume day, cash-heavy day, digital-payment day, credit activity, expense activity and a controlled exception.
- Verify operator, supervisor, owner, admin and super admin journeys.
- Reconcile differences and document approved resolutions.
- Obtain signed station owner/accountant acceptance.
- Only then decide whether FuelVision becomes the system of record.

## 12. Production decision template

| Gate | Evidence | Status |
|---|---|---|
| Business requirements approved | Signed rules and decision register | Pending |
| Excel baseline verified | Original file checksum and mapping | Pending |
| Financial reconciliation | Signed workbook-vs-app comparison | Pending |
| Role/security verification | Rules + Functions + E2E evidence | Pending |
| CI | All 12 gates passed for release SHA | Pending |
| Deployment | Live project/database/config verification | Pending |
| Backup/restore | Successful isolated restore rehearsal | Pending |
| Monitoring/support | Alerts and owners configured | Pending |
| Pilot | Parallel run and sign-off | Pending |
| Go-live approval | Named approvers and release record | Pending |

A gate is not complete because someone says it is complete. Attach the evidence and reviewer.
