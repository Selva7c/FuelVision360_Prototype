# FuelVision 360 — Production Deployment & Rollback Guide

**Firebase Project:** `master-woodland-ww2pc`  
**Named Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
**Bootstrap Super Admin:** `kumar.selva.c@gmail.com`  
**CI Workflow:** `/.github/workflows/ci.yml`

---

## 1. Pre-Deployment Checklist (Mandatory Gate)

Do **not** deploy to production until every item below is green:

1. **Billing & APIs**: Confirm Firebase project `master-woodland-ww2pc` is on the **Blaze (pay-as-you-go)** plan (required for Cloud Functions v2 and Eventarc Firestore triggers) and Cloud Functions, Cloud Build, Eventarc, and Firestore APIs are enabled.
2. **Git & Lockfile Hygiene**: Commit all validated code changes and generate/commit root `package-lock.json` (`npm i --package-lock-only`) so GitHub Actions `npm ci` and `npm audit` run deterministically.
3. **CI Pipeline Green**: Verify `.github/workflows/ci.yml` passes:
   - `npm run lint` (`tsc --noEmit`: 0 errors)
   - `npm run lint:rules` (`eslint firestore.rules`: 0 errors)
   - `npm run build` & `npm run build:functions` (0 errors)
   - `npm run test:unit` (all tests pass, including authentic `17.12.2026.xlsx` once supplied)
   - `npm run test:rules` (16/16 pass)
   - `npm run test:functions` (6/6 suites / 25/25 scenarios pass)
4. **Pre-Release Snapshot**: Run a manual named-database export before touching live rules/functions:
   ```bash
   gcloud firestore export gs://master-woodland-ww2pc-fv360-backups/pre-release-$(date +%Y%m%d-%H%M%S) \
     --project=master-woodland-ww2pc \
     --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c
   ```
5. **Firebase Auth Authorized Domains**: Confirm the exact production frontend domain is listed under *Firebase Console → Authentication → Settings → Authorized domains* and Google + Email/Password sign-in providers are enabled.

---

## 2. Ordered Production Deployment Sequence

Execute strictly in this order from an authenticated release workstation (`firebase login`):

### Step 1 — Select Exact Project
```bash
firebase use master-woodland-ww2pc
```

### Step 2 — Deploy Firestore Rules & Composite Indexes to Named Database
`firebase.json` explicitly targets `"database": "ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c"`.
```bash
firebase deploy --only firestore:rules,firestore:indexes --project master-woodland-ww2pc
```
Wait until all 12 composite indexes report `READY` in Firebase Console → Firestore (`ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`) → Indexes before deploying callables.

### Step 3 — Build & Deploy All 7 Cloud Functions
```bash
npm --prefix functions ci
npm run build:functions
firebase deploy --only functions --project master-woodland-ww2pc
```
Verify all 7 functions are `ACTIVE` in `us-central1`:
- `syncUserRoleClaims` (Firestore trigger bound to `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`)
- `assignStaffUserRole`
- `transitionRetailShiftState`
- `settleDigitalCollectionUtr`
- `updateStationModulesSuperAdminOnly`
- `transitionDailyClosingState`
- `postCreditSettlement`

### Step 4 — Build & Release Frontend
Confirm `.env` / build environment does **not** set `VITE_USE_FIREBASE_EMULATORS=true` (and note `src/firebase.ts` strictly blocks emulator attachment on all non-localhost hosts).
```bash
npm run build
```
Publish the compiled `dist/` bundle to the target production hosting/Cloud Run service.

---

## 3. Post-Deployment Live Smoke Verification

1. **Unauthenticated Security Check**: Confirm live Firestore REST API returns `403 PERMISSION_DENIED` on `stations`, `tanks`, `creditLedger`, and `dailyClosings`.
2. **Bootstrap Super Admin Login**: Sign in via Google OAuth as `kumar.selva.c@gmail.com` on the live production URL; verify Dashboard loads with **0 failed collections**, `Super Admin` badge appears, and `H. Modules` toggle works via `updateStationModulesSuperAdminOnly` (confirming `auditLogs` entry with `auditSource: 'server_function'`).
3. **Role Spot Check**: Verify Shift Operator cannot see Admin panel or `baselineReferences`, and Admin cannot see `H. Modules`.
4. **Backup & PITR Check**: Confirm PITR and daily backup schedule show `ENABLED` on named database `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`.

---

## 4. Rollback Procedures

### 4.1 Immediate Security Rules Rollback (≤ 2 minutes)
1. Open Firebase Console → Firestore Database (`ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`) → Rules → Release History.
2. Select the last known-good rules release and click **Restore** (or check out the previous git tag and run `firebase deploy --only firestore:rules --project master-woodland-ww2pc`).

### 4.2 Cloud Functions Rollback (≤ 5 minutes)
1. Check out the previous release git tag (`git checkout <prev-tag>`).
2. Run `npm --prefix functions ci && npm run build:functions && firebase deploy --only functions --project master-woodland-ww2pc`.
3. Never delete `auditLogs` or `utrRegistry` records during rollback.

### 4.3 Frontend Rollback (≤ 2 minutes)
Revert to the prior Firebase Hosting channel/release or Cloud Run revision (`gcloud run services update-traffic ... --to-revisions=<prev-rev>=100`).

### 4.4 Data Corruption Recovery
If bad financial writes occur during a faulty release, **halt station writes**, restore the pre-release GCS export or PITR timestamp into a recovery database, reconcile `dailyClosings` and `creditLedger` totals, and apply only audited corrective entries.
