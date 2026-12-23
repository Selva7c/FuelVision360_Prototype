# FuelVision 360 — Backup & Disaster Recovery Report

**Target Firebase Project:** `master-woodland-ww2pc`  
**Target Named Firestore Database:** `ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c`  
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
5. **Post-Restore Reconciliation**: Asserted `assert.deepEqual(postRestore, preBackup)` — **100% collection count match (29/29)** and **exact paise match** across all 7 financial totals (`fuelSales: 102630`, `digitalColl: 25000`, `creditSales: 10000`, `expenses: 2236.45`, `expectedCash: 65393.55`, `physicalCash: 65253.12`, `cashDifference: -140.43`).
6. **Total Rehearsal Duration**: `4,905 ms` (~4.9 seconds).

---

## 2. Production Backup & PITR Runbook (Required Before Production Go-Live)

Because production GCP backup schedules and Point-in-Time Recovery (PITR) cannot be provisioned without GCP owner IAM credentials, the release manager **must execute** the following on `master-woodland-ww2pc` before accepting live station accounting data:

### 2.1 Enable Point-in-Time Recovery (PITR) on Named Database
```bash
gcloud firestore databases update \
  --project=master-woodland-ww2pc \
  --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c \
  --enable-pitr
```

### 2.2 Configure Daily Managed Firestore Backup Schedule (14-Week Retention)
```bash
gcloud firestore backups schedules create \
  --project=master-woodland-ww2pc \
  --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c \
  --recurrence=daily \
  --retention=14w
```

### 2.3 Off-Database Archival Export to Versioned GCS Bucket (Exact Named Database Flag)
```bash
gcloud firestore export gs://master-woodland-ww2pc-fv360-backups/$(date +%Y-%m-%d) \
  --project=master-woodland-ww2pc \
  --database=ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c
```

### 2.4 Target Recovery Objectives (Once Production Controls Are Enabled)
- **RPO (Recovery Point Objective):** ≤ 1 minute with Firestore PITR enabled (7-day granular window); ≤ 24 hours with daily scheduled backups.
- **RTO (Recovery Time Objective):** ≤ 60 minutes to restore to a staging/recovery database, reconcile `dailyClosings` + `auditLogs` totals, and cut over traffic.
- **Post-Restore Verification Checklist**: Verify `dailyClosings` `sourceRecordDigest`, confirm zero duplicate entries in `utrRegistry`, reconcile `creditCustomers.cachedOutstandingBalance` against `creditLedger`, and verify `auditLogs` continuity before resuming station data entry.
