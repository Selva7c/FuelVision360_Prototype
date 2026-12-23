# FuelVision 360 — Automated QA & Verification Report

**Project:** FuelVision 360 Prototype  
**Customer:** DURAI ENERGY FUELS  
**Environment:** Ubuntu 24.04 Linux · Node.js v22.23.5 · Firebase CLI Emulator Suite  
**Baseline Fixture Tested:** `17.12.2026.xlsx` (16,359 bytes, SHA-256 `c75bb02fbeb4d6c0dbe503ab0dd857337b8008f822315737017d4d0e20e7f17e`)

---

## 1. Executed Commands & Real Outcomes

Every command below was executed directly against the final working tree after all 20 corrections were implemented:

| # | Check | Command Executed | Actual Result |
|---|---|---|---|
| 1 | Frontend TypeScript Check | `npm run lint` (`tsc --noEmit`) | **PASS** — exit code 0, 0 errors |
| 2 | Firestore Rules Lint | `npm run lint:rules` (`eslint firestore.rules`) | **PASS** — exit code 0, 0 errors |
| 3 | Cloud Functions TypeScript Build | `npm --prefix functions run build` (`tsc`) | **PASS** — exit code 0, 0 errors |
| 4 | Unit & RBAC Test Suite | `npm run test:unit` | **PASS** — **41 / 41 passed**, 0 failed, 0 skipped (3.57s) |
| 5 | Real Firebase Firestore Emulator Rules & Concurrency Suite | `timeout 180 npm run test:rules` | **PASS** — **15 / 15 passed**, 0 failed, 0 skipped (15.67s) |
| 6 | Production Vite Build | `npm run build` (`vite build`) | **PASS** — 2,508 modules transformed, built in 4.28s |
| 7 | Composite Indexes JSON Validation | `jq '.indexes \| length' firestore.indexes.json` | **PASS** — valid JSON, **25** composite indexes |
| 8 | RBAC Matrix Completeness Verification | `getPermissionMatrixRows().length` | **PASS** — **82** permissions across 19 prefixes × 5 roles |
| 9 | Runtime File Structure Preservation | `find src -maxdepth 3 ...` | **PASS** — 21 `.ts`/`.tsx` runtime files (plus CSS = 22 total; zero unexpected runtime files added) |

**Total Automated Tests Executed & Passed:** **56 / 56** (41 Unit/Financial/RBAC/Reports/Staff tests + 15 Real Firestore Emulator security & transactional concurrency tests).

---

## 2. Unit & RBAC Test Breakdown (41 / 41 Passed)

- **Financial Engine & Baseline Reconciliation (`src/tests/financial.test.ts` — 20 tests)**
  - Retail nozzle reading math, gross vs net vs testing quantity, meter rollover, opening meter carryover from prior approved shifts only.
  - Real `17.12.2026.xlsx` workbook SheetJS parse & Web Crypto SHA-256 verification: E42 expected cash ₹65,393.55, physical cash ₹65,253.12 (incl. ₹16,253.12 loose coins), cash difference −₹140.43, HP SKUTEX (97 → 96), 2T Machine 1 (₹876), Lubes Grand Total ₹1,291 (0.00 engine variance).
  - Cash denominations paise precision & ₹5,000 petty cash custody separation.
  - Historical fuel rate snapshot protection (never mutates historical sales from mutable `currentRate`).
  - Petty cash movement/replenishment ledger & non-operating days vs missing days audit completeness.
  - **Defect 7**: Multi-tank explicit tank-to-nozzle allocation (300 L / 700 L per tank; no equal-split) & explicit `mappingError` + `unmappedNozzleIds: ['N3']`.
  - **Defect 9**: Credit ledger balance strictly accepts `'posted'` entries (ignores `'reversed'` and arbitrary status strings).
  - **Defect 15**: Lubricants period report strictly scopes opening stock (`< startDate`), purchases, sales, and 2T readings by `[startDate, endDate]` and `stationId`.
  - **Defect 11**: `invokeTrustedCallable` fails closed by default (`StateTransitionError`) instead of silently falling back.
- **Five-Role RBAC (`src/tests/rbac.test.ts` — 7 tests)**
  - Exact 5 roles + legacy `operator` mapping.
  - Shift Operator, Supervisor/Manager, Owner, Admin, Super Admin boundary assertions across all 82 permissions.
  - **Defect 16**: Admin = Super Admin parity across all non-Super-Admin roles & modules (including Report Config, Error Log, Reference Loader, Roles Matrix) except `H. Modules` (`adminTab:modules`) and Super Admin identity safeguard.
  - **Defect 12**: Separation of Duties across all roles; Super Admin self-approval requires explicit emergency flag AND reason ≥ 10 chars.
- **Reports Registry & Export (`src/tests/reports.test.ts` — 4 tests)**
  - Exact 16-report registry preservation, merge safety, role/format/approval gating, CSV/Excel watermark & audit metadata preservation.
- **Shared Staff Directory (`src/tests/staff.test.ts` — 2 tests)**
  - Shared canonical `staff` model, normalized duplicate prevention, Admin privilege escalation blocked.
- **Core Calculation & Formatting Utilities (`src/utils/calculations.test.ts` — 8 tests)**
  - **Defect 1 & 13**: `buildDailySummary` & `aggregateExpenses` exclude draft/submitted records from official totals (`expectedCashInHand: 10000`) and expose combined projections separately in `provisional`.
  - Historical rate lookup, INR currency formatting, `DD-MM-YYYY` date formatting.

---

## 3. Real Firebase Firestore Emulator Suite Breakdown (15 / 15 Passed)

Executed via `firebase emulators:exec --only firestore` against actual `firestore.rules` (`src/tests/firestoreRules.test.ts`):

1. Unauthenticated access & unknown collection deny-by-default.
2. **Defect 16**: Admin parity on `stationConfig` (`adminTabVisibility`, `roleModuleAccess`, general settings), `reportConfigurations`, `errorLogs`, `baselineReferences`, `loaderExecutionHistory` — while blocked on `modules` (H. Modules) and `roleModuleAccess.super_admin`.
3. **Defect 3**: Unrestricted `shift_operator` self-provisioning blocked; Admin creates non-`super_admin` users; Admin blocked from creating/promoting `super_admin` in `users`/`staff`; physical staff delete denied.
4. **Defect 12**: Shift Operator cannot approve; Supervisor approves peer shift; approved shifts hard-locked; Super Admin self-approval denied without `emergencySelfApproval: true` + reason ≥ 10 chars, allowed with both.
5. **Defect 5**: Digital collections must start `pending`; `collections` update rejects tampering `amount`, `modeCategory`, or arbitrary fields; allows whitelisted `remarks`/`referenceNumber` and Owner+ reversal with `settlementStatus: 'reversed'` & `reversalReason >= 5`; `utrRegistry` create-only.
6. First-time station bootstrap preserves existing legacy records & is idempotent.
7. **Defect 2**: Previous business dates denied **even when no `dailyClosings` document exists**; future dates denied when `allowFutureDates == false`; closed past dates denied; historical date unlocked ONLY via server-authorized `reopenApproved: true`; `businessDate` immutable on update.
8. **Defect 4**: Clients can create `open` and submit `open → submitted`, but CANNOT forge `closed`, `verified`, `verifiedSnapshot`, `computedByServer: true`, or `reopenApproved: true` on `dailyClosings`.
9. **Defect 8**: Tanker receipt exceeding tank capacity (25,000 L > 20,000 L) denied as normal `submitted`; capacity exceptions require `pending_exception_review` + `exceptionReason >= 5` and Owner+ approval.
10. **Defect 9**: `creditLedger` rejects arbitrary status strings and missing `idempotencyKey`; accepts `'posted'` with valid `idempotencyKey`.
11. **Defect 10**: `auditLogs` blocks `server_function` spoofing, financial action forgery (`approve_shift`), and UID/role impersonation; permits only whitelisted `client_telemetry` actions; strictly append-only.
12. Cash denominations paise-exact math verification rejects tampered totals (`65393.55`) and accepts exact workbook paise total (`65253.12` incl. `16253.12` loose coins).
13. Cross-station isolation & deactivated user holding stale `super_admin` custom claim blocked immediately.
14. **Defect 14**: Disabled Lubricants module blocks writes at Firestore layer; 2T meter readings enforce deterministic `docId == idempotencyKey` (rejecting random doc IDs); SoD blocks self-approval on 2T & petty cash movements.
15. **Defect 6 (Real Emulator Transactional Concurrency)**: Two parallel `runTransaction` ₹800 settlements racing on a ₹1,000 credit balance serialize atomically — **exactly 1 succeeds and 1 fails (`OVER_SETTLEMENT`)**, final persisted `cachedOutstandingBalance === 200` and `ledgerVersion === 2`, and duplicate deterministic ID retry fails cleanly (`DUPLICATE_SETTLEMENT`).

---

## 4. Known Scope Boundaries & Live Deployment Prerequisites

- **Live Firebase Deployment Not Executed**: This verification ran locally and against the local Firebase Firestore Emulator. Live deployment of `firestore.rules`, `firestore.indexes.json`, and `functions/src/index.ts` to project `master-woodland-ww2pc` must be executed by an authenticated Firebase project administrator following `DEPLOYMENT_AND_ROLLBACK.md`.
- **Fail-Closed Cloud Functions Dependency**: Because Defect 11 enforces fail-closed behavior on the 6 critical backend operations (`assignStaffUserRole`, `updateStationModulesSuperAdminOnly`, `transitionRetailShiftState`, `settleDigitalCollectionUtr`, `transitionDailyClosingState`, `postCreditSettlement`), **deploying `functions/` BEFORE deploying the new frontend bundle** is mandatory so live production calls succeed.
