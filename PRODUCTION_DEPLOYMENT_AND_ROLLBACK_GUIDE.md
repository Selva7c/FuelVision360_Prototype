# FuelVision 360 — Production Deployment, Rollback & Customer Acceptance Guide

**Station:** DURAI ENERGY FUELS  
**Firebase Project:** `master-woodland-ww2pc`  
**Named Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
**Functions Region:** `us-central1`  
**Bootstrap Super Admin:** `kumar.selva.c@gmail.com`  
**12-Gate CI Workflow:** `/.github/workflows/ci.yml`

---

## 1. Pre-Deployment Checklist (Mandatory 12-Gate Release Bar)

Do **not** deploy to production until every item below is green:

1. **Billing & APIs**: Confirm Firebase project `master-woodland-ww2pc` is on the **Blaze (pay-as-you-go)** plan (required for Cloud Functions v2 and Eventarc Firestore triggers) and Cloud Functions, Cloud Build, Eventarc, Cloud Monitoring, and Firestore APIs are enabled.
2. **Git & Deterministic Lockfiles**: Push committed changes including BOTH `/package-lock.json` and `/functions/package-lock.json` to `Selva7c/FuelVision360_Prototype`, and verify **all 12 gates** of `/.github/workflows/ci.yml` (configured with **Node 22**, **Temurin Java 25**, pinned **`firebase-tools@16.0.1`**, and pinned **`@playwright/cli@0.1.22`**) pass remotely on GitHub Actions:
   - Gate 1: `npm ci` (root deterministic install — 426 packages)
   - Gate 2: `npm --prefix functions ci` (functions deterministic install — 255 packages)
   - Gate 3: `npm run lint` (`tsc --noEmit`: 0 errors)
   - Gate 4: `npm run lint:rules` (`eslint firestore.rules`: 0 errors)
   - Gate 5: `npm run build` (`vite build`: clean)
   - Gate 6: `npm run build:functions` (`tsc`: 0 errors)
   - Gate 7: `npm run test:unit` (including OOXML `.xlsx` suite + authentic `17.12.2026.xlsx` once supplied) + `npm run test:load` (365-day scale test)
   - Gate 8: `npm run test:rules` (16/16 pass on `master-woodland-ww2pc`, port `8085`, Java 25 + `firebase-tools@16.0.1`)
   - Gate 9: `npm run test:functions` (6/6 suites / 25/25 scenarios pass on exact named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`)
   - Gate 10: `npm run test:e2e` (fail-closed emulator-only Chromium E2E across all 5 roles + deactivated user + foreign-station canary + all 10 screens, 0 console errors)
   - Gate 11: `npm audit --omit=dev --audit-level=high` (root: **0 vulnerabilities across all severities** after removing `xlsx@0.18.5`; functions: 0 critical/high)
   - Gate 12: `npm run security:scan` (0 secret leaks)
3. **Pre-Release Snapshot**: Run a manual named-database export before touching live rules/functions:
   ```bash
   gcloud firestore export gs://master-woodland-ww2pc-fv360-backups/pre-release-$(date +%Y%m%d-%H%M%S) \
     --project=master-woodland-ww2pc \
     --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c
   ```
4. **Firebase Auth Authorized Domains**: Confirm exact dev, shared, and production frontend domains (`ais-dev-6cqfay7fm4yafjzq6kfnea-1040618799900.asia-southeast1.run.app`, `ais-pre-6cqfay7fm4yafjzq6kfnea-1040618799900.asia-southeast1.run.app`, plus any custom domain) are listed under *Firebase Console → Authentication → Settings → Authorized domains* and Google + Email/Password providers are enabled.

---

## 2. Ordered Production Deployment Sequence

Execute strictly in this order from an authenticated release workstation (`firebase login`):

### Step 1 — Select Exact Project
```bash
firebase use master-woodland-ww2pc
```

### Step 2 — Deploy Firestore Rules & All 25 Composite Indexes to Named Database
`firebase.json` explicitly targets `"database": "ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c"`.
```bash
firebase deploy --only firestore:rules,firestore:indexes --project master-woodland-ww2pc
```
Wait until all **25 composite indexes** report `READY` in Firebase Console → Firestore (`ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`) → Indexes before deploying callables.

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

### Step 4 — Enable Monitoring, Alerting, Quota Caps & App Check
1. Enable Cloud Monitoring alerts for Cloud Functions 5xx/error spikes, Firestore `PERMISSION_DENIED` spikes, and GCP Billing Budget thresholds (50%, 80%, 100%).
2. Enable Firestore PITR + daily 14-week backups on `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (see `/BACKUP_AND_DISASTER_RECOVERY_REPORT.md`).
3. Configure Firebase App Check (reCAPTCHA Enterprise) in monitor mode first, then enforce after live smoke verification.

### Step 5 — Build & Release Frontend
Confirm build environment does **not** set `VITE_USE_FIREBASE_EMULATORS=true` (and note `src/firebase.ts` strictly blocks emulator attachment on all non-localhost hosts and refuses silent fallback to `(default)`).
```bash
npm ci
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
Open Firebase Console → Firestore Database (`ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`) → Rules → Release History → **Restore** previous known-good release (or `git checkout <prev-tag> && firebase deploy --only firestore:rules --project master-woodland-ww2pc`).

### 4.2 Cloud Functions Rollback (≤ 5 minutes)
Check out previous release tag (`git checkout <prev-tag>`) and run `npm --prefix functions ci && npm run build:functions && firebase deploy --only functions --project master-woodland-ww2pc`. Never delete `auditLogs` or `utrRegistry` records.

### 4.3 Frontend Rollback (≤ 2 minutes)
Revert to prior Firebase Hosting release or Cloud Run revision (`gcloud run services update-traffic ... --to-revisions=<prev-rev>=100`).

### 4.4 Data Corruption Recovery
Halt station writes, restore the pre-release GCS export or PITR timestamp into a recovery database, reconcile `dailyClosings` and `creditLedger` totals, and apply only audited corrective entries.

---

## 5. DURAI ENERGY FUELS — Customer Acceptance & Parallel-Run Sign-Off Checklist (Requirement 14)

Before retiring existing station Excel registers, **DURAI ENERGY FUELS** stakeholders must complete a minimum **7-day parallel run** and sign off every item below:

| # | Acceptance Criterion | Responsible Stakeholder | Evidence Required | Status |
|---|---|---|---|---|
| 1 | **Master Data Accuracy**: All MS & HSD pumps, dispensers, nozzles, underground tanks (capacities + opening stock), shifts, payment modes, expense categories, staff roster, and active credit customers match station records 100%. | Station Admin / Owner | Station Config export signed off | `PENDING LIVE SIGN-OFF` |
| 2 | **Historical Reference Validation (`17.12.2026.xlsx`)**: Authentic customer workbook imported and SHA-256 + Expected Cash (`₹65,393.55`), Physical Cash (`₹65,253.12`), and Cash Diff (`-₹140.43`) verified with `0.00` discrepancy. | Owner / Accountant | Test 13 PASS + Baseline Ref record | `BLOCKED (FILE ABSENT)` |
| 3 | **Shift Entry & Meter Rollover Usability**: Shift Operators record morning/night nozzle readings, testing litres, digital UPI/Card collections, and cash denominations on desktop & mobile without friction. | Shift Operators | 7 consecutive shift submissions | `PENDING LIVE SIGN-OFF` |
| 4 | **Supervisor Approval & UTR Settlement**: Supervisors approve shifts (non-self), verify tank dips & tanker receipts, and settle UPI/Card batches with duplicate UTR protection active. | Supervisor / Manager | 7 consecutive days closed (`CLOSED`) | `PENDING LIVE SIGN-OFF` |
| 5 | **Credit Customer Ledger Parity**: Every fleet/credit customer's sales, cash/bank recoveries, and closing outstanding balance reconcile to exact paise against manual ledger for 7 days. | Accountant / Owner | Credit Ledger export signed off | `PENDING LIVE SIGN-OFF` |
| 6 | **Daily Closing & Audit Lock**: Owner verifies daily closing (`VERIFIED`), confirms past dates lock automatically, and verifies audited historical reopen captures mandatory reason & audit trail. | Owner | 7 consecutive `VERIFIED` days | `PENDING LIVE SIGN-OFF` |
| 7 | **16-Report Export Sign-Off**: All 16 statutory/management reports (Excel, PDF, CSV, Print) match parallel Excel sheets to ₹0.00 variance and contain audit headers/watermarks. | Accountant / Owner | Signed report pack | `PENDING LIVE SIGN-OFF` |
| 8 | **RBAC & Offboarding Drill**: Live Admin confirms `H. Modules` is hidden; live deactivated staff member is immediately blocked (`Station Access Restricted`) and cannot invoke any backend action. | Super Admin (`kumar.selva.c@gmail.com`) | Audit log screenshot | `PENDING LIVE SIGN-OFF` |

**Formal Go-Live Authorization Sign-Off (Complete Prior to Cutover):**
- Station Owner (DURAI ENERGY FUELS): ______________________ Date: __________
- Station Accountant: ______________________ Date: __________
- Super Admin / Release Manager (`kumar.selva.c@gmail.com`): ______________________ Date: __________
