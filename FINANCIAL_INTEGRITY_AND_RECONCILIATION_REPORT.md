# FuelVision 360 — Financial Integrity & Reconciliation Report

**Station:** DURAI ENERGY FUELS  
**Currency & Precision:** Indian Rupees (`INR`, ₹) using integer paise (`toPaise` / `fromPaise`) arithmetic; fuel volumes in litres (3 decimal places).  
**Station Timezone:** `Asia/Kolkata` (IST, UTC+05:30).

---

## 1. Core Financial Formulas & Single Source of Truth

All official daily closing totals, period audit reports, and executive dashboards compute from **approved/posted/locked source records only**, never trusting client-supplied summary payloads or mutable master rates:

1. **Nozzle Sales (with Rollover & Testing Support)**:
   - Normal: `grossDispensed = closingReading - openingReading`
   - Rollover (`isRollover == true`): `grossDispensed = (meterCapacity - openingReading) + closingReading`
   - Net billable litres: `netLitres = grossDispensed - testingQty` (`testingQty <= grossDispensed`)
   - Sales amount: `salesAmount = fromPaise(Math.round(netLitres * toPaise(sellingRate)))`
   - **Server authority**: `transitionRetailShiftState` independently recomputes every child nozzle reading and parent `retailTransactions` totals inside a Firestore transaction, overwriting any tampered client totals.
2. **Expected Cash Formula (Workbook E42 Standard)**:
   - `expectedCash = totalFuelSales + receiptsTotal - digitalCollections - advancesTotal - creditSales - cashDrawerExpenses`
   - Zero double-counting: `creditLedger` `credit_sale` / `credit_collection` entries are authoritative over collection receivables/receipts when present; `petty_cash` and `bank`/`digital` expenses do **not** reduce cash drawer expected cash.
   - **Defect `FV-014` Closed During Load Testing**: Fixed `buildPeriodAuditReport()` (`src/utils/calculations.ts:1948`) so Day-Wise and Period `creditSales` totals source `summary.expectedCashFormulaBreakdown.creditSales` (matching `expectedCash` when credit sales are posted solely in `creditLedger`) rather than legacy `collections.creditReceivablesTotal`.
3. **Physical Cash Denominations & Variance**:
   - `physicalCashTotal = 500*d500 + 200*d200 + 100*d100 + 50*d50 + 20*d20 + 10*d10 + 5*d5 + 2*d2 + 1*d1 + looseCoinsAmount` (supports exact paise such as `₹16,253.12` -> `₹65,253.12`).
   - Enforced independently in **three layers**: `src/utils/calculations.ts`, `firestore.rules` (rejects mismatch > ₹0.01), and `transitionDailyClosingState` Cloud Function (recomputes paise from `counts` and rejects tampered totals).
   - `cashDifference = physicalCashTotal - expectedCash` (negative = cash shortage, positive = excess).
4. **Tank Stock & Variance**:
   - Book stock reduces by **gross dispensed** litres (excluding testing only if explicitly returned to tank), excludes `draft` nozzle readings, maps nozzles explicitly to `tankId` (no arbitrary equal-splitting across tanks), and enforces station-configurable tank capacity with Owner+ exception review (`pending_exception_review`).
5. **Historical Rate Protection**:
   - `resolveEffectiveRateDetailed()` uses immutable `fuelRateHistory` by `effectiveDate <= businessDate` and never reconstructs historical sales from mutable `products.currentRate` when rate history is missing.
6. **Credit Ledger & Concurrency Protection**:
   - Only `status == 'posted'` entries enter customer balances.
   - `postCreditSettlement` computes outstanding balance from `creditLedger` inside a Firestore `runTransaction()`, validates customer exists/active/same-station, blocks over-settlement, enforces deterministic `idempotencyKey`, and bumps `creditCustomers.ledgerVersion` so simultaneous settlements strictly serialize.
7. **Digital Payment UTR Deduplication**:
   - `settleDigitalCollectionUtr` normalizes UTR (uppercase, whitespace stripped, 4–64 chars), enforces `modeCategory == 'digital'` and non-reversed status, and atomically writes `utrRegistry/{stationId}_{normalizedUtr}` (create-only in rules) + locks the collection.
   - Direct client updates on `collections` also require `existsAfter(.../utrRegistry/...)` in `firestore.rules`.
8. **Daily Closing Lifecycle & Verified Snapshot**:
   - Strict `OPEN -> SUBMITTED -> CLOSED -> VERIFIED` state machine with no state skipping.
   - `CLOSED` and `VERIFIED` are **server-only** (`transitionDailyClosingState` computes all fields in integer paise, stamps `computedByServer: true`, generates SHA-256 `sourceRecordDigest`, and captures immutable `verifiedSnapshot` + `verifiedSnapshotHistory`).
   - Previous business dates are read-only **even if no `dailyClosings` document exists**, unless Owner/Admin/Super Admin invokes audited historical reopen (`reopenApproved: true`, mandatory reason, `reopenHistory` preserved).
9. **16-Report Registry & Exports**:
   - All 16 reports preserved with exact canonical names; exports (CSV, Excel, PDF, Print) enforce role permissions, report enabled state, approval preconditions, watermarks, and audit metadata.

---

## 2. Automated Verification & Load / Scale Results

| Test Suite | Tests Run | Passed | Failed | Skipped / Blocked | Classification |
|---|---|---|---|---|---|
| `npm run test:unit` (`calculations`, `financial`, `concurrency`, `rbac`, `reports`, `staff`, `workbookOoxml`) | 46 | **45** | **0** | **1** (missing external `17.12.2026.xlsx`) | **Unit tested** (includes zero-vulnerability OOXML `.xlsx` parser/writer, `FV-015` workbook receipts/advances reconciliation, and 5,000-row export/re-parse in `371.9ms`) |
| `npm run test:load` (`loadPerformance.test.ts` — 365-day full-year dataset: 2,920 nozzle readings, 1,460 collections, 730 credit entries, 730 expenses totaling **₹3,56,22,540.00** fuel sales & **₹54,75,000.00** credit sales; 50-way concurrent UTR dedup; bounded pagination check) | 3 | **3** | **0** | **0** | **Unit & Load tested** (**88.9ms** execution, **0.00 paise drift**) |
| `npm run test:rules` (`firestoreRules.test.ts` on Temurin Java `25.0.5.1` LTS + `firebase-tools@16.0.1` — business date locks, closing forgery, tank capacity, denomination paise math, credit concurrency, UTR atomic lock, Lubricants 2T idempotency) | 16 | **16** | **0** | **0** | **Firestore Emulator tested** (`14.6s`, 0 warnings) |
| `npm run test:functions` (`functionsEmulator.test.ts` on Temurin Java `25.0.5.1` LTS + `firebase-tools@16.0.1` — server retail recalculation, true concurrent UTR & credit races, server closing recomputation, tampered denomination rejection, verifiedSnapshot immutability, fail-closed client behavior) | 6 suites (25 scenarios) | **6 (25/25)** | **0** | **0** | **Cloud Functions Emulator tested** (`27.3s`, 0 warnings) |

---

## 3. Historical Customer Workbook (`17.12.2026.xlsx`) — Honest Blocked Status

- **Workspace Audit**: Verified via filesystem search (`find . -maxdepth 4 -iname "*.xlsx"`) that the external customer spreadsheet `17.12.2026.xlsx` is **not present** in this container workspace.
- **Zero Fabrication Policy**: No synthetic substitute was created to simulate the customer's real spreadsheet. The OOXML `.xlsx` parser/writer mechanics (`ooxmlWorkbook.ts`), `parseAndValidate17Dec2026Workbook` receipts/advances reconciliation (`FV-015`), paise denomination formula (`₹65,253.12` with `₹16,253.12` loose coins -> `-₹140.43` variance against `₹65,393.55` E42 expected cash), and 2T/Lubricants calculations are unit-tested on pure formulas and synthetic structure tests, while the authentic customer file SHA-256 & workbook ingestion test remains explicitly reported as:
  `SKIP — BLOCKED: External customer source workbook 17.12.2026.xlsx is not present in this environment (no synthetic substitute permitted).`
- **Action Required Before Go-Live**: Supply the authentic `17.12.2026.xlsx` file in the release verification environment and re-run `npm run test:unit` so Test 13 executes against the real customer workbook and validates its exact SHA-256 and cell totals.
