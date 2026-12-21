# FuelVision 360 — DURAI ENERGY FUELS Firestore Security Specification

## 1. Centralized Five-Role RBAC Hierarchy
1. `shift_operator` (legacy `operator` mapped non-destructively)
2. `supervisor_manager`
3. `owner`
4. `admin`
5. `super_admin`

## 2. Core Data Invariants
1. **Default Deny**: Any unmatched path or collection is denied read and write access.
2. **Verified Identity**: All reads and writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Admin vs Super Admin Exclusions**:
   - `admin` has full access to station master catalogs, staff management, general settings, and 16-report configuration.
   - `admin` is **strictly blocked** in Firestore Rules, Cloud Functions, and UI from:
     1. Modifying `stationConfig.modules` (H. Modules)
     2. Creating/executing `loaderExecutionHistory` or `baselineReferences` (Reference/Sample Data Loaders)
     3. Creating, editing, revoking, or impersonating any `super_admin` user or staff record.
4. **Super Admin-Only Editable Protected Fields**:
   - Selling rate overrides on operational readings, module toggles, reference loaders, and baseline reference records are strictly editable by `super_admin` only.
5. **Hard-Lock & State Machine Integrity**:
   - `retailTransactions` & `retailNozzleReadings`: `DRAFT -> SUBMITTED -> APPROVED`. Approved shifts (`locked == true`) reject all ordinary edits and deletes; only `owner` or `super_admin` can perform an audited unlock appending to `unlockHistory`.
   - `tankDips`, `tankerReceipts`, `stockAdjustments`: Approved records are immutable. Capacity-exceeding tanker receipts require `owner`+ approval.
   - `collections` & `utrRegistry`: Digital collections start as `pending`; settlement requires `supervisor_manager`+; `utrRegistry` is create-only to guarantee idempotent single-settlement per UTR. Settled payments cannot be deleted; reversals require `owner`+.
   - `creditLedger`: Immutable posted entries; reversals require `owner`+; physical deletes denied.
   - `cashDenominations`: `DRAFT -> SUBMITTED -> APPROVED`; approved tallies are hard-locked; physical deletes denied.
   - `expenses`: Approved expenses cannot be edited or deleted; reversals require `owner`+.
   - `dailyClosings`: `OPEN -> SUBMITTED -> CLOSED -> VERIFIED`; reopen requires `owner`+; physical deletes denied.
6. **Immutable Audit Trail**: `auditLogs` are append-only (`update` and `delete` denied for all roles including `super_admin`).
