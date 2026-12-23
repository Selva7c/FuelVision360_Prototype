# FuelVision 360 — Cloud Functions Integration Test Report

**Test Suite File:** `/src/tests/functionsEmulator.test.ts`  
**Command Executed:** `npm run build:functions && npm run test:functions`  
**Tested Runtime Matrix:** Node.js `v22.24.0` · Adoptium Temurin OpenJDK **`25.0.5.1` LTS** · Pinned **`firebase-tools@16.0.1`** (`functions/tsconfig.json` includes `"rootDir": "src"`)  
**Emulator Stack:** Firebase Auth Emulator (`127.0.0.1:9099`) + Firestore Emulator (`127.0.0.1:8085`, named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`) + Cloud Functions Emulator (`127.0.0.1:5001`, region `us-central1`, Node 22)  
**Target Project:** `master-woodland-ww2pc`  
**Re-Verified Execution Result:** **6/6 test suites (25/25 scenarios) PASS, 0 FAIL, 0 SKIPPED** (`27.3s` total emulator run, 0 Java version warnings)  
**Status Classification:** **Cloud Functions Emulator tested** (Live production deployment: **Blocked** — requires Blaze plan & explicit release authorization).

---

## 1. Critical Runtime Bugs Caught & Fixed by Real Emulator Execution

Running the actual compiled Cloud Functions inside the Firebase Emulators surfaced **two genuine runtime defects** that static typechecking (`tsc`) and unit tests did not detect:

1. **FV-001 (P0 — Runtime HTTP 500 Crash)**: Under `firebase-admin@^13.0.0`, combining `import * as admin from 'firebase-admin'` with modular `getFirestore` left `admin.firestore.FieldValue` undefined at runtime, causing `TypeError: Cannot read properties of undefined (reading 'serverTimestamp')` across all 6 callables. Fixed by importing `{ FieldValue, getFirestore, type Transaction }` from `'firebase-admin/firestore'` and replacing all 8 `admin.firestore.FieldValue.serverTimestamp()` calls with `FieldValue.serverTimestamp()`.
2. **FV-004 (P1 — Firestore Trigger Worker Crash)**: `syncUserRoleClaims` called `admin.auth().setCustomUserClaims()` without catching `auth/user-not-found` when `/users/{uid}` documents were deleted or written without a corresponding Auth user, killing the trigger worker. Fixed with graceful `auth/user-not-found` handling.

---

## 2. All 7 Exported Cloud Functions Verified

| # | Exported Function | Type / Trigger | Region & Named DB Binding | Verification Status |
|---|---|---|---|---|
| 1 | `syncUserRoleClaims` | Firestore `onDocumentWritten` (`users/{userId}`) | `us-central1` · `database: 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c'` | **Cloud Functions Emulator tested + Browser E2E tested** (verified syncing claims on named DB writes & graceful handling on delete) |
| 2 | `assignStaffUserRole` | Callable (`onCall`) | `us-central1` · `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` | **Cloud Functions Emulator tested** |
| 3 | `transitionRetailShiftState` | Callable (`onCall`) | `us-central1` · `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` | **Cloud Functions Emulator tested** |
| 4 | `settleDigitalCollectionUtr` | Callable (`onCall`) | `us-central1` · `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` | **Cloud Functions Emulator tested** |
| 5 | `updateStationModulesSuperAdminOnly` | Callable (`onCall`) | `us-central1` · `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` | **Cloud Functions Emulator tested** |
| 6 | `transitionDailyClosingState` | Callable (`onCall`) | `us-central1` · `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` | **Cloud Functions Emulator tested** |
| 7 | `postCreditSettlement` | Callable (`onCall`) | `us-central1` · `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` | **Cloud Functions Emulator tested** |

---

## 3. Complete 25-Scenario Integration Matrix

| Scenario | Description | Expected Behavior | Verified Result |
|---|---|---|---|
| **1** | Unauthenticated request rejection | `unauthenticated` | **PASS** |
| **2** | Unverified email rejection | `permission-denied` | **PASS** |
| **3** | Deactivated user rejection (regular Admin + deactivated Bootstrap Super Admin) | `permission-denied` for both | **PASS** |
| **4** | Bootstrap Super Admin (`kumar.selva.c@gmail.com`) access | Authorized for H. Modules, admin callables, and all 11 named-DB collections | **PASS** |
| **5** | Role escalation prevention & sole-SA lockout guard | Admin cannot grant/modify `super_admin`; Operator rejected; sole active SA self-deactivation returns `failed-precondition` | **PASS** |
| **6** | Cross-station access denial | `station-other` Super Admin rejected (`permission-denied`) on `station-main` callables | **PASS** |
| **7** | Retail shift submit & approve with server recalculation | Tampered client `totalAmount: 1` overwritten by server to `₹10,263.00` (100L × ₹102.63); locked on approve | **PASS** |
| **8** | Self-approval prevention (SoD) & emergency override | Operator denied approve; SA self-approval denied without override, allowed WITH explicit flag + ≥10 char reason | **PASS** |
| **9** | Exceptional unlock of approved shift | Supervisor denied; Owner short reason rejected; Owner valid reason unlocks to `draft` and appends `unlockHistory` | **PASS** |
| **10** | Digital UTR settlement (`settleDigitalCollectionUtr`) | Normalizes `"  utr 9988 7766 "` -> `"UTR99887766"`, locks collection, writes `utrRegistry` | **PASS** |
| **11** | Duplicate UTR & non-digital collection rejection | Duplicate UTR returns `already-exists`; cash collection returns `failed-precondition` | **PASS** |
| **12** | **True concurrent UTR settlement** (`Promise.allSettled`) | Two simultaneous calls with identical UTR (`UTR-RACE-5555` vs `utr-race-5555`) -> **exactly 1 succeeds, 1 fails** | **PASS** |
| **13** | Credit settlement (`postCreditSettlement`) | Atomic ledger balance check + customer `ledgerVersion` increment | **PASS** |
| **14** | **True concurrent credit settlement** (`Promise.allSettled`) | Two simultaneous ₹800 settlements vs ₹1,000 balance -> **exactly 1 succeeds, 1 fails**, remaining = `₹200.00`, `ledgerVersion = 2` | **PASS** |
| **15** | Over-settlement, deactivated & missing customer prevention | Over-settlement (`₹1,500 > ₹1,000`) -> `failed-precondition`; inactive customer -> `failed-precondition`; missing -> `not-found` | **PASS** |
| **16** | Daily Closing submission (`OPEN -> SUBMITTED`) | Operator submits day cleanly (`recordVersion: 1`) | **PASS** |
| **17** | Server-side closing recomputation & denomination math check | Blocks close without denomination count; blocks tampered `physicalCashTotal`; computes exact `expectedCash: 55000`, `actualCash: 54859.57`, `cashDifference: -140.43`, `computedByServer: true`, SHA-256 `sourceRecordDigest` | **PASS** |
| **18** | Verified snapshot immutability & historical reopen | `CLOSED -> VERIFIED` captures `verifiedSnapshot` + `verifiedSnapshotHistory`; Admin reopen sets `reopenApproved: true`, preserves `verifiedSnapshot`, appends `reopenHistory`; Owner reopens past date `2026-12-10` | **PASS** |
| **19** | Super Admin-only `H. Modules` toggle | Admin denied (`permission-denied`); Bootstrap Super Admin succeeds (`modules.lubricants = true`) | **PASS** |
| **20** | Server audit log creation & immutability | Verified ≥4 `auditLogs` written with `auditSource: 'server_function'` | **PASS** |
| **21** | Idempotent retries (`postCreditSettlement`) | Re-invoking with winning `idempotencyKey` returns `already-exists` (zero duplicate entry) | **PASS** |
| **22** | Stale `recordVersion` rejection | Stale version on retail shift, UTR settlement, and daily closing returns `aborted` | **PASS** |
| **23** | Malformed payload rejection | Invalid role, non-boolean `active`, non-boolean module flags return `invalid-argument` | **PASS** |
| **24** | Backend unavailable fail-closed behavior | Nonexistent callable fails closed; unit test 20 confirms `invokeTrustedCallable` never silently falls back to direct Firestore write | **PASS** |
| **25** | Account deactivation & token revocation | `assignStaffUserRole(active: false)` sets Auth custom claims `{ role: 'revoked', active: false }` AND advances Auth `validSince` timestamp (`revokeRefreshTokens`); `syncUserRoleClaims` trigger independently verified syncing claims on named DB | **PASS** |
