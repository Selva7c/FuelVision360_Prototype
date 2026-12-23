# FuelVision 360 — Business & Operational Workflows

## 1. Purpose

This guide explains the petrol-station work that FuelVision is intended to support. It separates general operational concepts from rules that must be confirmed against DURAI ENERGY FUELS' approved Excel workbook and actual practices.

**Rule:** never invent a petrol-pump accounting rule. If the source workbook or owner/accountant has not confirmed it, mark it **Business confirmation required**.

## 2. The business in simple terms

A petrol station receives fuel into storage tanks, stores and dispenses it through dispensers/nozzles, records sales, receives payments, may provide customer credit, incurs expenses, counts physical cash and reconciles the day's records.

FuelVision models the operational chain:

`Supplier delivery → Tank stock → Nozzle meter readings → Sales → Payment collection / Credit → Cash & expenses → Daily reconciliation → Approval → Reports`

A single business day is a controlled accounting period. The station's business date is configured around Asia/Kolkata (IST) in the current source.

## 3. Key words explained

| Term | Meaning | Why it matters |
|---|---|---|
| MS | Motor Spirit (petrol) | A fuel product with its own rate, stock and sales |
| HSD | High Speed Diesel | A separate product; do not combine its litres/rate with MS |
| Tank | Storage vessel for fuel | Physical stock must be compared with book stock |
| Dispenser | Pump equipment delivering fuel | Holds one or more metering nozzles |
| Nozzle | Delivery point with a meter | Opening/closing meter readings help calculate dispensed quantity |
| Meter reading | Totalizer value displayed by a nozzle meter | Difference between readings is a basis for dispensed litres |
| Shift | A defined operator work period | Allows accountability and handover |
| Rate history | Product price and its effective date | Historical sales must use the rate valid at that time |
| Tanker receipt | Fuel received from supplier | Increases stock after receipt is accepted |
| Tank dip | Physical measurement of tank contents | Helps identify physical-vs-book stock variance |
| Stock adjustment | Controlled correction to stock | Must have reason and approval trail |
| Collection | Money received against sales | Cash, UPI, card/POS or other channels need reconciliation |
| UTR | Unique Transaction Reference | Helps trace a digital payment settlement |
| Credit ledger | Customer-wise debit/credit history | Outstanding balance must be derived consistently |
| Denomination | Count of notes/coins by value | Physical cash count is more reliable than a typed total |
| Petty cash | Small cash float for local expenses | Replenishment and spending must be tracked |
| Day closing | Formal end-of-day state transition | Prevents silent edits after submission/closure |
| Audit log | Who did what, when and to which record | Supports investigation and accountability |

## 4. Master data before daily work

The station needs correct master data before staff can record operations:
- Station identity and business details.
- Fuel products MS and HSD.
- Product rates and effective dates.
- Tanks, capacities and fuel-product mapping.
- Dispensers and nozzles, including nozzle-to-tank/product relationship.
- Shifts and shift timings.
- Payment modes.
- Staff identities and role assignments.
- Expense categories.
- Credit customers.
- Module/report configuration.

Master data is not daily sales. Changing a nozzle mapping or rate can affect later calculations and reports. Changes should be permission-controlled, effective-dated where relevant and audited.

## 5. Daily operating workflow

### Step A — Start the business day and shift

1. Select the correct station business date.
2. Confirm the shift and assigned operator.
3. Confirm active nozzles and their opening meter readings.
4. Confirm applicable fuel rates and master data.
5. Confirm the opening stock / carry-forward basis.

**Control:** prior dates are read-only unless an authorized historical reopen is recorded. Future-date writes are blocked unless explicitly enabled in station configuration. This is reflected in the source security rules; verify the user interface and callable backend enforce the same rule.

### Step B — Record retail sales

1. Select shift and nozzle.
2. Enter opening and closing meter readings as required by the screen.
3. Review calculated litres and value.
4. Separate MS and HSD totals.
5. Save draft while data is being checked.
6. Submit for review/approval according to the station's role policy.

A basic meter-difference concept is:

`Dispensed litres = Closing totalizer − Opening totalizer`

This is a conceptual explanation only. The app's exact formula, testing/bypass treatment, net saleable litres, rounding and amount calculation must be verified against the code and approved Excel. Do not assume every totalizer difference is saleable fuel.

### Step C — Record tanker receipt and stock

1. Record delivery reference, product, quantity and relevant supporting details.
2. Validate the received quantity.
3. Update the stock movement record.
4. Record tank dip/physical stock when required.
5. Investigate variance rather than silently overwriting stock.
6. Use an approved stock adjustment process if a correction is justified.

**Control:** tank capacity must be configuration-driven; never assume one fixed capacity for every station or tank.

### Step D — Record collections

1. Record each payment channel separately.
2. Capture reference/UTR for digital transactions when available/required.
3. Track settlement state (for example pending, submitted, settled, rejected or reversed where supported).
4. Match collections to the relevant sales/shift/day.
5. Investigate duplicates and unmatched collections.

A payment recorded in the app is not necessarily the same as a bank settlement. Reconciliation should distinguish payment initiation/receipt from settlement confirmation.

### Step E — Manage customer credit

1. Select the correct credit customer.
2. Record a sale/debit or receipt/credit with a reference.
3. Preserve the ledger history; do not merely overwrite an outstanding balance.
4. Recompute/check the balance from ledger entries.
5. Investigate differences between a cached balance and the ledger-derived balance.

The ledger is the transaction history. A displayed balance is a summary and must not become the only source of truth.

### Step F — Count cash and record expenses

1. Count physical notes/coins by denomination.
2. Record loose coins separately if the workflow supports them.
3. Calculate physical cash total from counts.
4. Record expenses with category and custody source (cash drawer, petty cash, bank or digital as supported).
5. Record petty-cash replenishments/returns as movements, not unexplained balance edits.
6. Compare physical cash against expected cash using the accountant-approved formula.

A denomination total is conceptually:

`Physical cash = Σ(denomination value × number of notes/coins) + separately recorded loose coins`

The exact expected-cash formula is a business rule and must be reconciled to the workbook.

### Step G — Daily summary and closing

The day summary should bring together:
- MS/HSD retail totals.
- Nozzle/shift readings.
- Stock and tank-dip information.
- Tanker receipts and adjustments.
- Collections and settlements.
- Credit ledger activity.
- Cash denominations.
- Expenses and petty-cash movements.
- Exceptions and missing/incomplete data.

The source models include a daily-closing state set: `open`, `submitted`, `closed`, `verified`. The precise actor/permission for each transition must be confirmed with the station owner and checked in UI, Firestore rules and Cloud Functions.

A recommended controlled lifecycle is:

`OPEN / DRAFT → SUBMITTED → CLOSED → VERIFIED`

After closing or verification, records should be locked against ordinary edits. Corrections should use an explicit authorized reopen/reversal/adjustment process with a reason and audit event. Do not erase or silently rewrite history.

## 6. Roles and separation of duties

The source defines five roles:

| Role | Plain-language purpose | Approval boundary |
|---|---|---|
| Shift Operator | Enter shift operations | Should not approve own submitted records |
| Supervisor / Manager | Review shift and operational records | Approval scope must be confirmed |
| Owner | Review business performance and exceptions | Owner approval scope must be confirmed |
| Admin | Manage station setup and users | Admin has restrictions on Super Admin-only controls |
| Super Admin | Platform-level configuration and exceptional control | Highest privilege; emergency self-approval must be exceptional and audited |

The exact matrix must be verified in both frontend and backend. The user interface may hide a function, but Firestore rules and trusted Cloud Functions must independently deny unauthorized requests.

## 7. Reports

The codebase has a report configuration registry; commit history describes 16 report configurations. The actual report names, filters, source fields, formulas, allowed roles and export formats must be inventoried from the report implementation before a report catalogue is considered final.

For every report, document:
- Purpose and intended reader.
- Date range and station scope.
- Included/excluded statuses.
- Source collections/records.
- Calculation formula and rounding.
- Whether incomplete data is displayed as incomplete.
- Export formats.
- Role permissions.
- Excel comparison evidence.

## 8. Exception handling

Never silently resolve:
- Meter reading decreases or rollover.
- Missing opening reading.
- Duplicate transaction or UTR.
- Tank dip variance.
- Receipt quantity mismatch.
- Negative or unexpected stock.
- Cash difference.
- Credit balance mismatch.
- Missing settlement.
- Failed Firestore collection fetch.
- Closed-day edit attempt.
- Unauthorized role action.

Each exception should have an owner, explanation, evidence, resolution reason and approval where appropriate.

## 9. Business decisions still requiring confirmation

1. Approved workbook version, baseline date and exact formulas.
2. Shift definitions and handover responsibilities.
3. Whether each retail reading is entered per nozzle/shift and how testing/bypass is treated.
4. Tanker receipt acceptance evidence and stock posting point.
5. Tank dip method and tolerance/variance approval.
6. Exact expected-cash calculation, loose coins and petty-cash treatment.
7. Collection matching and settlement reconciliation policy.
8. Credit customer limit, aging and receipt allocation rules.
9. Expense approval thresholds and allowed custody sources.
10. Day closing roles, cutoff time, reopen procedure and emergency exception policy.
11. Report list and report-level permissions.
12. Data retention, audit retention and owner/accountant sign-off.

Do not fill these gaps with assumptions. Record each confirmed decision in the master decision register and update the app/documentation together.
