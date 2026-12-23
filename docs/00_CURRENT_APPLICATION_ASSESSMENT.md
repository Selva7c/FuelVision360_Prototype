# FuelVision 360 — Current Application Assessment

**Assessment date:** 23 December 2026  
**Repository:** `Selva7c/FuelVision360_Prototype`  
**Branch inspected:** `main`  
**Commit inspected:** `8a615a4d0ac9bfb240d7226b41abf67ec7f1b12b`

## 1. Executive summary

FuelVision 360 is a React + TypeScript petrol-station operations application connected to Firebase Authentication, a named Cloud Firestore database and Firebase Cloud Functions. The codebase has moved well beyond a static prototype: it contains operational screens, role-aware navigation, Firestore security rules, trusted backend operations, workbook parsing code, unit tests, emulator tests, browser E2E scripts and a 12-gate GitHub Actions workflow.

However, this repository inspection does **not** prove that the application is production-ready or deployed. A successful TypeScript build or emulator test does not prove real-world accounting correctness, deployed security configuration, backup recoverability or customer acceptance.

## 2. What is present in source

| Area | Evidence in repository | Assessment |
|---|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind 4 dependencies | Implemented |
| Application entry/navigation | `src/App.tsx` routes dashboard, retail, tank/stock, collections, credit ledger, denominations, expenses, daily summary, lubricants, reports, Admin and Super Admin | Implemented |
| Authentication | Firebase Auth initialization and auth-state listener; verified email required before loading operational data | Implemented |
| Database | Firebase client initializes a named Firestore database; no silent fallback to default database | Implemented |
| Roles | Five principal roles in models: Shift Operator, Supervisor/Manager, Owner, Admin, Super Admin; legacy `operator` alias retained | Implemented |
| Security rules | Default-deny rule, role/station checks, business-date restrictions and record validators | Implemented; emulator suite exists |
| Backend | Firebase callable Cloud Functions and server-side audit transaction pattern | Implemented; emulator integration suite exists |
| Operations | Retail readings/transactions, stock, tanker receipts, dips, collections, credit ledger, denominations, expenses, closings and lubricant records appear in application data bundles | Implemented |
| Reporting | Reports screen and configurable report registry; commit history refers to a 16-report configuration | Implemented; each report needs output reconciliation |
| Excel | OOXML workbook reader is imported by Firestore service; package scripts include workbook tests | Implemented; actual source workbook reconciliation not certified |
| CI | 12-gate GitHub Actions workflow | Implemented; latest known run #3 had a browser setup failure |
| Hosting | No deployment proof established by this source inspection | Unknown |
| Live Firebase rules/indexes | Local files exist; deployment status not established | Unknown |
| Backups/restore | No successful restore rehearsal evidence established | Unknown |
| Real-station acceptance | No signed parallel-run or accountant sign-off established | Unknown |

## 3. Application screen inventory

The application screen identifiers in `src/types/models.ts` and rendering in `src/App.tsx` include:

1. **Dashboard** — operational overview.
2. **Retail** — shift/nozzle readings and retail sales.
3. **Tank & Stock** — tank and stock operations.
4. **Collections** — payment collection records and settlement details.
5. **Credit Ledger** — customer credit balances and ledger entries.
6. **Cash Denominations** — denomination counting and physical cash total.
7. **Expenses** — expense entries and custody/source classification.
8. **Daily Summary** — consolidated daily operational/financial view.
9. **Lubricants** — lubricant transactions and 2T meter readings; disabled by default in `DEFAULT_MODULE_CONFIG`.
10. **Reports** — report viewing/export.
11. **Admin** — station administration panel.
12. **Super Admin** — platform-level administration panel.

The exact fields, buttons, validation and role-by-role access for each screen must be documented from each screen component and confirmed in the running application. This assessment does not claim every possible UI interaction has been manually exercised.

## 4. Roles and authorization model

The principal roles are:

- **Shift Operator** — day-to-day shift entry role.
- **Supervisor / Manager** — operational oversight and approval responsibilities.
- **Owner** — business oversight.
- **Admin** — station administration with a specific restriction around Super Admin-only controls.
- **Super Admin** — highest application administration role.

The source models include the five roles and a backward-compatibility alias `operator`. Firestore rules contain explicit role resolution and station matching. The security rules also contain a special bootstrap Super Admin email in source. Treat this as sensitive configuration: validate the intended bootstrap identity, remove any personal/default identity from distributable examples, and never rely on a client-side role label as the authorization boundary.

A role matrix must be verified against both UI visibility and server/database enforcement. Hiding a button is not security.

## 5. Data and business objects visible in source

The application data bundles and models indicate these business domains:

- Users and staff
- Station and station configuration
- Fuel products (MS/HSD), fuel rate history
- Dispensers, nozzles, tanks and shifts
- Payment modes and expense categories
- Retail transactions and nozzle readings
- Tanker receipts, tank dips and stock adjustments
- Collections and credit customers/ledger
- Cash denomination records
- Expenses and petty-cash movements
- Daily closing records and verified snapshots
- Lubricant products, transactions and 2T readings
- Report configurations and audit/error records
- Baseline reference metadata

This list is a source-derived conceptual inventory, not a final deployed Firestore schema contract. Exact collection names, document IDs, required fields, indexes and retention rules must be extracted and maintained from the service/rules/backend code before production data migration.

## 6. Technology and configuration findings

### Firebase project/database binding

`src/firebase.ts` reads Firebase settings from Vite environment variables or `firebase-applet-config.json`. It requires a non-empty named Firestore database ID and explicitly calls `getFirestore(app, configuredDatabaseId)`. The code rejects a missing or `(default)` database ID instead of silently selecting the default database.

`firebase.json` declares a Firestore database ID and points to `firestore.rules` and `firestore.indexes.json`; it also configures Auth, Firestore and Functions emulators.

**Important:** repository configuration is not proof that the live Firebase project has matching settings. Verify the project ID, database ID, rules, indexes, Functions and authorized domains in Firebase Console before any production use.

### Cloud Functions

`functions/package.json` targets Node.js 22. `functions/src/index.ts` uses Firebase Admin, Firestore and callable Functions. The visible implementation resolves verified callers, checks active profiles and station scope, and writes audit information in transactions. The frontend service includes a fail-closed callable invocation helper: unexpected backend failures do not silently bypass trusted backend controls.

### Data retrieval safety

The application displays an incomplete-data warning when collections fail to load; it explicitly avoids treating a failed collection fetch as an empty dataset. This is an important accounting safeguard. Verify this behavior for every report and summary path.

## 7. Test inventory and latest known CI issue

The root `package.json` defines scripts for:
- TypeScript check (`lint`)
- Firestore rules lint
- Frontend build
- Cloud Functions build
- Unit/financial/OOXML tests
- Load tests
- Firestore rules emulator tests
- Cloud Functions emulator integration tests
- Browser E2E tests
- Secret scan

The CI workflow `.github/workflows/ci.yml` defines 12 gates.

**Latest known Run #3 (run ID 51268479910) outcome from the earlier audit:** Gates 1–9 passed; Gate 10 browser E2E failed before the browser tests started because Playwright CLI expected its own `chrome-for-testing` browser, while the workflow installed Chromium using a different command. Gates 11–12 were skipped as later steps. This is a test-environment installation mismatch, not proof of an application business-logic failure. It remains necessary to fix and rerun the complete workflow. Do not weaken or skip the browser tests.

Run link: https://github.com/Selva7c/FuelVision360_Prototype/actions/runs/51268479910

## 8. Git history: what changed

Recent commit messages show a sequence of substantial work:
- Initial React/Firebase petrol-pump operations application.
- Five-role RBAC, financial integrity, report configuration and audit trail.
- Admin/Super Admin access matrix and operational guides.
- Corrections around cash calculations, stock, petty cash, workbook import, backend authorization and emulator tests.
- Further hardening of security rules, emulator setup and transaction handling.
- Strict named-database binding and CI release-gate updates.
- OOXML parser replacing the SheetJS dependency.

Git commit messages are useful change clues, not independent proof that every described change is correct. The repository history does not, by itself, prove which AI tool authored a particular line or that a feature is deployed.

## 9. Critical unknowns before production

1. **Source Excel:** obtain the exact approved workbook used by the station, including original file and baseline date. The workbook itself was not established as present in this repository inspection.
2. **Business reconciliation:** compare workbook formulas and application calculations row-by-row for at least representative MS and HSD shifts, tank stock, cash denominations, collections, credit, expenses and daily close.
3. **Role sign-off:** owner/accountant must approve the permissions and approval separation for all five roles.
4. **Real browser journey:** rerun the full E2E suite after correcting browser installation; manually test critical workflows with seeded users.
5. **Live Firebase:** verify actual project, named database, rules, indexes, Functions, auth providers, authorized domains and quotas.
6. **Secrets:** inspect Git history and deployment secret configuration; repository secret scanning is not a replacement for credential rotation if a secret was ever committed.
7. **Backup and restore:** document backup mechanism, retention, restore point/time objectives and perform a restore into an isolated test project/database.
8. **Operations:** monitoring, error alerts, support ownership, incident procedure and data-retention policy.
9. **Deployment:** verify hosting target, domain, HTTPS, release rollback and production environment separation.
10. **Pilot:** run in parallel with existing Excel process for an agreed period; obtain station owner/accountant approval before the app becomes the system of record.

## 10. Updated local test report supplied on 23 December 2026

The project owner subsequently supplied a local test summary using Node.js 22.24.0, Temurin OpenJDK 25.0.5.1 LTS, firebase-tools 16.0.1 and @playwright/cli 0.1.22. Gates 1–6 were reported PASS; Gate 7 reported 45 unit tests PASS, one external workbook test SKIP/BLOCKED because 17.12.2026.xlsx was missing, and load tests 3/3 PASS; Gate 8 reported 16/16 PASS; Gate 9 reported 25/25 scenarios PASS against the named Firestore database; Gate 10 reported local browser E2E PASS; Gate 11 reported no critical/high findings but nine moderate transitive UUID findings in Functions; Gate 12 reported no likely secret leaks across 69 scanned files.

These results are owner-supplied and not independently reproduced by this repository inspection. Gate 7 must be described as PASS WITH EXCEPTION, not a complete workbook pass. Local Gate 10 success does not resolve the hosted CI mismatch: the checked-in workflow still uses `npx playwright install --with-deps chromium`, while the prior hosted run reported that Playwright CLI expected `chrome-for-testing`. A fresh GitHub Actions run is required after correcting that step.

## 11. Updated source-level audit findings

A separate detailed report is in [04_PRODUCTION_READINESS_AUDIT.md](04_PRODUCTION_READINESS_AUDIT.md). The principal source-level findings are:
- The bootstrap Super Admin email is hard-coded in frontend, Firestore Rules and Cloud Functions; replace the personal-account bootstrap bypass with controlled provisioning before production.
- The hosted CI browser installation mismatch remains in `.github/workflows/ci.yml`.
- Workbook test/reconciliation, live deployment, backup restore and station acceptance remain unverified.
- Confirm whether any active station staff member is intentionally allowed to submit another user's draft retail shift; add explicit ownership/override tests.

## 12. Readiness decision

**Current decision: NOT YET APPROVED FOR PRODUCTION USE based on available evidence.**

This is not a statement that the application is unusable. It means production operation has not been demonstrated by the evidence available in the repository. The next step is to complete the documentation and verification programme, resolve the known CI issue, reconcile the real workbook, and collect deployment/restore/pilot sign-offs.

## 11. Evidence limitations

This assessment is a repository-source review, not a live Firebase Console inspection, penetration test, accountant audit, browser-based manual acceptance test or production deployment audit. Any item not directly evidenced is marked unknown rather than assumed.
