# FuelVision 360 — Firebase Project, Named Database & Deployment Verification

**Verification Date:** 2026-12-23 (UTC)  
**Target Firebase Project ID:** `master-woodland-ww2pc`  
**Target Named Firestore Database ID:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`

---

## 1. Exact Configuration Alignment Across Repository

Every configuration source in the repository was audited to confirm single-source alignment to the exact project and named Firestore database:

| Configuration Artifact | Configured Project ID | Configured Firestore Database ID | Status |
|---|---|---|---|
| `/firebase-applet-config.json` | `master-woodland-ww2pc` | `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` | **Verified aligned** |
| `/.firebaserc` | `master-woodland-ww2pc` (default alias) | N/A | **Implemented** |
| `/firebase.json` | Uses `.firebaserc` (`master-woodland-ww2pc`) | `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (`firestore.database`) | **Implemented & Emulator verified** |
| `/src/firebase.ts` | Reads `firebase-applet-config.json` / `VITE_FIREBASE_*` | `getFirestore(app, resolvedConfig.firestoreDatabaseId)` (`ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`) | **Implemented & Browser E2E verified** |
| `/functions/src/index.ts` | Admin SDK initialized via runtime project | `FIRESTORE_DATABASE_ID = process.env.FIRESTORE_DATABASE_ID \|\| 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c'` passed to `getFirestore(admin.app(), FIRESTORE_DATABASE_ID)` AND `onDocumentWritten({ document: 'users/{userId}', database: FIRESTORE_DATABASE_ID })` | **Implemented & Cloud Functions Emulator verified** |
| `/package.json` (`test:rules`, `test:functions`) | `--project master-woodland-ww2pc` | Named DB verified in `functionsEmulator.test.ts` + `firebase.json` | **Firestore & Cloud Functions Emulator tested** |

---

## 2. Live Firebase vs. Local Emulator Verification Status

Per Rule 11 (**"Do not deploy changes to a live production environment without explicit authorization"**), NO live production deployment was executed during this final validation pass. The exact live vs. local state is recorded honestly below:

| Component | Repository State | Live `master-woodland-ww2pc` State | Evidence / Status |
|---|---|---|---|
| **Firestore Security Rules (`firestore.rules`)** | Updated with Turn 1 Super Admin/RBAC fixes AND Turn 2 hardening (`tankerReceipts` same-station tank, `collections` atomic `utrRegistry` settlement, `creditLedger` active same-station customer). Passes `eslint firestore.rules` (0 errors, 0 warnings). | **Turn 1 rules** were previously deployed via `fax.DeployRules` to `master-woodland-ww2pc` / `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (verified live REST HTTP 403 for unauthenticated requests on all 11 collections). **Turn 2 rules hardening is NOT YET deployed to live.** | **Firestore Emulator tested** (16/16 PASS); Turn 2 live deploy **Blocked (requires explicit release authorization)** |
| **Firestore Composite Indexes (`firestore.indexes.json`)** | 12 composite indexes defined (`stationId` + `businessDate` / `effectiveDate` / `createdAt` / `customerId`). | **Not verified / not deployed** from this container (no live Firebase CLI credentials). | **Implemented**; live index deployment **Blocked** |
| **Cloud Functions (`functions/src/index.ts` -> `functions/lib/index.js`)** | All 7 functions compile cleanly (`npm run build:functions`, 0 errors) and pass all 25 scenarios in the real Auth + Named Firestore DB + Functions Emulator suite. | **NOT deployed to live `master-woodland-ww2pc`** (requires Firebase Blaze plan + authorized `firebase deploy --only functions`). | **Cloud Functions Emulator tested** (6/6 suites, 25/25 scenarios PASS); live deploy **Blocked** |
| **Frontend Web App (`dist/`)** | Compiles cleanly via `npm run build` (`vite build`) and `tsc --noEmit` (0 errors). Localhost emulator mode (`?emulators=1`) strictly restricted to `localhost`/`127.0.0.1` and never activates on production domains. | Dev preview serves latest build; production Firebase Hosting / Cloud Run rollout requires release authorization. | **Browser end-to-end tested** (Emulator-backed); live Google OAuth sign-in **Not tested in container** |

---

## 3. Emulator Verification Proof on Exact Named Database

1. **Firestore Rules Unit Suite (`npm run test:rules`)**:
   - Executed against `master-woodland-ww2pc` on conflict-free port `127.0.0.1:8085` (moved off `8080` to avoid AI Studio container `nginx` proxy collision).
   - Result: **16/16 PASS, 0 FAIL, 0 SKIPPED**.
2. **Auth + Named Firestore DB + Cloud Functions Suite (`npm run test:functions`)**:
   - Executed against `master-woodland-ww2pc` with Firebase Client SDK explicitly opening `getFirestore(app, 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c')` and Cloud Functions Admin SDK opening `getFirestore(admin.app(), 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c')`.
   - Verified all 11 previously failing collections are readable by authenticated verified `kumar.selva.c@gmail.com` directly on the named database, while unauthenticated requests fail with `PERMISSION_DENIED`.
   - Verified `syncUserRoleClaims` Firestore trigger fires specifically on `users/{userId}` writes inside `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`.
   - Result: **6/6 test suites (25/25 scenarios) PASS, 0 FAIL, 0 SKIPPED**.

---

## 4. Exact Production Deployment Commands (For Authorized Release Manager)

Execute only after explicit go-live authorization and confirming Blaze billing is active on `master-woodland-ww2pc`:

```bash
firebase use master-woodland-ww2pc
firebase deploy --only firestore:rules,firestore:indexes --project master-woodland-ww2pc
firebase deploy --only functions --project master-woodland-ww2pc
```

Note: Because `firebase.json` declares `"firestore": { "database": "ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c", "rules": "firestore.rules", "indexes": "firestore.indexes.json" }`, deploying `firestore:rules,firestore:indexes` targets the exact named database automatically.
