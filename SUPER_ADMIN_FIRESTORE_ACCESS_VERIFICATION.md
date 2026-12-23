# FuelVision 360 — Super Admin Firestore Access Verification

**Target Account:** `kumar.selva.c@gmail.com` (Bootstrap Super Admin)  
**Firebase Project:** `master-woodland-ww2pc`  
**Named Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
**Functions Region:** `us-central1`  
**Updated:** 2026-12-23 (UTC)

---

## 1. Summary of the 11 Affected Collections

All 11 collections previously reported as failing on the Dashboard were investigated individually against their exact Firestore security rules and exact frontend query shapes:

1. `baselineReferences` (Owner+ `get` by deterministic doc ID `{stationId}_baseline_2026-12-17`)
2. `staff` (Staff `list` filtered by `where('stationId', '==', sid)`)
3. `tanks` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
4. `reportConfigurations` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
5. `tankerReceipts` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
6. `tankDips` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
7. `stockAdjustments` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
8. `creditLedger` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
9. `lubricantTransactions` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
10. `lubricant2TMeterReadings` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)
11. `pettyCashMovements` (Staff `list` filtered by `where('stationId', '==', sid), orderBy(documentId()), limit(500)`)

---

## 2. Root Causes Identified & Fixed

1. **Rule evaluation budget & repeated `userDoc()` calls (`firestore.rules`)**: Prior rules invoked `userDoc()` multiple times inside helper chains, triggering Firestore's expression-count ceiling warning and fragile list-query evaluation. Rewritten into single-pass O(1) `effectiveRole()` and `matchesStaffStation(sid)` helpers.
2. **Bootstrap email case-sensitivity & profile drift (`firestore.rules`, `src/services/firestoreService.ts`, `src/utils/calculations.ts`, `functions/src/index.ts`)**:
   - Standardized case-insensitive matching (`request.auth.token.email.lower() == 'kumar.selva.c@gmail.com'`) across Firestore rules, frontend role resolution, and Cloud Functions.
   - Preserved **deactivation enforcement**: if `/users/{uid}` exists with `active == false`, even `kumar.selva.c@gmail.com` is denied across all 11 collections and all Cloud Functions (no silent bypass).
   - Preserved **station isolation**: if `/users/{uid}` assigns a custom `stationId`, `matchesStaffStation(sid)` enforces that assigned station and blocks cross-station queries.
   - `ensureUserProfile()` reconciles drifted active bootstrap profiles (`role !== 'super_admin'`) instead of letting stale role fields downgrade the Super Admin, and rejects unverified/deactivated users cleanly.
3. **Frontend query gating (`src/services/firestoreService.ts`, `src/App.tsx`)**:
   - `fetchMasterData(stationId, actorRole)` queries `baselineReferences` only when `hasPermission(actorRole, 'view.baselineReference')` (Owner / Admin / Super Admin), preventing false permission alerts for Shift Operators and Supervisors.
   - Removed the synthetic active user fallback in `src/App.tsx`; denied/deactivated logins render the **Station Access Restricted** screen.
4. **Strict Named Database & Region Binding (`src/firebase.ts`, `firebase.json`, `functions/src/index.ts`)**:
   - Removed any silent fallback to `(default)` in `src/firebase.ts` and pinned `getFunctions(app, 'us-central1')`, matching `firebase.json` and `functions/src/index.ts` so frontend, rules, and backend callables operate strictly on `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`.

---

## 3. Verification Matrix Across All 6 Actor Profiles (Rules + Functions + Automated Browser E2E)

| Actor Profile | `baselineReferences` (`station-main`) | 10 Staff Collections (`station-main`) | Cross-Station (`station-other`) | Verification Method |
|---|---|---|---|---|
| **1a. Verified Bootstrap Super Admin (`kumar.selva.c@gmail.com`, provisioned)** | **ALLOW** | **ALLOW (10/10)** | **DENY (11/11)** | **Firestore Emulator tested + Named DB Emulator tested + Automated Browser E2E (`npm run test:e2e`)** |
| **1b. Verified Bootstrap Super Admin (mixed-case `Kumar.Selva.C@Gmail.com`, fresh)** | **ALLOW** | **ALLOW (10/10)** | **DENY (11/11)** | **Firestore Emulator tested** |
| **1c. Deactivated Bootstrap Super Admin (`active: false`)** | **DENY** | **DENY (10/10)** | **DENY (11/11)** | **Firestore Emulator tested + Cloud Functions Emulator tested** |
| **2. Admin (`admin@durai.in`)** | **ALLOW** | **ALLOW (10/10)** | **DENY (11/11)** | **Firestore Emulator tested + Automated Browser E2E (`npm run test:e2e`, `H. Modules` count = 0)** |
| **3. Owner (`owner@durai.in`)** | **ALLOW** | **ALLOW (10/10)** | **DENY (11/11)** | **Firestore Emulator tested + Automated Browser E2E (`npm run test:e2e`)** |
| **4. Supervisor / Manager (`sup@durai.in`)** | **DENY** (Owner+ only) | **ALLOW (10/10)** | **DENY (11/11)** | **Firestore Emulator tested + Automated Browser E2E (`npm run test:e2e`)** |
| **5. Shift Operator (`op@durai.in`)** | **DENY** (Owner+ only) | **ALLOW (10/10)** | **DENY (11/11)** | **Firestore Emulator tested + Automated Browser E2E (`npm run test:e2e`, 0 Dashboard alerts)** |
| **6. Unauthorized (Unauthenticated / Unverified Bootstrap / Deactivated Staff / Stranger)** | **DENY** | **DENY (10/10)** | **DENY (11/11)** | **Firestore Emulator tested + Automated Browser E2E (deactivated blocked) + Live REST HTTP 403 verified (unauth)** |

---

## 4. Security Controls Preserved

- No `allow read, write: if true` rules exist anywhere (`eslint firestore.rules`: 0 errors, 0 warnings).
- Unauthenticated access remains denied on all 33 collections (verified live via Firestore REST API returning HTTP `403 PERMISSION_DENIED` on all 11 collections).
- Station isolation remains strictly enforced across all roles, including Super Admin.
- Financial protections (`dailyClosings` server authority, `auditLogs` append-only immutability, `utrRegistry` create-only lock, approved record hard-locks, and Turn 2 `tankerReceipts`/`collections`/`creditLedger` guards) remain intact and tightened.
- Failed database reads are never masked as empty collections.

---

## 5. Remaining Live Verification Limitation

- **Turn 1 rules** were deployed to live `master-woodland-ww2pc` / `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` and confirmed blocking unauthenticated REST calls.
- **Turn 2 rules hardening** (3 additional write guards) has passed all Emulator tests (`16/16`), but has **not** yet been pushed to live production per Requirement 9 (no unauthorized production deployment).
- Interactive live Google OAuth sign-in as `kumar.selva.c@gmail.com` on the live production URL requires the account owner's Google credentials and cannot be automated from this container; full automated browser E2E regression (`npm run test:e2e`) passed in Chromium across all 5 roles + deactivated user with **0 failed collections** and **0 console errors**.
