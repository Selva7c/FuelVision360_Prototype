# FuelVision 360 — Super Admin Firestore Access Verification Report

**Date:** 2026-12-22  
**Target Firebase Project:** `master-woodland-ww2pc`  
**Target Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
**Bootstrap Super Admin Account:** `kumar.selva.c@gmail.com`  
**Authoritative Station Scope:** `station-main` (or the user's assigned `stationId` in `/users/{uid}`)

---

## 1. Root Cause Analysis

Inspection of the running application (`src/firebase.ts`, `firebase-applet-config.json`), Dashboard data loaders (`src/services/firestoreService.ts`, `src/App.tsx`), repository rules (`firestore.rules`, `firebase-blueprint.json`), Cloud Functions (`functions/src/index.ts`), and prior audit documentation (`FINAL_CORRECTION_SUMMARY.md`, `QA_TEST_REPORT.md`) identified **one primary production cause** and **four authorization/security consistency defects**:

### Primary Root Cause — Stale Deployed Firestore Rules on `master-woodland-ww2pc`
1. The application connects to Firebase project `master-woodland-ww2pc`, named Firestore database `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (verified from `firebase-applet-config.json`, `src/firebase.ts`, and live browser Firestore network requests).
2. Prior engineering changes added 11 newer collections to `firestore.rules` locally and enabled fail-visible error reporting (`captureFailure: true`) on Dashboard queries, **but never deployed the updated `firestore.rules` to the live Firebase project** (also confirmed in `FINAL_CORRECTION_SUMMARY.md` and `QA_TEST_REPORT.md`, and mirrored by `firebase-blueprint.json` still containing only the original 17 collections).
3. Consequently, when `kumar.selva.c@gmail.com` logged in, all queries against the 11 newer collections fell through to the deployed global default-deny rule `match /{document=**} { allow read, write: if false; }`:
   - `baselineReferences` (`getDoc` on `${stationId}_baseline_2026-12-17`)
   - `staff` (`where('stationId', '==', stationId)` + `orderBy(documentId())` + `limit(500)` and real-time `onSnapshot`)
   - `tanks` (`where('stationId', '==', stationId)` + `orderBy(documentId())` + `limit(500)`)
   - `reportConfigurations`
   - `tankerReceipts`
   - `tankDips`
   - `stockAdjustments`
   - `creditLedger`
   - `lubricantTransactions`
   - `lubricant2TMeterReadings`
   - `pettyCashMovements`

### Secondary Consistency & Security Defects Identified and Fixed
1. **Bootstrap Account Deactivation Bypass Across All Layers:**
   - `firestore.rules` (`isBootstrappedSuperAdmin()`), `src/utils/calculations.ts` (`resolveEffectiveRole()`), `src/services/firestoreService.ts` (`ensureUserProfile()`), and `functions/src/index.ts` (`resolveVerifiedCaller()`) previously granted `super_admin` privileges based on email match **without checking `/users/{uid}.active == true`** when a profile document already existed. A deactivated bootstrap account (`active: false`) would silently bypass deactivation.
2. **Case-Sensitive Email & Hardcoded Station Mismatch in `firestore.rules`:**
   - `firestore.rules` compared `request.auth.token.email == 'kumar.selva.c@gmail.com'` case-sensitively (whereas frontend and Cloud Functions used `.toLowerCase()`).
   - `matchesStaffStation(sid)` hardcoded `isBootstrappedSuperAdmin() ? sid == 'station-main' : sid == staffStationId()`, which would fail if the Super Admin's `/users/{uid}` document carried another `stationId`.
   - Repeated expansion of `isBootstrappedSuperAdmin()` and `staffStationId()` caused `cashDenominations` `allow update` to hit Firestore's 1,000-expression evaluation cap during Emulator testing.
3. **Role-Scoped Query Mismatch & Ungated Staff Listener in Frontend:**
   - `fetchMasterData(stationId)` queried `baselineReferences` unconditionally for all roles even though `firestore.rules` and `ROLE_PERMISSION_MATRIX` restrict `baselineReferences` reads to `owner`, `admin`, and `super_admin` (`isOwnerOrAbove()`). This caused expected permission denials to appear as data retrieval failures for `supervisor_manager` and `shift_operator`.
   - `App.tsx` started `subscribeToStationStaff` before confirming an active `userProfile` and dropped listener errors; when `ensureUserProfile` rejected an unprovisioned or deactivated user, `App.tsx` previously fell back to a synthetic `active: true` profile.
4. **Cloud Functions Named Database Mismatch:**
   - `functions/src/index.ts` initialized `admin.firestore()` (default database) and `onDocumentWritten('users/{userId}')` without targeting the application's named database `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`.

---

## 2. Files Changed

| File | Summary of Changes |
| :--- | :--- |
| `/firestore.rules` | Replaced fragmented bootstrap/role helpers with single-pass `isBootstrapEmail()` (case-insensitive `.lower()` + `email_verified == true`), O(1) `effectiveRole()` (strictly enforces `userDoc().active == true` even for bootstrap email), unified `staffStationId()` + single-evaluation `matchesStaffStation(sid)` (honors `/users/{uid}.stationId`, defaults to `'station-main'` only when unprovisioned), and added `existing().active == true` to user self-update. Eliminated Firestore 1,000-expression limit warning on `cashDenominations`. |
| `/firebase-blueprint.json` | Synchronized schema and collection registry to all 33 collections and the 5-role RBAC enum (`shift_operator`, `supervisor_manager`, `owner`, `admin`, `super_admin`). |
| `/src/utils/calculations.ts` | Hardened `resolveEffectiveRole()` to check `profile && profile.active !== true` before granting bootstrap `super_admin`, and normalized email comparison with `.trim().toLowerCase()`. |
| `/src/services/firestoreService.ts` | Updated `ensureUserProfile()` to require `emailVerified`, reject `active !== true` with `AuthorizationError` for all accounts (including bootstrap), and reconcile active drifted bootstrap profiles (`role: 'super_admin'`, valid `stationId`). Updated `fetchMasterData(stationId, actorRole)` to query `baselineReferences` only when `hasPermission(actorRole, 'view.baselineReference')`, while keeping fail-visible error reporting for authorized roles. |
| `/src/App.tsx` | Passed resolved role to `fetchMasterData(sid, resolvedRole)`, gated `subscribeToStationStaff` on verified active `userProfile` with explicit error surfacing into `combinedFailedCollections`, and replaced synthetic fallback profile with a dedicated "Station Access Restricted" view (Retry / Sign Out) when `ensureUserProfile` denies access. |
| `/functions/src/index.ts` | Updated Firestore Admin initialization and `syncUserRoleClaims` trigger to target `FIRESTORE_DATABASE_ID` (`ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` by default). Enforced `active === true` for the bootstrap email in `resolveVerifiedCaller()` and synchronized bootstrap Super Admin custom claims in `syncUserRoleClaims`. |
| `/src/tests/firestoreRules.test.ts` | Added end-to-end Firebase Emulator test suite covering all 11 affected collections with actual Dashboard query shapes (`where('stationId', '==', sid)` + `orderBy(documentId())` + `limit(500)`, `staff` list, and `baselineReferences` `getDoc`) across all 6 actor groups, mixed-case email, custom `stationId`, bootstrap deactivation, and cross-station isolation. |
| `/src/tests/rbac.test.ts` | Added unit tests for `resolveEffectiveRole()` verifying active bootstrap, unprovisioned bootstrap, mixed-case email, deactivated bootstrap denial, unverified denial, and standard roles. |

---

## 3. Security Controls Preserved

- **No permissive wildcards:** Global `match /{document=**} { allow read, write: if false; }` remains intact.
- **Verified authentication mandatory:** Every collection requires `request.auth != null && request.auth.token.email_verified == true`.
- **Deactivation strictly enforced:** Setting `/users/{uid}.active = false` revokes read/write access across all operational and master collections—even for `kumar.selva.c@gmail.com`—across rules, frontend, and Cloud Functions.
- **Station isolation intact:** Every collection query and document access is bound to `matchesStaffStation(...)`; cross-station reads and writes are denied even for `super_admin` accounts from another station.
- **Financial & audit controls untouched:** Hard-locked retail shifts, immutable closed days, server-only `dailyClosings` `closed`/`verified`/`reopenApproved`, separation-of-duties approval checks, paise-exact cash denomination validation, tank capacity exception routing, UTR deduplication, and append-only audit logs remain enforced.
- **Fail-visible UI preserved:** Failed collection queries are never treated as empty data; permission errors continue to surface in the Dashboard incomplete-retrieval banner.

---

## 4. Test Results

### 4.1 Firestore Rules Static Security Lint (`npm run lint:rules`)
- **Command:** `eslint firestore.rules`
- **Result:** **PASSED** (0 errors, 0 warnings).

### 4.2 Real Firebase Emulator Suite (`src/tests/firestoreRules.test.ts`)
- **Command:** `firebase emulators:exec --only firestore --project fuelvision360-rules-test "npx tsx --test src/tests/firestoreRules.test.ts"`
- **Result:** **16 / 16 tests PASSED** (`fail: 0`, `ZERO_EXPRESSION_LIMIT_ERRORS`).

#### 11-Collection Access Matrix Verified in Firebase Emulator (Actual Dashboard Queries)

| Collection | Verified Super Admin (`kumar.selva.c@gmail.com` — provisioned, unprovisioned, mixed-case & `sa_uid`) | Admin | Owner | Supervisor / Manager | Shift Operator | Unauthorized (Unauth / Unverified / Unprovisioned / Deactivated Bootstrap) | Cross-Station (`station-other` ↔ `station-main`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `baselineReferences` (`getDoc`) | ALLOW | ALLOW | ALLOW | DENY | DENY | DENY | DENY |
| `staff` (`where+orderBy+limit` & simple list) | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `tanks` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `reportConfigurations` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `tankerReceipts` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `tankDips` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `stockAdjustments` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `creditLedger` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `lubricantTransactions` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `lubricant2TMeterReadings` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |
| `pettyCashMovements` | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW | DENY | DENY |

Additional Emulator assertions verified:
- Bootstrap Super Admin (`kumar.selva.c@gmail.com`) successfully provisions `/users/{uid}` with `role: 'super_admin'` and `active: true`.
- Bootstrap Super Admin assigned to a non-default `stationId` (`station-other`) reads `station-other` and is denied `station-main`.
- Deactivating bootstrap Super Admin (`active: false`) immediately denies all 11 collections and blocks profile self-update, while allowing self-read of `/users/{uid}` so the UI renders "Station Access Restricted".
- All 15 existing financial integrity, state machine, SoD, closed-day, tank capacity, credit ledger, audit anti-forgery, denomination math, lubricants toggle, and concurrent settlement tests passed.

### 4.3 Unit & RBAC Tests
- **Command:** `npx tsx --test src/tests/rbac.test.ts src/utils/calculations.test.ts src/tests/staff.test.ts src/tests/reports.test.ts src/tests/concurrency.test.ts`
- **Result:** **29 / 29 tests PASSED** (`fail: 0`).

### 4.4 Build Verification
- **Command:** `compile_applet` (Vite production build)
- **Result:** **SUCCEEDED**.

---

## 5. Deployment & Live Verification

- **Rules Deployment:** Deployed `firestore.rules` to project `master-woodland-ww2pc` / database `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` via AI Studio Firebase `DeployRules` RPC (`fax.DeployRules` succeeded).
- **Live Firestore Endpoint Verification:** Queried all 11 collections unauthenticated via Firestore REST API (`https://firestore.googleapis.com/v1/projects/master-woodland-ww2pc/databases/ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c/documents/{collection}?pageSize=1`) — **all 11 returned HTTP 403**, confirming default-deny / auth enforcement on the live named database.
- **Live Application Browser Verification:** Opened the running app (`http://localhost:3000`) in headless Chromium (`1440x900`) after restarting the dev server. Confirmed clean load with **0 console errors, 0 console warnings**, and verified live Firestore Listen channel requests targeting `projects/master-woodland-ww2pc/databases/ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` returning HTTP 200.

---

## 6. Remaining Limitations & Operator Follow-Up

1. **Interactive Google Sign-In Verification Required by Account Owner:** Because automated headless browser verification in this container does not hold Google OAuth credentials or session cookies for `kumar.selva.c@gmail.com`, authenticated live Dashboard refresh as `kumar.selva.c@gmail.com` could not be executed non-interactively here. **Action required:** Sign in as `kumar.selva.c@gmail.com` in your browser and click **Refresh** on the Dashboard to confirm all 11 collections load with zero permission errors against the newly deployed rules. Also verify in Firebase Console that `/users/{uid}` for `kumar.selva.c@gmail.com` has `active: true` (if it already exists).
2. **Cloud Functions & Composite Indexes Deployment:** The AI Studio `DeployRules` RPC deploys `firestore.rules` only. If Cloud Functions (`functions/src/index.ts`) or composite indexes (`firestore.indexes.json`) are deployed separately via Firebase CLI, deploy them against project `master-woodland-ww2pc` with `FIRESTORE_DATABASE_ID=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (note that `fetchAllStationDocs` safely falls back to single-field `where('stationId', '==', stationId)` queries if an `orderBy(__name__)` index is absent).
3. **Pre-Existing Unrelated Test Issues (Not Modified):** `src/tests/financial.test.ts` has a pre-existing failure when the external customer spreadsheet `17.12.2026.xlsx` is absent from the workspace root and pre-existing strict TypeScript fixture mismatches on lines 690–854 (outside the files changed for this fix).
