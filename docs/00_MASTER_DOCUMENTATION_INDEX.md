# FuelVision 360 — Master Documentation Index

> Beginner-friendly guide to the business, application, technology, controls and production operations.

**Repository:** `Selva7c/FuelVision360_Prototype`  
**Documentation status:** Initial evidence-based baseline, prepared from the repository's `main` branch as inspected on 23 December 2026.  
**Application identity in source:** FuelVision 360 / DURAI ENERGY FUELS.  
**Baseline commit inspected:** `8a615a4d0ac9bfb240d7226b41abf67ec7f1b12b`.

## Start here

1. Open [the interactive learning portal](./index.html) in a browser.
2. Read [Current Application Assessment](./00_CURRENT_APPLICATION_ASSESSMENT.md) to understand what exists today and what is not yet proven.
3. Read [Business & Operational Workflows](./01_BUSINESS_AND_OPERATIONAL_WORKFLOWS.md) to understand the petrol-pump processes.
4. Read [Technology Guide for Beginners](./02_TECHNOLOGY_GUIDE_FOR_BEGINNERS.md) to understand React, Firebase, Firestore, Cloud Functions, security and CI.
5. Read [Production, Testing, Excel and Migration Handbook](./03_PRODUCTION_TESTING_EXCEL_MIGRATION_HANDBOOK.md) before any real-station rollout.
- `04_PRODUCTION_READINESS_AUDIT.md` — evidence-based audit findings, blockers and remediation sequence.

## Documentation map

| Document | What it answers |
|---|---|
| Interactive portal | What is each concept, why do we need it, when is it used, and how does it relate to FuelVision? |
| 00 Current Application Assessment | What code and tests are actually present? What is verified, unknown or not production-proven? |
| 01 Business & Operational Workflows | How should a petrol station's daily work flow through the application? Which rules require business-owner confirmation? |
| 02 Technology Guide | What are the technologies and services? Why are they used? How do they work together? |
| 03 Production Handbook | How to test, verify Excel, secure, deploy, monitor, back up, restore and migrate safely. |

## Evidence labels used everywhere

- **Implemented** — corresponding code/configuration exists in the repository.
- **Tested** — an automated or manual test has exercised the behavior. The test scope and result must be stated.
- **Verified** — evidence demonstrates the behavior meets the stated requirement. A passing test is evidence only for what it actually tests.
- **Production operational** — deployed to the intended Firebase/hosting environment and validated with approved real-world data and operating sign-off.
- **Unknown / needs evidence** — source code alone cannot establish the fact.
- **Business confirmation required** — a rule or expected outcome must be confirmed by the station owner/accountant before it is treated as authoritative.

These labels are deliberately not interchangeable. A component can be implemented but not tested; a test can pass without proving production deployment.

## Topics included in the learning programme

- Petrol-pump business concepts: product, rate, nozzle meter, shift, sales, stock, tanker receipt, tank dip, collections, credit, cash, expenses and day closing.
- User experience: dashboard, retail, tank/stock, collections, credit ledger, denominations, expenses, daily summary, lubricants, reports and administration.
- Technology foundations: browser, React, TypeScript, Vite, npm, Node.js, Firebase project, Authentication, Firestore database, collections/documents, indexes, security rules, Cloud Functions and emulators.
- Security: identity, verified email, roles, least privilege, station isolation, server-side authority, audit trail, secrets and incident response.
- Data integrity: transaction boundaries, idempotency, record versions, approval states, historical locks, pagination and incomplete-data warnings.
- Excel: source workbook preservation, parser, mapping, validation, dry run, reconciliation, import evidence and sign-off.
- Engineering operations: Git, branches, commits, pull requests, CI, 12 gates, release approvals, deployment, monitoring and rollback.
- Business continuity: backups, restore rehearsals, disaster recovery, data retention and customer/station migration.
- Multi-customer growth: tenant boundaries, station ownership, customer-specific Firebase projects, central control plane and migration rehearsal.

## Important known boundary

The actual petrol-pump source Excel workbook and an approved signed reconciliation are not present in the inspected repository baseline. The code contains an OOXML workbook reader and tests, but the real workbook's contents and actual-station reconciliation cannot be certified from source code alone.

## How to keep these documents accurate

Whenever application code or business rules change:
1. Identify which screen, data model, rule, test and workflow changed.
2. Update the relevant document in the same pull request.
3. Record the evidence and date.
4. Do not mark an item verified merely because code was generated or a build passed.
5. Keep unresolved business questions in a visible decision register until the owner/accountant confirms them.

## Decision register

| ID | Question / evidence needed | Owner | Status |
|---|---|---|---|
| D-001 | Obtain the exact approved petrol-pump source workbook and confirm worksheet names, formulas, hidden rows/columns and baseline date. | Station owner/accountant | Open |
| D-002 | Confirm all business formulas against the accountant-approved Excel, including cash, stock, sales and paise/loose-coin handling. | Station accountant | Open |
| D-003 | Confirm the intended shift submission, supervisor approval, daily close and verification responsibilities. | Station owner | Open |
| D-004 | Confirm live Firebase project/database, Hosting/domain, Functions region and deployment status from Firebase Console. | Project owner | Open |
| D-005 | Confirm backup schedule, retention, restore point objective and restore-time objective. | Project owner | Open |
| D-006 | Confirm whether customer-specific Firebase migration is required at first customer onboarding or later. | Product owner | Open |

## Repository references

- [Application entry point](../src/App.tsx)
- [Firebase initialization](../src/firebase.ts)
- [Data access and workbook handling](../src/services/firestoreService.ts)
- [Data models](../src/types/models.ts)
- [Firestore security rules](../firestore.rules)
- [Firebase configuration](../firebase.json)
- [Cloud Functions](../functions/src/index.ts)
- [CI workflow](../.github/workflows/ci.yml)
- [Root package scripts](../package.json)
