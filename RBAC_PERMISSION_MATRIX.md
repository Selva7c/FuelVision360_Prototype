# FuelVision 360 — Authoritative Five-Role RBAC Permission Matrix

**Customer:** DURAI ENERGY FUELS  
**Authoritative Source:** `src/utils/calculations.ts`, `firestore.rules`, `functions/src/index.ts`  
**Total Roles:** 5 (`shift_operator`, `supervisor_manager`, `owner`, `admin`, `super_admin`)  
**Total Permissions:** 82 across 19 permission prefixes (`adjustment`, `approve`, `audit`, `config`, `create`, `delete`, `edit`, `export`, `lock`, `referenceLoader`, `reopen`, `return`, `reversal`, `screen`, `staff`, `submit`, `system`, `unlock`, `view`)

## 1. Core Governance Rules

1. **Admin = Super Admin except H. Modules**: Admin has full functional parity with Super Admin across all operational and administrative capabilities — including Report Configuration (16 Reports), System Error Log, 17-12-2026 Reference Loader, Roles & Responsibilities, Master Data CRUD, and Shared Staff Management — with **only** `H. Modules` (`adminTab:modules` / `stationConfig.modules`) reserved exclusively for Super Admin.
2. **Protected Super Admin Identity Safeguard**: Admin cannot create, promote, deactivate, or modify any `super_admin` user/staff record or tamper with the `super_admin` column in `roleModuleAccess`. This safeguard is enforced independently in `src/utils/calculations.ts`, `firestore.rules`, and `functions/src/index.ts` (`assignStaffUserRole`).
3. **Consistent Separation of Duties (SoD)**: No role (including Supervisor, Owner, Admin, and Super Admin by default) can silently self-approve their own submitted financial records (`retailTransactions`, `cashDenominations`, `expenses`, `tankerReceipts`, `tankDips`, `lubricantTransactions`, `lubricant2TMeterReadings`, `pettyCashMovements`, `dailyClosings`). Emergency Super Admin self-approval requires explicit `emergencySelfApproval: true` AND `emergencySelfApprovalReason.length >= 10` enforced identically across UI, Firestore Security Rules, and Cloud Functions.
4. **Zero-Trust Enforcement**: Permissions are never derived from `localStorage`. Deactivated users (`users/{uid}.active === false`) are blocked immediately in Firestore Security Rules and Cloud Functions even if holding stale custom auth claims. Unrestricted client `shift_operator` self-provisioning is blocked.

## 2. Complete 82-Permission × 5-Role Matrix

| # | Permission Key | Prefix | Shift Operator | Supervisor / Manager | Owner | Admin | Super Admin |
|---|---|---|---|---|---|---|---|
| 1 | `screen.dashboard` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 2 | `screen.retail` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 3 | `screen.tankStock` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 4 | `screen.collections` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 5 | `screen.creditLedger` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 6 | `screen.cashDenominations` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 7 | `screen.expenses` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 8 | `screen.dailySummary` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 9 | `screen.lubricants` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 10 | `screen.reports` | `screen` | Yes | Yes | Yes | Yes | Yes |
| 11 | `view.operationalHistory` | `view` | Yes | Yes | Yes | Yes | Yes |
| 12 | `create.retailShift` | `create` | Yes | Yes | Yes | Yes | Yes |
| 13 | `create.tankDip` | `create` | Yes | Yes | Yes | Yes | Yes |
| 14 | `create.tankerReceipt` | `create` | Yes | Yes | Yes | Yes | Yes |
| 15 | `create.collection` | `create` | Yes | Yes | Yes | Yes | Yes |
| 16 | `create.creditEntry` | `create` | Yes | Yes | Yes | Yes | Yes |
| 17 | `create.cashDenomination` | `create` | Yes | Yes | Yes | Yes | Yes |
| 18 | `create.expense` | `create` | Yes | Yes | Yes | Yes | Yes |
| 19 | `create.lubricantEntry` | `create` | Yes | Yes | Yes | Yes | Yes |
| 20 | `edit.draftRecords` | `edit` | Yes | Yes | Yes | Yes | Yes |
| 21 | `delete.draftRecords` | `delete` | Yes | Yes | Yes | Yes | Yes |
| 22 | `submit.retailShift` | `submit` | Yes | Yes | Yes | Yes | Yes |
| 23 | `submit.tankDip` | `submit` | Yes | Yes | Yes | Yes | Yes |
| 24 | `submit.collection` | `submit` | Yes | Yes | Yes | Yes | Yes |
| 25 | `submit.cashDenomination` | `submit` | Yes | Yes | Yes | Yes | Yes |
| 26 | `submit.expense` | `submit` | Yes | Yes | Yes | Yes | Yes |
| 27 | `submit.lubricantEntry` | `submit` | Yes | Yes | Yes | Yes | Yes |
| 28 | `export.print` | `export` | Yes | Yes | Yes | Yes | Yes |
| 29 | `export.pdf` | `export` | Yes | Yes | Yes | Yes | Yes |
| 30 | `view.financialReports` | `view` | No | Yes | Yes | Yes | Yes |
| 31 | `submit.dailyClosing` | `submit` | No | Yes | Yes | Yes | Yes |
| 32 | `approve.retailShift` | `approve` | No | Yes | Yes | Yes | Yes |
| 33 | `approve.tankDip` | `approve` | No | Yes | Yes | Yes | Yes |
| 34 | `approve.tankerReceipt` | `approve` | No | Yes | Yes | Yes | Yes |
| 35 | `approve.settlement` | `approve` | No | Yes | Yes | Yes | Yes |
| 36 | `approve.cashDenomination` | `approve` | No | Yes | Yes | Yes | Yes |
| 37 | `approve.expense` | `approve` | No | Yes | Yes | Yes | Yes |
| 38 | `approve.lubricantEntry` | `approve` | No | Yes | Yes | Yes | Yes |
| 39 | `approve.dailyClose` | `approve` | No | Yes | Yes | Yes | Yes |
| 40 | `return.forCorrection` | `return` | No | Yes | Yes | Yes | Yes |
| 41 | `lock.records` | `lock` | No | Yes | Yes | Yes | Yes |
| 42 | `export.excel` | `export` | No | Yes | Yes | Yes | Yes |
| 43 | `export.csv` | `export` | No | Yes | Yes | Yes | Yes |
| 44 | `staff.view` | `staff` | No | Yes | Yes | Yes | Yes |
| 45 | `view.auditLogs` | `view` | No | No | Yes | Yes | Yes |
| 46 | `view.baselineReference` | `view` | No | No | Yes | Yes | Yes |
| 47 | `audit.view` | `audit` | No | No | Yes | Yes | Yes |
| 48 | `approve.stockAdjustment` | `approve` | No | No | Yes | Yes | Yes |
| 49 | `approve.dailyVerify` | `approve` | No | No | Yes | Yes | Yes |
| 50 | `unlock.approvedRecord` | `unlock` | No | No | Yes | Yes | Yes |
| 51 | `reopen.closedBusinessDay` | `reopen` | No | No | Yes | Yes | Yes |
| 52 | `adjustment.financial` | `adjustment` | No | No | Yes | Yes | Yes |
| 53 | `adjustment.stock` | `adjustment` | No | No | Yes | Yes | Yes |
| 54 | `reversal.payment` | `reversal` | No | No | Yes | Yes | Yes |
| 55 | `reversal.credit` | `reversal` | No | No | Yes | Yes | Yes |
| 56 | `reversal.expense` | `reversal` | No | No | Yes | Yes | Yes |
| 57 | `screen.admin` | `screen` | No | No | No | Yes | Yes |
| 58 | `config.stationDetails` | `config` | No | No | No | Yes | Yes |
| 59 | `config.fuelProducts` | `config` | No | No | No | Yes | Yes |
| 60 | `config.lubricantsCatalog` | `config` | No | No | No | Yes | Yes |
| 61 | `config.dispensersNozzles` | `config` | No | No | No | Yes | Yes |
| 62 | `config.fuelTanks` | `config` | No | No | No | Yes | Yes |
| 63 | `config.fuelRates` | `config` | No | No | No | Yes | Yes |
| 64 | `config.shifts` | `config` | No | No | No | Yes | Yes |
| 65 | `config.paymentModes` | `config` | No | No | No | Yes | Yes |
| 66 | `config.expenseCategories` | `config` | No | No | No | Yes | Yes |
| 67 | `config.generalSettings` | `config` | No | No | No | Yes | Yes |
| 68 | `config.reportConfiguration` | `config` | No | No | No | Yes | Yes |
| 69 | `config.guides` | `config` | No | No | No | Yes | Yes |
| 70 | `config.rolesPermissions` | `config` | No | No | No | Yes | Yes |
| 71 | `system.errorLog` | `system` | No | No | No | Yes | Yes |
| 72 | `staff.manage` | `staff` | No | No | No | Yes | Yes |
| 73 | `referenceLoader.access` | `referenceLoader` | No | No | No | Yes | Yes |
| 74 | `referenceLoader.execute` | `referenceLoader` | No | No | No | Yes | Yes |
| 75 | `edit.sellingRateOverride` | `edit` | No | No | No | Yes | Yes |
| 76 | `edit.protectedMasterFields` | `edit` | No | No | No | Yes | Yes |
| 77 | `edit.lockedRecordOverride` | `edit` | No | No | No | Yes | Yes |
| 78 | `edit.approvedExpenses` | `edit` | No | No | No | Yes | Yes |
| 79 | `delete.approvedRecords` | `delete` | No | No | No | Yes | Yes |
| 80 | `screen.superAdmin` | `screen` | No | No | No | No | Yes |
| 81 | `config.modules` | `config` | No | No | No | No | Yes |
| 82 | `staff.assignSuperAdmin` | `staff` | No | No | No | No | Yes |

## 3. Enforcement Layer Cross-Reference

| Layer | File | Enforced Controls |
|---|---|---|
| Frontend Logic & Matrix | `src/utils/calculations.ts` | `ROLE_PERMISSIONS` (82 keys), `canAccessScreen`, `canAccessAdminTab`, `canActorEditModuleForRole`, `canApproveSubmittedRecord`, `canAssignRole` |
| Firestore Security Rules | `firestore.rules` | Live `users/{uid}` lookup (`active == true`), station isolation, `isAdminOrAbove()` parity on `reportConfigurations`/`errorLogs`/`baselineReferences`/`loaderExecutionHistory`/`stationConfig` (excluding `modules` & `super_admin`), `canApproveNotSelf`, closed/previous-day immutability |
| Trusted Cloud Functions | `functions/src/index.ts` | `assignStaffUserRole`, `updateStationModulesSuperAdminOnly`, `transitionRetailShiftState`, `settleDigitalCollectionUtr`, `transitionDailyClosingState`, `postCreditSettlement` — server-side auth, live user doc check, custom claim sync, fail-closed invocation |
