# FuelVision 360 — Authoritative Business Rules Reference

**Customer:** DURAI ENERGY FUELS  
**Reference Baseline Workbook:** `17.12.2026.xlsx`  
**SHA-256 Checksum:** `c75bb02fbeb4d6c0dbe503ab0dd857337b8008f822315737017d4d0e20e7f17e`  
**Station Time Zone:** `Asia/Kolkata` (IST, UTC+05:30 — configurable via `stationConfig.timeZone`)

---

## 1. Business Date & Shift Governance

1. **Business Date ≠ Browser Calendar Date**: All financial records store an explicit `businessDate` (`YYYY-MM-DD`), evaluated against the station's configured timezone (`Asia/Kolkata`).
2. **Previous-Day Protection**: Any date strictly before station today (`businessDate < stationTodayIST`) is **read-only**, even if no `dailyClosings` document exists for that date. Enforced in `firestore.rules`, `functions/src/index.ts`, and surfaced in `AppShell.tsx`.
3. **Future-Day Protection**: Dates ahead of station today (`businessDate > stationTodayIST`) are blocked unless `stationConfig.allowFutureDates === true`.
4. **Authorized Reopening**: Historical corrections require calling the trusted Cloud Function `transitionDailyClosingState` (`targetStatus: 'open'`) with an authorized role (Owner/Admin/Super Admin) and a mandatory reason (≥ 10 characters), setting `reopenApproved: true`, preserving `verifiedSnapshot` and `verifiedSnapshotHistory`, and writing a server-side `auditLogs` entry.
5. **Shift Lifecycle**: `DRAFT → SUBMITTED → APPROVED` (hard-locked). Server-side `transitionRetailShiftState` independently recalculates every nozzle's gross dispensed litres, net saleable litres, and sales amount from `retailNozzleReadings` inside a Firestore transaction before accepting approval.

---

## 2. Daily Closing Lifecycle

`OPEN → SUBMITTED → CLOSED → VERIFIED`

- **Prohibited Transitions**: `OPEN → CLOSED`, `OPEN → VERIFIED`, `SUBMITTED → VERIFIED`, and direct client `CLOSED/VERIFIED → OPEN` are rejected in `firestore.rules` and `functions/src/index.ts`.
- **Authoritative Server Recomputation**: Closing (`CLOSED`) and Verifying (`VERIFIED`) **must** execute through `transitionDailyClosingState`, which independently queries all 8 operational collections (`retailNozzleReadings`, `collections`, `creditLedger`, `expenses`, `cashDenominations`, `lubricantTransactions`, `lubricant2TMeterReadings`, `pettyCashMovements`), filters strictly to **APPROVED / POSTED** records, computes the SHA-256 `sourceRecordDigest`, and stamps `computedByServer: true`.
- **Provisional Transparency**: Unapproved `draft`/`submitted` shifts, expenses, and denominations are excluded from official totals and shown separately in `provisional: ProvisionalDayTotals`.

---

## 3. Retail Fuel (MS & HSD) & Tank Stock Allocation

### Nozzle Calculations (Paise-Exact)
- `Gross Dispensed Litres = Closing Meter Reading − Opening Meter Reading` (or rollover formula when authorized rollover is flagged with reference & reason).
- `Net Saleable Litres = Gross Dispensed Litres − Testing Quantity` (must be ≥ 0; testing cannot exceed gross).
- `Sales Amount = roundToPaise(Net Saleable Litres × Applicable Selling Rate)`.
- **Historical Rate Protection**: Approved readings snapshot `sellingRate` (`rateSource: 'transaction_snapshot'`). Historical dates missing `fuelRateHistory` are flagged (`rateMissingFlag: true`) and never silently reconstructed from mutable `fuelProducts.currentRate`.

### Tank Stock & Variance
- **Physical Dispensed Deduction**: Tank book stock deducts `grossDispensedLitres` (including testing quantity) unless `testingReturnedToTank === true`, in which case it deducts `netLitres`.
- **Explicit Tank-to-Nozzle Allocation (No Equal-Splitting)**: Sales are allocated strictly via `reading.tankId || nozzle.tankId`. When multiple active tanks hold the same product and any nozzle/reading lacks an explicit `tankId`, `calculateTankBookAndVariance` refuses to invent an equal split and returns `mappingError` + `unmappedNozzleIds`.
- **Formula**:
  - `Expected Closing Book Stock = Opening Stock + Approved Tanker Receipts − Approved Dispensed Volume ± Approved Stock Adjustments`
  - `Stock Variance = Physical Dip Volume − Expected Closing Book Stock`
- **Tanker Receipt Capacity Control**: `quantityLitres` exceeding `tank.capacityLitres` (or projected stock exceeding capacity) is blocked from normal submission in both UI (`RetailScreen.tsx`) and `firestore.rules`, forcing `status: 'pending_exception_review'` with mandatory `exceptionReason` (≥ 5 chars) and Owner+ approval.

---

## 4. Authoritative Cash Reconciliation Formula (Workbook E42 Verified)

All monetary math uses integer paise (`toPaise` / `fromPaise`) to eliminate IEEE-754 floating-point drift.

### Expected Cash Formula (Baseline Workbook `17.12.2026.xlsx`, Cell E42)
```text
Expected Cash = Total Approved Fuel Sales
              + Cash Receipts (Credit Settlements in Cash + Other Cash Receipts)
              - Digital Collections (UPI / Paytm / Card POS / Bank Transfers)
              - Advances Paid
              - Credit Sales (Posted)
              - Approved Cash Drawer Expenses
```
*(Petty cash expenses and bank/digital expenses do NOT reduce the retail cash drawer.)*

### Physical Cash & Difference
- `Physical Cash Total = Sum(Denomination Value × Note/Coin Count) + Loose Coins Amount (₹ with paise precision)`
- `Cash Difference = Physical Cash Total − Expected Cash`
  - `0.00`: Matched / Reconciled
  - `< 0.00`: Short Cash (Variance)
  - `> 0.00`: Excess Cash (Variance)

### Exact 17-12-2026 Workbook Verification Fixture
| Metric | Workbook `17.12.2026.xlsx` | FuelVision 360 Engine | Variance |
|---|---:|---:|---:|
| MS Net Litres (Rate ₹102.63) | 609.78 L (₹62,581.72) | 609.78 L (₹62,581.72) | ₹0.00 |
| HSD Net Litres (Rate ₹94.24) | 2,718.67 L (₹2,56,207.46) | 2,718.67 L (₹2,56,207.46) | ₹0.00 |
| Total Fuel Sales | ₹3,18,789.18 | ₹3,18,789.18 | ₹0.00 |
| Digital Collections | ₹1,58,865.63 | ₹1,58,865.63 | ₹0.00 |
| Credit Sales | ₹91,200.00 | ₹91,200.00 | ₹0.00 |
| Cash Drawer Expenses | ₹3,330.00 | ₹3,330.00 | ₹0.00 |
| **Expected Cash (Cell E42)** | **₹65,393.55** | **₹65,393.55** | **₹0.00** |
| **Physical Cash (incl. ₹16,253.12 loose coins)** | **₹65,253.12** | **₹65,253.12** | **₹0.00** |
| **Cash Difference** | **−₹140.43** | **−₹140.43** | **₹0.00** |
| Lubes Packed + 2T Machine 1 (₹876) | ₹1,291.00 | ₹1,291.00 | ₹0.00 |

---

## 5. Collections, UTR Uniqueness & Credit Ledger

- **Collections**: Digital collections MUST start `settlementStatus: 'pending'`. Settlement requires Supervisor+ and registers a deterministic create-only `utrRegistry/{stationId}_{normalizedUtr}` lock inside a Firestore transaction. Updates enforce a strict changed-field whitelist (`amount`, `modeCategory`, `paymentModeId` are immutable); corrections use audited Owner+ reversals (`status: 'reversed'`, `settlementStatus: 'reversed'`, `reversalReason >= 5`).
- **Credit Ledger**: Accepts strictly `'posted'` and `'reversed'` statuses. Outstanding balances are calculated strictly from `'posted'` entries. Settlements run inside an atomic Firestore transaction (`postCreditSettlement`) using deterministic IDs (`credit_settle_<sanitizedKey>`) and bumping `creditCustomers.ledgerVersion` & `cachedOutstandingBalance` so concurrent settlements serialize without over-settlement.

---

## 6. Petty Cash Custody & Lubricants Separation

- **Petty Cash Float**: Maintained separately from retail cash drawer. `Closing Petty Cash = Opening Float + Approved Replenishments − Approved Petty Cash Expenses − Approved Returns to Drawer ± Approved Adjustments`.
- **Lubricants Module**: Disabled by default (`modules.lubricants: false`). Controlled exclusively by Super Admin under **H. Modules**. Disabling hides screens/reports and blocks Firestore writes without deleting historical records.
  - Period reports strictly scope opening stock (`< startDate`) and period purchases/sales/2T readings (`[startDate, endDate]`) by `stationId`.
  - 2T Machine readings enforce deterministic `docId == idempotencyKey` inside a transaction to prevent retry duplicates.

---

## 7. Workbook Baseline Importer Separation

1. **Reference / Master Baseline Import** (`import17Dec2026WorkbookBaseline`, `importScope: 'reference_master_only'`): Parses `17.12.2026.xlsx`, verifies SHA-256 and 0.00 financial variance, supports `dryRun: true`, and non-destructively writes only `fuelRateHistory`, `lubricantProducts`, `reportConfigurations`, `baselineReferences`, and `loaderExecutionHistory`.
2. **Controlled Historical Operational Import** (`import17Dec2026WorkbookOperationalRecords`, `importScope: 'historical_operational_records'`): Explicitly separate workflow requiring `confirmOperationalImport: true`, deterministic `wb17dec2026_*` IDs, non-destructive skip of existing documents, and staging imported operational records as `'submitted'` for independent approval.
