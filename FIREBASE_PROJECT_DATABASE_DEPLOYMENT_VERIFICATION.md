# FuelVision 360 — Firebase Project, Named Database & Deployment Verification

**Verification Date:** 2026-12-23 (UTC)  
**Target Firebase Project ID:** `master-woodland-ww2pc`  
**Target Named Firestore Database ID:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
**Target Cloud Functions Region:** `us-central1`  
**Development App URL:** `https://ais-dev-6cqfay7fm4yafjzq6kfnea-1040618799900.asia-southeast1.run.app`  
**Shared App URL:** `https://ais-pre-6cqfay7fm4yafjzq6kfnea-1040618799900.asia-southeast1.run.app`

---

## 1. Exact Configuration Alignment Across Repository (Zero `(default)` Fallback)

Every configuration source in the repository was audited and hardened to bind **exclusively** to `master-woodland-ww2pc`, named Firestore database `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`, and Functions region `us-central1`:

| Configuration Artifact | Configured Project ID | Configured Firestore Database ID | Functions Region | Status |
|---|---|---|---|---|
| `/firebase-applet-config.json` | `master-woodland-ww2pc` | `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` | N/A | **Verified aligned** |
| `/.firebaserc` | `master-woodland-ww2pc` (default alias) | N/A | N/A | **Implemented** |
| `/firebase.json` | Uses `.firebaserc` (`master-woodland-ww2pc`) | `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (`firestore.database`) | `us-central1` (emulator `5001`) | **Implemented & Emulator verified** |
| `/src/firebase.ts` | Reads `firebase-applet-config.json` / `VITE_FIREBASE_*` | **Strict guard**: `isFirebaseConfigured` requires non-empty `firestoreDatabaseId !== '(default)'`; `getFirestore(app, configuredDatabaseId)` has **zero silent fallback to `(default)`** | Explicit `getFunctions(app, firebaseFunctionsRegion)` defaulting to `'us-central1'` (`VITE_FIREBASE_FUNCTIONS_REGION`) | **Implemented & Browser E2E verified** |
| `/functions/src/index.ts` | Admin SDK initialized via runtime project | `FIRESTORE_DATABASE_ID = process.env.FIRESTORE_DATABASE_ID \|\| 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c'` passed to `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` AND `onDocumentWritten({ document: 'users/{userId}', database: FIRESTORE_DATABASE_ID })` | `us-central1` (Firebase Functions v2 default) | **Implemented & Cloud Functions Emulator verified** |
| `/package.json` (`test:rules`, `test:functions`, `test:e2e`) | `--project master-woodland-ww2pc` | Named DB verified in `functionsEmulator.test.ts`, `scripts/e2e-browser.sh`, and `firebase.json` | `us-central1` | **Firestore, Cloud Functions & Browser E2E verified** |

---

## 2. Live Firebase vs. Local Emulator Verification Status

Per Requirement 9 (**"Do NOT deploy to live production without explicit authorization"**), NO live production deployment was executed during this validation pass. The exact live vs. local state is recorded honestly below:

| Component | Repository State | Live `master-woodland-ww2pc` State | Evidence / Status |
|---|---|---|---|
| **Firestore Security Rules (`firestore.rules`)** | Updated with Turn 1 Super Admin/RBAC fixes AND Turn 2 hardening (`tankerReceipts` same-station tank, `collections` atomic `utrRegistry` settlement, `creditLedger` active same-station customer). Passes `eslint firestore.rules` (0 errors, 0 warnings). | **Turn 1 rules** were previously deployed via `fax.DeployRules` to `master-woodland-ww2pc` / `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (verified live REST HTTP 403 for unauthenticated requests on all 11 collections). **Turn 2 rules hardening is NOT YET deployed to live.** | **Firestore Emulator tested** (16/16 PASS); Turn 2 live deploy **Blocked (requires explicit release authorization)** |
| **Firestore Composite Indexes (`firestore.indexes.json`)** | **25 composite indexes** defined (`stationId` + `businessDate` / `effectiveDate` / `createdAt` / `customerId` / `paymentChannel` / `status` / `settlementStatus` / `nozzleId` / `tankId` / `productId`). | **Not verified / not deployed** from this container (no live Firebase CLI credentials / authorization). | **Implemented**; live index deployment **Blocked** |
| **Cloud Functions (`functions/src/index.ts` -> `functions/lib/index.js`)** | All 7 functions compile cleanly (`npm run build:functions`, 0 errors) and pass all 25 scenarios in the real Auth + Named Firestore DB + Functions Emulator suite. | **NOT deployed to live `master-woodland-ww2pc`** (requires Firebase Blaze plan + authorized `firebase deploy --only functions`). | **Cloud Functions Emulator tested** (6/6 suites, 25/25 scenarios PASS); live deploy **Blocked** |
| **Auth Authorized Domains & Sign-In Providers** | Frontend supports Google Sign-In (`signInWithPopup`) + Email/Password Sign-In. | Live Firebase Auth Console authorized domains (`ais-dev-...run.app`, `ais-pre-...run.app`, and future custom domain) and Blaze billing status **cannot be queried from container**. | **Manual Console verification required before go-live** |
| **Frontend Web App (`dist/`)** | Compiles cleanly via `npm run build` (`vite build`) and `tsc --noEmit` (0 errors). Localhost emulator mode (`?emulators=1`) strictly restricted to `localhost`/`127.0.0.1` and never activates on production domains. | Dev preview serves latest build; production Cloud Run / Hosting rollout requires release authorization. | **Browser end-to-end tested** (Emulator-backed across all 5 roles + deactivated); live Google OAuth sign-in **Not tested in container** |

---

## 3. Emulator Verification Proof on Exact Named Database

1. **Firestore Rules Unit Suite (`npm run test:rules`)**:
   - Executed against `master-woodland-ww2pc` on conflict-free port `127.0.0.1:8085` (moved off `8080` to avoid AI Studio container `nginx` proxy collision).
   - Result: **16/16 PASS, 0 FAIL, 0 SKIPPED**.
2. **Auth + Named Firestore DB + Cloud Functions Suite (`npm run test:functions`)**:
   - Executed against `master-woodland-ww2pc` with Firebase Client SDK explicitly opening `getFirestore(app, 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c')`, `getFunctions(app, 'us-central1')`, and Cloud Functions Admin SDK opening `getFirestore(admin.app(), 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c')`.
   - Verified all 11 previously failing collections are readable by authenticated verified `kumar.selva.c@gmail.com` directly on the named database, while unauthenticated requests fail with `PERMISSION_DENIED`.
   - Verified `syncUserRoleClaims` Firestore trigger fires specifically on `users/{userId}` writes inside `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`.
   - Result: **6/6 test suites (25/25 scenarios) PASS, 0 FAIL, 0 SKIPPED**.
3. **Automated Browser E2E Suite (`npm run test:e2e`)**:
   - Executed `scripts/e2e-browser.sh` in headless Chromium against `http://localhost:3000/?emulators=1` connected to Auth (`9099`), Named Firestore DB (`8085`), and Functions (`5001`).
   - Verified `syncUserRoleClaims` fired 6 times on named DB user creation, all 5 roles + deactivated user behaved as specified, **0 failed collections**, and **0 browser console errors**.

---

## 4. Exact Production Deployment Commands (For Authorized Release Manager)

Execute only after explicit go-live authorization and confirming Blaze billing is active on `master-woodland-ww2pc`:

```bash
firebase use master-woodland-ww2pc
firebase deploy --only firestore:rules,firestore:indexes --project master-woodland-ww2pc
firebase deploy --only functions --project master-woodland-ww2pc
```

Note: Because `firebase.json` declares `"firestore": { "database": "ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c", "rules": "firestore.rules", "indexes": "firestore.indexes.json" }`, deploying `firestore:rules,firestore:indexes` targets the exact named database and all **25 composite indexes** automatically.
