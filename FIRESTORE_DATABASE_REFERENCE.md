# FuelVision 360 — Firestore Database, Security Rules & Cloud Functions Reference

**Project:** FuelVision 360 Prototype (`master-woodland-ww2pc`)  
**Collections Reviewed & Governed:** 33 Firestore Collections  
**Composite Indexes:** 25 (declared in `firestore.indexes.json`)  
**Trusted Backend Cloud Functions:** 6 HTTPS Callables (implemented in `functions/src/index.ts`)

---

## 1. Firestore Collection Architecture (33 Collections)

| # | Collection | Category | Write Authority | Key Integrity / Immutability Rules |
|---|---|---|---|---|
| 1 | `users` | Auth & RBAC | Admin+ (non-`super_admin`), Super Admin (all) | No client `shift_operator` self-provisioning; `active == true` checked live on every request; `super_admin` escalation blocked |
| 2 | `staff` | Shared Directory | Admin+ (non-`super_admin`), Super Admin (all) | Shared across Admin & Super Admin; physical delete prohibited (`allow delete: if false`); normalized duplicate check |
| 3 | `stations` | Master Data | Admin+ / Super Admin | Station identity & contact metadata; station-isolated |
| 4 | `stationConfig` | Governance | Admin+ (all except `modules` & `super_admin` key), Super Admin (all) | `modules` (H. Modules) strictly Super Admin only; `timeZone` (`Asia/Kolkata`), `allowFutureDates`, `nonOperatingDates`, `approvedHistoricalExceptions` |
| 5 | `reportConfigurations` | Governance | Admin+ & Super Admin | Exact 16-report registry; `configVersion` monotonic increment; Owner/Supervisor/Operator read-only |
| 6 | `fuelProducts` | Master Data | Admin+ & Super Admin | MS & HSD definitions; soft-disable preserves historical references |
| 7 | `fuelRateHistory` | Master Data | Admin+ & Super Admin | Effective-dated historical fuel rates; never retroactively rewrites approved shift snapshots |
| 8 | `dispensers` | Master Data | Admin+ & Super Admin | Dispenser definitions per station |
| 9 | `nozzles` | Master Data | Admin+ & Super Admin | Includes mandatory `tankId` mapping to `tanks/{tankId}` |
| 10 | `tanks` | Master Data | Admin+ & Super Admin | Station-configurable `capacityLitres`, `productCode`, `openingBookStock` |
| 11 | `shifts` | Master Data | Admin+ & Super Admin | Shift schedules per station |
| 12 | `paymentModes` | Master Data | Admin+ & Super Admin | Cash, UPI/Digital, Card POS, Bank, Credit payment channels |
| 13 | `expenseCategories` | Master Data | Admin+ & Super Admin | Validated expense categories |
| 14 | `retailTransactions` | Operational | Staff (draft/submit), Supervisor+ (approve via SoD), Owner+ (unlock) | `DRAFT → SUBMITTED → APPROVED`; business-date & closed-day protected; `businessDate` immutable; approved hard-locked |
| 15 | `retailNozzleReadings` | Operational | Staff (draft/submit), Supervisor+ (approve via SoD) | Stores `tankId`, `grossDispensedLitres`, `testingQty`, `netLitres`, `sellingRate` snapshot; server recomputes totals on shift approval |
| 16 | `tankerReceipts` | Operational | Supervisor+ (create), Owner+ (exception approval) | Backend rule validates `quantityLitres <= tank.capacityLitres`; excess forces `pending_exception_review` + `exceptionReason >= 5` + Owner+ approval |
| 17 | `tankDips` | Operational | Staff (draft/submit), Supervisor+ (approve via SoD) | Validated tank & business date; approved dips immutable |
| 18 | `stockAdjustments` | Operational | Owner+ / Admin+ / Super Admin | Mandatory reason; audited; approved adjustments immutable |
| 19 | `collections` | Operational | Staff (create / whitelisted unsettled edit), Supervisor+ (settle), Owner+ (reverse) | Digital starts `pending`; immutable `amount`/`modeCategory`/`paymentModeId`; strict `affectedKeys().hasOnly(...)` whitelist; reversal requires `reversalReason >= 5` |
| 20 | `utrRegistry` | Integrity Lock | Supervisor+ (create-only) | Deterministic ID `{stationId}_{normalizedUtr}`; `allow update, delete: if false` prevents duplicate UTR reuse |
| 21 | `creditCustomers` | Master / Ledger | Staff (read), Supervisor+ (create/update) | Tracks `ledgerVersion` and `cachedOutstandingBalance` for atomic settlement serialization |
| 22 | `creditLedger` | Operational | Staff (create `'posted'`), Owner+ (reverse) | Strict status (`'posted'` on create, `'reversed'` on reversal); mandatory `idempotencyKey >= 5`; settlements serialized atomically |
| 23 | `cashDenominations` | Operational | Staff (draft/submit), Supervisor+ (approve via SoD) | Paise-exact rule (`isValidDenomTotal`) verifies `physicalCashTotal == notes + looseCoinsAmount`; rejects tampered totals |
| 24 | `expenses` | Operational | Staff (draft/submit), Supervisor+ (approve via SoD), Owner+ (reverse) | Approved expenses immutable; physical delete prohibited (`allow delete: if false`); custody (`cash_drawer`/`petty_cash`/`bank`) tracked |
| 25 | `pettyCashMovements` | Operational | Supervisor+ (submit), Owner+ (approve via SoD) | Tracks `replenishment`, `return_to_drawer`, and `adjustment` movements separately from retail drawer |
| 26 | `dailyClosings` | Closing Control | Staff/Supervisor (`open`/`submitted` only), **Server Cloud Function ONLY** (`closed`/`verified`/`reopenApproved`) | Client cannot forge `closed`, `verified`, `verifiedSnapshot`, `computedByServer`, or `reopenApproved`; preserves `verifiedSnapshotHistory` |
| 27 | `lubricantProducts` | Master Data | Admin+ & Super Admin | Lubricant SKU catalog & opening stock |
| 28 | `lubricantTransactions` | Operational | Blocked when `modules.lubricants == false`; Staff/Supervisor+ when enabled | `DRAFT → SUBMITTED → APPROVED` with SoD; only approved affects official stock/sales |
| 29 | `lubricant2TMeterReadings` | Operational | Blocked when `modules.lubricants == false`; Staff/Supervisor+ when enabled | Enforces deterministic `docId == idempotencyKey` on create to prevent retry duplicates; SoD on approval |
| 30 | `baselineReferences` | Audit Baseline | Admin+ & Super Admin (create-only) | Immutable SHA-256 baseline metadata (`allow update, delete: if false`) |
| 31 | `loaderExecutionHistory` | Audit Baseline | Admin+ & Super Admin (append-only) | Immutable execution history of reference/baseline imports (`allow update, delete: if false`) |
| 32 | `auditLogs` | Security Audit | **Server Functions** (`server_function`); Client restricted strictly to whitelisted `client_telemetry` | Append-only (`allow update, delete: if false`); blocks actor/role spoofing and blocks client forgery of financial/security events |
| 33 | `errorLogs` | Diagnostics | Staff (create), Admin+ & Super Admin (read/delete) | Captures UI/service errors with screen, code, and resolution; Owner/Supervisor/Operator cannot read/delete |

---

## 2. Composite Indexes (`firestore.indexes.json` — 25 Indexes)

All 25 composite indexes are declared in `firestore.indexes.json`:

1. `retailTransactions`: `(stationId ASC, businessDate DESC)`
2. `retailTransactions`: `(stationId ASC, businessDate ASC, status ASC)`
3. `retailNozzleReadings`: `(stationId ASC, businessDate DESC)`
4. `retailNozzleReadings`: `(stationId ASC, businessDate ASC, status ASC)`
5. `retailNozzleReadings`: `(stationId ASC, transactionId ASC)`
6. `tankerReceipts`: `(stationId ASC, businessDate DESC)`
7. `tankerReceipts`: `(stationId ASC, tankId ASC, businessDate DESC)`
8. `tankDips`: `(stationId ASC, businessDate DESC)`
9. `stockAdjustments`: `(stationId ASC, businessDate DESC)`
10. `collections`: `(stationId ASC, businessDate DESC)`
11. `collections`: `(stationId ASC, businessDate ASC, status ASC)`
12. `collections`: `(stationId ASC, settlementStatus ASC, businessDate DESC)`
13. `creditLedger`: `(stationId ASC, businessDate DESC)`
14. `creditLedger`: `(stationId ASC, customerId ASC, businessDate DESC)`
15. `creditLedger`: `(stationId ASC, customerId ASC, status ASC)`
16. `cashDenominations`: `(stationId ASC, businessDate DESC)`
17. `expenses`: `(stationId ASC, businessDate DESC)`
18. `expenses`: `(stationId ASC, businessDate ASC, status ASC)`
19. `pettyCashMovements`: `(stationId ASC, businessDate DESC)`
20. `dailyClosings`: `(stationId ASC, businessDate DESC)`
21. `lubricantTransactions`: `(stationId ASC, businessDate DESC)`
22. `lubricant2TMeterReadings`: `(stationId ASC, businessDate DESC)`
23. `auditLogs`: `(stationId ASC, createdAt DESC)`
24. `errorLogs`: `(stationId ASC, createdAt DESC)`
25. `loaderExecutionHistory`: `(stationId ASC, version DESC)`

---

## 3. Trusted Cloud Functions (`functions/src/index.ts`)

All 6 callables are invoked **fail-closed** by `invokeTrustedCallable` in `src/services/firestoreService.ts` (never silently falling back on unexpected errors):

1. `assignStaffUserRole`: Validates live caller doc, blocks Admin from creating/promoting/modifying `super_admin`, updates Firestore `users/{uid}`, syncs Firebase Auth custom claims (`role`, `stationId`, `active`), revokes refresh tokens on deactivation, and logs server `auditLogs`.
2. `updateStationModulesSuperAdminOnly`: Strictly verifies `super_admin` role before updating `stationConfig.modules` (H. Modules) and logs server `auditLogs`.
3. `transitionRetailShiftState`: Validates business day open in station timezone, enforces SoD (with mandatory 10+ char emergency reason for Super Admin self-approval), **independently reads and recalculates all `retailNozzleReadings` inside `runTransaction`**, updates parent & child statuses atomically, and logs server `auditLogs`.
4. `settleDigitalCollectionUtr`: Atomically validates business day, checks/creates deterministic `utrRegistry/{stationId}_{utr}`, settles the collection (`status: 'locked'`, `settlementStatus: 'settled'`), and logs server `auditLogs`.
5. `transitionDailyClosingState`: Enforces strict `OPEN → SUBMITTED → CLOSED → VERIFIED` and audited reopen (`reopenApproved: true`, reason ≥ 10 chars, preserving `verifiedSnapshot` & `verifiedSnapshotHistory`), **independently queries all 8 operational collections inside `runTransaction`**, filters strictly to approved/posted records, recomputes E42 expected cash, physical cash, variance, lubes, petty cash, and SHA-256 `sourceRecordDigest`, stamps `computedByServer: true`, and logs server `auditLogs`.
6. `postCreditSettlement`: Reads `creditCustomers/{customerId}` and `creditLedger` **inside `runTransaction`**, uses deterministic doc ID `credit_settle_<sanitizedKey>`, rejects duplicate/over-settlement, atomically writes the `'posted'` settlement and increments `creditCustomers.ledgerVersion` & `cachedOutstandingBalance`, and logs server `auditLogs`.

---

## 4. Pagination & Fail-Visible Retrieval Contract

- `fetchMasterData`, `fetchStationOperationalData`, and `fetchAuditLogsWithMeta` in `src/services/firestoreService.ts` use cursor-based `startAfter` pagination instead of hard 50/200/300 record caps.
- Failed Firestore queries are **never** silently treated as empty arrays (`[]`). They populate `failedCollections`, `incompleteCollections`, and `fetchErrors`, display an actionable alert banner in `App.tsx`, and block official report exports in `ReportsScreen.tsx`.
