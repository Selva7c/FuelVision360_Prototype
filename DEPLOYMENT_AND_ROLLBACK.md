# FuelVision 360 — Deployment, Migration & Rollback Runbook

**Target Firebase Project:** `master-woodland-ww2pc`  
**Customer:** DURAI ENERGY FUELS  
**Critical Ordering Rule:** Deploy **Indexes → Cloud Functions → Firestore Security Rules → Frontend Bundle** in that exact order so fail-closed Cloud Function callables and composite indexes are live before clients invoke them.

---

## 1. Pre-Deployment Verification & Backup

1. **Verify clean repository build & tests locally:**
   ```bash
   npm ci
   npm --prefix functions ci
   npm run lint
   npm run lint:rules
   npm --prefix functions run build
   npm run test:unit
   npm run test:rules
   npm run build
   ```
2. **Export a point-in-time Firestore backup before deploying rules or migrating data:**
   ```bash
   gcloud firestore export gs://<BACKUP_BUCKET>/fuelvision360-pre-deploy-$(date +%Y%m%d-%H%M%S) \
     --project=master-woodland-ww2pc
   ```
3. **Confirm master data prerequisites in Firestore (non-destructive check):**
   - `stationConfig/{stationId}` contains `timeZone: "Asia/Kolkata"` and `allowFutureDates: false`.
   - Every active nozzle in `nozzles` has an explicit `tankId` pointing to its physical tank in `tanks` (required for Defect 7 multi-tank allocation).
   - Every active user has a corresponding `users/{uid}` document with `active: true`, valid `role`, and `stationId` (since Defect 3 blocks unrestricted client self-provisioning).

---

## 2. Step-by-Step Deployment Sequence

### Step 1 — Deploy Composite Indexes (25 Indexes)
```bash
firebase deploy --only firestore:indexes --project master-woodland-ww2pc
```
Wait in the Firebase Console (**Firestore → Indexes**) until all 25 composite indexes report **Enabled** (avoid running queries that depend on newly added composite indexes while status is `Building`).

### Step 2 — Deploy Trusted Cloud Functions (6 Callables)
```bash
npm --prefix functions run build
firebase deploy --only functions --project master-woodland-ww2pc
```
Verify all 6 functions are active in Firebase Console → Functions:
- `assignStaffUserRole`
- `updateStationModulesSuperAdminOnly`
- `transitionRetailShiftState`
- `settleDigitalCollectionUtr`
- `transitionDailyClosingState`
- `postCreditSettlement`

### Step 3 — Deploy Hardened Firestore Security Rules
```bash
npm run lint:rules
firebase deploy --only firestore:rules --project master-woodland-ww2pc
```

### Step 4 — Deploy Frontend Application Bundle
```bash
npm run build
# Deploy dist/ via your configured hosting pipeline (Firebase Hosting / AI Studio / CI)
```

---

## 3. Post-Deployment Smoke Checklist

1. **Auth & RBAC Check**: Sign in as Admin and confirm access to Report Configuration, System Error Log, Reference Data Loader, and Roles Matrix, while **H. Modules** remains hidden/blocked and `super_admin` promotion is blocked.
2. **Business-Date Protection Check**: Select yesterday's date in the header date picker; confirm the `Historical Read-Only` badge appears and ordinary writes are blocked by Firestore Rules unless reopened via `transitionDailyClosingState`.
3. **Retail & Tank Mapping Check**: Open Tank Stock & Dip and confirm no `Ambiguous tank-to-nozzle mapping` alert appears for configured tanks.
4. **Daily Closing Check**: Submit → Close → Verify a test day and confirm `dailyClosings/{stationId}_{date}` records `computedByServer: true` and `sourceRecordDigest`.
5. **Reports Completeness Check**: Open Reports & Audit, verify no red `INCOMPLETE AUDIT DATASET` banner appears, and confirm Lubricants report changes totals when switching date ranges.

---

## 4. Rollback Procedure

If an unexpected regression is detected after deployment:

1. **Rollback Frontend**: Re-deploy the previous known-good release tag / commit (`git checkout <previous-sha> && npm run build`).
2. **Rollback Firestore Security Rules**:
   - In Firebase Console → Firestore → Rules → **Version History**, select the immediately preceding ruleset and click **Restore**, OR deploy the prior commit's `firestore.rules`:
     ```bash
     git checkout <previous-sha> -- firestore.rules
     firebase deploy --only firestore:rules --project master-woodland-ww2pc
     ```
3. **Rollback Cloud Functions**:
   ```bash
   git checkout <previous-sha> -- functions/
   npm --prefix functions run build
   firebase deploy --only functions --project master-woodland-ww2pc
   ```
4. **Data Preservation Guarantee**: Never delete operational collections or `auditLogs`/`baselineReferences` during rollback. Composite indexes in `firestore.indexes.json` are backward-compatible and do not need to be deleted during rollback. If data corruption occurred from an external script, restore only the affected collection(s) from the Step 1 `gcloud firestore export` snapshot.
