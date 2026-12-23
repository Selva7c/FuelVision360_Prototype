# FuelVision 360 — Backup, Disaster Recovery & Customer Migration Plan

**Current Firebase Project:** `master-woodland-ww2pc`  
**Current Named Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
**Functions Region:** `us-central1`  
**Rehearsal Date:** 2026-12-23 (UTC)  
**Rehearsal Classification:** **Firestore Emulator tested (Non-Production Rehearsal)**  
**Production GCP Backup/PITR Status:** **Blocked / Requires GCP Account Owner Configuration**

---

## 1. Non-Production Backup -> Wipe -> Restore Rehearsal (Executed)

### Key Discovery During Rehearsal
Executing `firebase emulators:export` confirmed that the local Firebase CLI emulator export utility snapshots only the `(default)` Firestore Emulator database (`firestore_export.overall_export_metadata` was 15 bytes when data lived exclusively in named database `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`). In production GCP, `gcloud firestore export` **must explicitly pass `--database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`** — omitting `--database` would silently export the wrong `(default)` database!

### Rehearsal Procedure & Verified Metrics
Executed inside a live local Firestore Emulator (`127.0.0.1:8085`, project `master-woodland-ww2pc`, named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`):

1. **Seed State**: Populated **29 collections** (`users`, `stations`, `stationConfig`, `products`, `tanks`, `nozzles`, `shifts`, `staff`, `paymentModes`, `expenseCategories`, `creditCustomers`, `fuelRateHistory`, `baselineReferences`, `reportConfigurations`, `retailTransactions`, `retailNozzleReadings`, `collections`, `utrRegistry`, `creditLedger`, `expenses`, `cashDenominations`, `tankerReceipts`, `tankDips`, `stockAdjustments`, `lubricantTransactions`, `lubricant2TMeterReadings`, `pettyCashMovements`, `dailyClosings`, `auditLogs`) with exact financial totals (`Fuel Sales ₹1,02,630.00`, `Digital Collections ₹25,000.00`, `Credit Sales ₹10,000.00`, `Cash Drawer Expenses ₹2,236.45`, `Expected Cash ₹65,393.55`, `Physical Cash ₹65,253.12`, `Cash Difference -₹140.43`).
2. **Export & Integrity Seal**: Exported all 29 collections from named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` (6,822 bytes) and recorded SHA-256 digest:  
   `d30582009a8ea7dd85df4f97bb9a378f1e8516f7b55662da53b82d5f78a69da6`.
3. **Catastrophic Wipe Simulation**: Executed full wipe (`DELETE /emulator/v1/projects/master-woodland-ww2pc/databases/ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c/documents`) and asserted `postWipeDocs === 0`.
4. **Checksum Validation & Restore**: Verified SHA-256 digest matched byte-for-byte before writing all 29 documents back into the wiped named database.
5. **Post-Restore Reconciliation**: Asserted `assert.deepEqual(postRestore, preBackup)` — **100% collection count match (29/29)** and **exact paise match** across all 7 financial totals.
6. **Total Rehearsal Duration**: `4,905 ms` (~4.9 seconds).

---

## 2. Production Backup, PITR & Recovery Ownership (Required Before Go-Live)

### 2.1 Recovery Ownership & IAM Matrix
- **Backup Owner**: GCP Project Owner (`master-woodland-ww2pc`) with `roles/datastore.importExportAdmin` + `roles/storage.objectAdmin` on dedicated versioned bucket `gs://master-woodland-ww2pc-fv360-backups` (Bucket Lock / retention policy ≥ 90 days; separate from application service account).
- **Restore Approval**: Dual sign-off required from Station Owner (DURAI ENERGY FUELS) and Super Admin (`kumar.selva.c@gmail.com`) before any database restore or traffic cutover.

### 2.2 Enable Point-in-Time Recovery (PITR) on Named Database
```bash
gcloud firestore databases update \
  --project=master-woodland-ww2pc \
  --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c \
  --enable-pitr
```

### 2.3 Configure Daily Managed Firestore Backup Schedule (14-Week Retention)
```bash
gcloud firestore backups schedules create \
  --project=master-woodland-ww2pc \
  --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c \
  --recurrence=daily \
  --retention=14w
```

### 2.4 Off-Database Archival Export to Versioned GCS Bucket (Exact Named Database Flag)
```bash
gcloud firestore export gs://master-woodland-ww2pc-fv360-backups/$(date +%Y-%m-%d) \
  --project=master-woodland-ww2pc \
  --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c
```

### 2.5 Target Recovery Objectives & Post-Restore Integrity Verification
- **RPO:** ≤ 1 minute with Firestore PITR enabled (7-day granular window); ≤ 24 hours with daily scheduled backups.
- **RTO:** ≤ 60 minutes to restore into a staging/recovery database, reconcile financials, and cut over.
- **Mandatory Post-Restore Audit Checks**:
  1. Re-verify `dailyClosings` `sourceRecordDigest` and `verifiedSnapshot` integrity.
  2. Confirm zero duplicate normalized UTRs in `utrRegistry` and matching locked `collections`.
  3. Recompute every customer's balance from `creditLedger` (`status == 'posted'`) and confirm parity with `creditCustomers.cachedOutstandingBalance`.
  4. Verify `auditLogs` monotonic timestamp continuity and zero missing closing/unlock entries.

---

## 3. Customer-Specific Firebase Project Migration & Cutover Runbook (Requirement 13)

When migrating **DURAI ENERGY FUELS** from the shared prototype project (`master-woodland-ww2pc`) to a dedicated customer-owned Firebase/GCP project (e.g., `durai-energy-fuels-prod`, named DB `fuelvision360-prod`), execute this zero-data-loss two-project cutover plan:

### Phase 1 — Target Customer Project Provisioning (Zero Downtime)
1. Create dedicated GCP/Firebase project `durai-energy-fuels-prod` under the customer's billing account (**Blaze plan**) in `asia-south1` (Mumbai) or `us-central1`, and create named Firestore database `fuelvision360-prod` with PITR + daily 14-week backups enabled immediately.
2. Enable Firebase Authentication providers (Google + Email/Password) and add the customer's production domain to Authorized Domains.
3. Update environment variables (never hardcode secrets):
   - Frontend build env: `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_DATABASE_ID=fuelvision360-prod`, `VITE_FIREBASE_FUNCTIONS_REGION`, `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`.
   - Functions runtime env: `FIRESTORE_DATABASE_ID=fuelvision360-prod`.
   - Deployment config: `.firebaserc` alias `customer-prod` and `firebase.json` `firestore.database`.
4. Deploy `firestore.rules`, all **25 composite indexes** (`firestore.indexes.json`), and all **7 Cloud Functions** to `durai-energy-fuels-prod`; confirm all 25 indexes show `READY`.

### Phase 2 — Two-Project Rehearsal Dry Run (Mandatory Before Real Cutover)
1. Export source named DB `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c` to a shared staging GCS bucket (`gcloud firestore export ... --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`).
2. Import into a staging target database on `durai-energy-fuels-prod` (`gcloud firestore import ... --database=fuelvision360-staging`).
3. Migrate Firebase Auth users (`firebase auth:export users.json --project master-woodland-ww2pc` -> `firebase auth:import users.json --project durai-energy-fuels-prod`), preserving exact UIDs so `/users/{uid}` and `createdBy`/`approvedBy` audit links remain 100% intact.
4. Trigger `syncUserRoleClaims` for all active users and verify custom claims + `stationId` match.
5. Run automated reconciliation comparing document counts across all 33 collections, every customer's `creditLedger` balance, every `utrRegistry` key, and every `dailyClosings` `expectedCash`/`actualCash`/`cashDifference` between source and target projects (must report **0 discrepancies**).

### Phase 3 — Production Cutover Window (After Daily Closing `VERIFIED`)
1. Complete and verify the station's final shift and daily closing (`status == 'verified'`) on `master-woodland-ww2pc`, then freeze writes by deploying a temporary read-only rules banner or scheduling maintenance after shift close.
2. Execute final GCS export from `master-woodland-ww2pc` (`--database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`) and final import into `durai-energy-fuels-prod` (`--database=fuelvision360-prod`), plus incremental `auth:export` / `auth:import`.
3. Run post-cutover parity check (all 33 collections, `dailyClosings`, `creditLedger`, `utrRegistry`, `auditLogs`).
4. Point production DNS / Cloud Run / Hosting traffic to the customer-bound build, verify live Google Sign-In for `kumar.selva.c@gmail.com` + Station Owner + Shift Operator, and retain `master-woodland-ww2pc` read-only for 30 days as an immutable rollback safety net.
