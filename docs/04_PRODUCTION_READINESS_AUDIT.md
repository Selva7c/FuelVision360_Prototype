# FuelVision 360 — Production Readiness Audit

**Repository reviewed:** `Selva7c/FuelVision360_Prototype`  
**Review branch:** `docs/fuelvision-learning-portal`  
**Review date:** 23 December 2026  
**Review type:** Static repository/configuration review plus owner-supplied local test report. This is not a live Firebase audit, penetration test, financial audit or production deployment verification.

## Executive decision

# NOT APPROVED FOR LIVE PRODUCTION USE YET

The repository contains meaningful safeguards and an extensive automated test suite. The owner reports all 12 local gates completed, including browser E2E. However, Gate 7 has one blocked workbook test, the hosted CI browser installation issue remains in the checked-in workflow, and there is no evidence here of live deployment, real workbook reconciliation, backup restoration or signed station acceptance.

Do not use this decision as a claim that the application is broken. It means the evidence needed to safely make it the station's system of record is not complete.



> **Visual guide:** This audit includes a source-derived architecture overview, role icons and representative screen illustrations. Screen illustrations are documentation mock-ups, not verified screenshots from a running production deployment.

## 🧭 Architecture overview — how FuelVision 360 is structured

The diagram below is a high-level explanation of the repository structure reviewed. It is not a deployment topology: the live hosting provider, production project and deployed resources still require verification (Finding F-04).

```mermaid
flowchart TB
  U[👤 Station users<br/>Shift Operator • Supervisor • Owner • Admin • Super Admin]
  UI[🖥️ React + TypeScript frontend<br/>FuelVision 360 screens]
  AUTH[🔐 Firebase Authentication<br/>Verified identity]
  SVC[⚙️ Frontend services<br/>Firestore reads + callable requests]
  RULES[🛡️ Firestore Security Rules<br/>Role + station scope + data validation]
  DB[(🗄️ Named Cloud Firestore database)]
  CF[☁️ Cloud Functions<br/>Trusted validation • transactions • audit writes]
  AUDIT[(🧾 Audit records)]
  CI[🧪 GitHub Actions<br/>12 configured quality gates]
  EMU[🧰 Local Firebase emulators<br/>Auth • Firestore • Functions]
  U --> UI
  UI <--> AUTH
  UI --> SVC
  SVC --> RULES
  RULES <--> DB
  SVC --> CF
  CF <--> DB
  CF --> AUDIT
  CI --> EMU
  EMU -. automated tests .-> RULES
  EMU -. automated tests .-> CF
```

**Read it from left to right:** staff use the React screens; Firebase Authentication identifies the person; Firestore Rules protect direct database access; trusted Cloud Functions re-check sensitive operations and write transactional/audit data. GitHub Actions runs automated checks, with local emulators used by several test gates. A successful emulator test does not prove that the live Firebase project is configured correctly.

## 👥 Application roles — icon reference

| Icon | Role | Main responsibility | Audit caution |
|---|---|---|---|
| 👷 | **Shift Operator** | Enter assigned shift readings, sales and operational records | Must not approve their own submitted records unless an explicitly approved exception exists. |
| 🧑‍💼 | **Supervisor / Manager** | Review shift submissions, exceptions and operational activity | Confirm approval scope and separation of duties with the station owner. |
| 🏪 | **Owner** | Review station performance, financial summaries and exceptions | Confirm which approvals and overrides the owner may perform. |
| 🛠️ | **Admin** | Manage station-level setup, staff and permitted configuration | Must not inherit Super Admin-only controls by accident. |
| 🛡️ | **Super Admin** | Platform-level administration and exceptional controls | Highest privilege; provisioning, recovery, revocation and every override must be controlled and audited. |

These icons are visual labels only. They do not grant permissions. Actual authorization must be enforced by Firestore Rules and Cloud Functions, not by hiding or showing a screen.

## 🖼️ Representative application screen illustrations

The gallery below makes the main operational areas easier to recognize while reading the audit. These are **illustrative wireframes** based on the application’s documented/source-reviewed modules; they are not actual screenshots and must not be treated as evidence that a screen or workflow has passed production acceptance.

![FuelVision 360 representative screen gallery: dashboard, retail nozzle readings, stock and tank dip, collections and UTR, and daily close/reports](assets/production-audit-screen-gallery.svg)

*For real screen evidence, capture the current application using approved test accounts and sanitized data after the corresponding workflow has passed acceptance. Store dated screenshots separately and label the role, environment, build SHA and test scenario.*

## 🚦 Production audit findings — quick reference

| Finding | Severity | What it means in plain English | Required closure evidence |
|---|---|---|---|
| F-01 🔐 Bootstrap Super Admin identity | **HIGH** | A personal email is hard-coded as a privileged bootstrap identity in multiple layers. | Controlled provisioning, recovery/revocation tests and removal or strict limitation of the bypass. |
| F-02 🧪 Hosted browser setup | **HIGH** | The GitHub runner's browser install does not match the Playwright CLI expectation from the previous hosted failure. | Correct runner setup and a fresh complete hosted CI run; keep all E2E assertions. |
| F-03 📊 Workbook verification | **BLOCKER** | One workbook test was skipped because the approved source workbook was unavailable; real financial reconciliation is not complete. | Safe fixture passes, actual workbook reconciles, owner/accountant sign-off and repeat-import/idempotency proof. |
| F-04 ☁️ Live Firebase deployment | **BLOCKER** | Repository configuration is not proof that the correct live project, database, rules, Functions and hosting are deployed. | Console/deployment evidence, HTTPS, smoke test, monitoring and rollback verification. |
| F-05 💾 Backup and restore | **BLOCKER** | A backup plan is not enough; a restore has not been demonstrated. | Isolated restore with verified records, financial totals, audit history and measured RPO/RTO. |
| F-06 ⚙️ Production configuration | **HIGH** | Environment separation and release configuration need a repeatable checklist. | Reviewed local/test/staging/production configuration records and release SHA. |
| F-07 📦 Moderate dependencies | **MEDIUM** | Nine moderate transitive UUID findings were reported in Functions. | Advisory/path/reachability review, compatible updates where possible, owner and due date. |
| F-08 🧾 Draft shift policy | **MEDIUM** | Confirm whether one active staff member may submit another user's draft. | Written business decision and positive/negative emulator tests. |
| F-09 🛡️ Authorization parity | **MEDIUM** | UI, Firestore Rules and Functions are separate enforcement points. | Permission matrix plus direct-API negative tests for every sensitive callable. |

**Decision remains unchanged:** NOT APPROVED FOR LIVE PRODUCTION USE YET. The findings are not closed by adding diagrams or screenshots; each must be closed with the evidence listed above.

## 1. Evidence reviewed

Repository files inspected include:
- `.github/workflows/ci.yml`, `package.json`, `functions/package.json`
- `firebase.json`, `firestore.rules`, `firestore.indexes.json`
- `src/firebase.ts`, `src/App.tsx`, `src/services/firestoreService.ts`
- `functions/src/index.ts`
- RBAC, Firestore Rules, Functions emulator and browser E2E test sources
- Documentation and learning portal

Owner-supplied local test summary:
- Node.js 22.24.0
- Temurin OpenJDK 25.0.5.1 LTS
- firebase-tools 16.0.1
- @playwright/cli 0.1.22
- Gates 1–6 PASS
- Gate 7: 45 unit tests PASS, one explicit workbook test SKIP/BLOCKED because `17.12.2026.xlsx` was missing; load tests 3/3 PASS
- Gate 8: 16/16 PASS
- Gate 9: 25/25 scenarios PASS against named database `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`
- Gate 10: local browser E2E PASS as reported
- Gate 11: no critical/high vulnerabilities reported; nine moderate transitive UUID findings in Functions
- Gate 12: no secret leak detected across 69 scanned files

These results were supplied by the project owner. They were not independently rerun in this review. A local test report and a GitHub Actions run are separate evidence.

## 2. Positive controls found in source

| Area | Evidence in repository | Assessment |
|---|---|---|
| Default-deny database rules | `firestore.rules` starts with deny-all for unknown paths | Good baseline |
| Five-role model | Frontend calculations and rules include Shift Operator, Supervisor/Manager, Owner, Admin and Super Admin | Present; still needs business owner sign-off |
| Station scoping | Rules and trusted Functions check station IDs | Good design intent; continue testing every collection/function |
| Email verification and active account | Backend callable resolver checks verified identity and active profile | Present |
| Sensitive backend operations | Seven exported Functions; financial operations use transactions and audit writes | Good foundation; test every failure/retry edge |
| Retail approval | Backend recalculates nozzle readings and enforces submitted-to-approved transition and separation of duties | Present; business formula still needs workbook sign-off |
| UTR settlement | Backend normalizes UTR, checks duplicate registry and writes settlement/audit in a transaction | Good control; validate reversal and real bank reconciliation policy |
| Daily closing | Rules state that CLOSED/VERIFIED/reopen authority is server-only | Good control; confirm all paths and operational process |
| Failed data loads | Service tracks failed/truncated collections and does not silently represent all query failures as empty data | Positive accounting safeguard; verify each report consumes completeness state |
| Emulator safety | E2E script aborts unless Auth/Firestore and app URL point to local emulator endpoints | Good safety guard |
| Lockfiles and CI | Separate lockfiles and 12 configured gates | Good repeatability foundation |

## 3. Findings and required action

### F-01 — Privileged bootstrap identity is hard-coded in multiple layers

**Severity: HIGH — resolve before production.**

The same bootstrap Super Admin email is embedded in frontend configuration, Firestore Rules and Cloud Functions. The backend resolver grants the Super Admin role based on a verified matching email and can fall back to `station-main` if the user profile is absent. The Firestore rules also recognize that email as the bootstrap identity.

This is not a password or private key leak, but it is a brittle privileged-identity design tied to one personal account and a fixed station. It complicates account replacement, ownership transfer, multiple stations and customer deployment.

**Required action:**
1. Replace the personal email bootstrap with a controlled one-time provisioning process or server-managed privileged claim/configuration.
2. Do not accept a client-editable profile field as proof of Super Admin.
3. Ensure there is a documented recovery path and at least two appropriately controlled administrators where the business requires continuity.
4. Remove the bootstrap bypass after initial provisioning, or constrain it to a secure, audited setup window.
5. Test first-admin setup, role revocation, deactivation, account replacement and station reassignment in emulators.
6. Update the E2E fixtures so tests do not depend on a personal email address.

### F-02 — Hosted CI browser installation mismatch remains in workflow source

**Severity: HIGH — resolve before relying on GitHub CI.**

The checked-in workflow still runs `npx playwright install --with-deps chromium`, while the previous hosted Run #3 failed because `@playwright/cli@0.1.22` expected its own `chrome-for-testing` executable. The owner now reports local Gate 10 passes. That is useful evidence for the local machine, but does not establish that the GitHub runner has the browser binary expected by this CLI.

**Required action:** align the CI browser installation command with the exact CLI version, keep every browser assertion unchanged, and run GitHub Actions again. Confirm Gates 10–12 actually execute, rather than being skipped.

### F-03 — Workbook verification remains blocked

**Severity: BLOCKER for financial go-live.**

The local report says one workbook-related test was skipped/blocked because `17.12.2026.xlsx` was not available. Parser unit tests are not the same as proving that the actual approved station workbook maps and reconciles correctly.

**Required action:**
1. Obtain the approved original workbook from the station.
2. Preserve it read-only and record its SHA-256 checksum and approval/version.
3. Create a sanitized test fixture if the real workbook contains personal or commercially sensitive data.
4. Run the workbook parser/import in dry-run mode.
5. Reconcile MS/HSD litres and values, nozzle readings, testing/bypass, rates, receipts, tank dips, collections, UTR settlements, credit, cash denominations, expenses, petty cash and day-close totals.
6. Have the station accountant and owner approve formulas, tolerances and differences.
7. Repeat import safely and prove it does not create duplicates or overwrite unrelated data.

Do not mark this item complete merely because the test runner exits successfully while skipping the workbook case.

### F-04 — Live Firebase deployment is not evidenced

**Severity: BLOCKER for production go-live.**

The repository contains a named Firestore database ID, rules, indexes, Auth/Firestore/Functions emulator configuration and Cloud Functions source. The inspected `firebase.json` does not define a Firebase Hosting target, and the inspected CI workflow is a test workflow, not a production deployment workflow.

The frontend may be hosted elsewhere, but the intended hosting provider and release process are not evidenced here.

**Required action:** document the actual hosting provider and verify the exact production project ID, named database ID, deployed rules, indexes, Functions runtime/region, Auth providers, authorized domains, environment variables/secrets, HTTPS, monitoring and rollback. Record deployed versions and a harmless smoke-test result. Never infer deployment from files in Git.

### F-05 — Backup and restore is not demonstrated

**Severity: BLOCKER for production go-live.**

Documentation describes a restore rehearsal, but the repository review found no evidence of a completed backup restoration into an isolated project/database.

**Required action:** select the backup mechanism, define RPO/RTO and retention, restrict backup access, restore into a separate test environment, verify record counts/relationships/key financial totals/audit history and record actual recovery duration. Never rehearse by overwriting live data.

### F-06 — Bootstrap and production configuration need a release checklist

**Severity: HIGH.**

The app uses Vite environment variables or `firebase-applet-config.json`, binds to a named Firestore database, and defaults the Functions region to `us-central1`. This is a useful explicit configuration model, but no production environment manifest or deployment evidence was established in this review.

**Required action:** create separate local/test/staging/production configuration records. For every release, verify project ID, database ID, Auth domain, app ID, Functions region, secret names, allowed domains and build SHA. Do not commit production service-account keys or private credentials.

### F-07 — Moderate transitive dependency findings need tracking

**Severity: MEDIUM.**

The owner reports nine moderate transitive UUID findings in Functions, with no critical/high findings. The CI policy appears to block high/critical issues but tolerate moderate findings.

**Required action:** record exact package paths, advisory IDs, affected versions and whether the vulnerable code path is reachable. Update to a compatible patched dependency when available, rerun tests, and set an owner/deadline. Do not silently suppress a moderate finding indefinitely.

### F-08 — Draft shift mutation policy needs explicit business confirmation

**Severity: MEDIUM — confirm expected behavior.**

The trusted retail transition Function permits active staff to submit a draft. The source comments explicitly say any active staff role may submit. A draft-to-draft transition also does not visibly enforce that the caller created/owns the shift. This may be intentional for shared station operations, but it should not be assumed.

**Required action:** confirm whether one operator may edit/submit another operator's draft, and whether supervisor/manager override is needed. Add positive and negative emulator tests for creator, assigned operator, other operator, supervisor and deactivated account. Record the approved rule in the role matrix.

### F-09 — Moderate risk: frontend and backend rules must stay in parity

**Severity: MEDIUM.**

The app has frontend role helpers, Firestore Rules and trusted Cloud Functions. These are three enforcement surfaces. Hiding a screen is not authorization. Admin SDK calls from Cloud Functions bypass Firestore Security Rules, so every callable must independently enforce identity, role, station and state transitions.

**Required action:** maintain one permission matrix and test each sensitive action at UI, Firestore Rules and Cloud Functions levels. Include direct API attempts that bypass the UI.

## 4. CI gate result interpretation

The owner's local report is useful, but should be written as:

- Gates 1–6: PASS (owner-reported).
- Gate 7: PASS WITH EXCEPTION — 45 unit tests and 3/3 load tests passed; one workbook test blocked/skipped.
- Gate 8: PASS — 16/16 (owner-reported).
- Gate 9: PASS — 25/25 scenarios (owner-reported).
- Gate 10: PASS locally (owner-reported); hosted runner setup remains unverified.
- Gate 11: PASS under configured severity threshold; nine moderate Functions transitive findings remain to track.
- Gate 12: PASS for the 69 files scanned; not proof that every Git-history secret or external deployment secret is clean.

The previous hosted Run #3 failure remains separate historical evidence. A new GitHub Actions run must be inspected after the workflow browser setup is corrected.

## 5. Production release blockers

| # | Requirement | Current evidence status | Required proof |
|---|---|---|---|
| 1 | All 12 hosted CI gates execute | NOT VERIFIED | Successful GitHub Actions run on release SHA; no required gate skipped |
| 2 | Workbook parser fixture test | BLOCKED | Test passes with a safe fixture |
| 3 | Actual station Excel reconciliation | NOT VERIFIED | Approved workbook, row/formula mapping and signed totals |
| 4 | Bootstrap Super Admin design | ACTION REQUIRED | Provisioning/recovery/revocation test and no personal hard-coded bypass |
| 5 | Live Firebase deployment | NOT VERIFIED | Console/deploy evidence for correct project and named DB |
| 6 | Hosting, HTTPS and rollback | NOT VERIFIED | Hosting provider, domain, release SHA and rollback rehearsal |
| 7 | Backup and restore | NOT VERIFIED | Successful isolated restore with measured RPO/RTO |
| 8 | Monitoring and incident response | NOT VERIFIED | Alerts, owners, escalation and response runbook |
| 9 | Station pilot | NOT STARTED / NOT EVIDENCED | Parallel operation and daily reconciliation |
| 10 | Owner/accountant sign-off | NOT EVIDENCED | Written approval of formulas, permissions and go-live |

## 6. Recommended remediation order

1. Fix the hosted CI browser installation mismatch and get a clean hosted run.
2. Supply a sanitized workbook fixture so Gate 7 has no blocked workbook test.
3. Resolve the hard-coded bootstrap Super Admin design.
4. Confirm draft-shift ownership/submission policy and add tests.
5. Verify the real Firebase project/database and actual hosting/deployment.
6. Complete workbook-to-app financial reconciliation with accountant approval.
7. Rehearse backup and restore in isolation.
8. Configure monitoring, incident ownership and rollback.
9. Run a controlled parallel pilot against the existing Excel process.
10. Obtain written station owner/accountant go-live approval.

## 7. What this audit does and does not certify

This review identifies source-level controls and evidence gaps. It does not certify that the app is free of vulnerabilities, that every workflow is correct, or that the live Firebase environment is secure. A complete production audit still requires live environment inspection, adversarial security testing, workbook/accounting validation, restore rehearsal and operational acceptance.

**Final decision: keep FuelVision 360 in development / controlled test status. Do not make it the sole source of truth for real station sales, cash, stock or credit until the blockers above are closed with evidence.**
