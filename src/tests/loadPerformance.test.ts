/**
 * FuelVision 360 — Load, Large Historical Dataset, Monthly Export & Concurrency Performance Suite
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPeriodAuditReport,
  calculateCashDenominations,
  calculateCustomerBalancesFromLedger,
  calculateNozzleReading,
  normalizeUtr,
} from '../utils/calculations';
import type {
  CashDenomination,
  CollectionEntry,
  CreditCustomer,
  CreditLedgerEntry,
  ExpenseEntry,
  RetailNozzleReading,
  RetailTransaction,
} from '../types/models';

const STATION_ID = 'station-main';
const ACTOR_UID = 'load_test_uid';

function isoDayOffset(startIso: string, offsetDays: number): string {
  const d = new Date(`${startIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

test('Load & Scale: 365-day historical dataset (2,920 readings, 1,460 collections, 730 credit entries, 730 expenses) reconciles with zero paise drift in < 2000ms', () => {
  const DAYS = 365;
  const startDate = '2026-01-01';
  const endDate = isoDayOffset(startDate, DAYS - 1);

  const transactions: RetailTransaction[] = [];
  const readings: RetailNozzleReading[] = [];
  const collections: CollectionEntry[] = [];
  const creditCustomers: CreditCustomer[] = [
    {
      customerId: 'cust_fleet_1',
      stationId: STATION_ID,
      displayName: 'Chennai Express Logistics',
      normalizedName: 'chennai express logistics',
      isActive: true,
      createdBy: ACTOR_UID,
      updatedBy: ACTOR_UID,
    },
    {
      customerId: 'cust_fleet_2',
      stationId: STATION_ID,
      displayName: 'Southern Cargo Lines',
      normalizedName: 'southern cargo lines',
      isActive: true,
      createdBy: ACTOR_UID,
      updatedBy: ACTOR_UID,
    },
  ];
  const creditLedger: CreditLedgerEntry[] = [];
  const expenses: ExpenseEntry[] = [];
  const denominations: CashDenomination[] = [];

  for (let i = 0; i < DAYS; i++) {
    const businessDate = isoDayOffset(startDate, i);
    const txId = `rtx_day_${i}`;

    // 4 MS nozzles (100L each @ ₹102.63 = ₹10,263 * 4 = ₹41,052)
    // 4 HSD nozzles (150L each @ ₹94.24 = ₹14,136 * 4 = ₹56,544)
    // Daily Total Fuel Sales = ₹97,596.00 (exact integer paise)
    for (let n = 0; n < 4; n++) {
      const calcMs = calculateNozzleReading({
        openingReading: i * 105 + 1000,
        closingReading: i * 105 + 1105,
        testingQty: 5,
        sellingRate: 102.63,
      });
      readings.push({
        id: `rnr_ms_${i}_${n}`,
        transactionId: txId,
        stationId: STATION_ID,
        businessDate,
        shiftId: 'shift_1',
        dispenserId: `disp_ms_${n}`,
        dispenserName: `Dispenser MS ${n + 1}`,
        nozzleId: `noz_ms_${n}`,
        nozzleNumber: `P${n + 1}`,
        productCode: 'MS',
        openingReading: i * 105 + 1000,
        closingReading: i * 105 + 1105,
        testingQty: 5,
        grossDispensedLitres: calcMs.grossDispensedLitres,
        netLitres: calcMs.netLitres,
        sellingRate: 102.63,
        salesAmount: calcMs.salesAmount,
        status: 'approved',
        locked: true,
        createdBy: ACTOR_UID,
        updatedBy: ACTOR_UID,
      });

      const calcHsd = calculateNozzleReading({
        openingReading: i * 150 + 5000,
        closingReading: i * 150 + 5150,
        testingQty: 0,
        sellingRate: 94.24,
      });
      readings.push({
        id: `rnr_hsd_${i}_${n}`,
        transactionId: txId,
        stationId: STATION_ID,
        businessDate,
        shiftId: 'shift_1',
        dispenserId: `disp_hsd_${n}`,
        dispenserName: `Dispenser HSD ${n + 1}`,
        nozzleId: `noz_hsd_${n}`,
        nozzleNumber: `D${n + 1}`,
        productCode: 'HSD',
        openingReading: i * 150 + 5000,
        closingReading: i * 150 + 5150,
        testingQty: 0,
        grossDispensedLitres: calcHsd.grossDispensedLitres,
        netLitres: calcHsd.netLitres,
        sellingRate: 94.24,
        salesAmount: calcHsd.salesAmount,
        status: 'approved',
        locked: true,
        createdBy: ACTOR_UID,
        updatedBy: ACTOR_UID,
      });
    }

    transactions.push({
      id: txId,
      stationId: STATION_ID,
      businessDate,
      shiftId: 'shift_1',
      shiftName: 'Morning',
      operatorName: 'Shift Operator',
      status: 'approved',
      locked: true,
      totalMsLitres: 400,
      totalMsAmount: 41052,
      totalHsdLitres: 600,
      totalHsdAmount: 56544,
      totalLitres: 1000,
      totalAmount: 97596,
      readingCount: 8,
      createdBy: ACTOR_UID,
      updatedBy: ACTOR_UID,
    });

    // 4 digital collections per day = ₹40,000
    for (let c = 0; c < 4; c++) {
      collections.push({
        id: `col_${i}_${c}`,
        stationId: STATION_ID,
        businessDate,
        paymentModeId: c % 2 === 0 ? 'pm_upi' : 'pm_card',
        paymentModeName: c % 2 === 0 ? 'UPI' : 'Card POS',
        modeCategory: 'digital',
        paymentChannel: c % 2 === 0 ? 'upi' : 'card_pos',
        amount: 10000,
        settlementStatus: 'settled',
        normalizedUtr: normalizeUtr(`UTR2026${i}C${c}`),
        status: 'locked',
        createdBy: ACTOR_UID,
        updatedBy: ACTOR_UID,
      });
    }

    // 2 credit entries per day: ₹15,000 sale + ₹5,000 cash recovery -> net +₹10,000/day receivable
    creditLedger.push(
      {
        id: `cl_sale_${i}`,
        stationId: STATION_ID,
        businessDate,
        customerId: 'cust_fleet_1',
        customerName: 'Chennai Express Logistics',
        entryType: 'credit_sale',
        amount: 15000,
        receiptReference: `INV-${i}`,
        normalizedReceiptRef: `INV-${i}`,
        status: 'posted',
        idempotencyKey: `idem_sale_${i}`,
        createdBy: ACTOR_UID,
        updatedBy: ACTOR_UID,
      },
      {
        id: `cl_rec_${i}`,
        stationId: STATION_ID,
        businessDate,
        customerId: 'cust_fleet_1',
        customerName: 'Chennai Express Logistics',
        entryType: 'credit_collection',
        amount: 5000,
        paymentModeName: 'Cash',
        receiptReference: `REC-${i}`,
        normalizedReceiptRef: `REC-${i}`,
        status: 'posted',
        idempotencyKey: `idem_rec_${i}`,
        createdBy: ACTOR_UID,
        updatedBy: ACTOR_UID,
      }
    );

    // 2 expenses per day: ₹2,596 cash drawer + ₹1,000 bank
    expenses.push(
      {
        id: `exp_cash_${i}`,
        stationId: STATION_ID,
        businessDate,
        categoryId: 'ec_1',
        categoryName: 'Station Maintenance',
        paymentModeId: 'pm_cash',
        paymentModeName: 'Cash',
        modeCategory: 'cash',
        custodySource: 'cash_drawer',
        amount: 2596,
        description: 'Routine cash drawer expense',
        status: 'approved',
        locked: true,
        createdBy: ACTOR_UID,
        updatedBy: ACTOR_UID,
      },
      {
        id: `exp_bank_${i}`,
        stationId: STATION_ID,
        businessDate,
        categoryId: 'ec_2',
        categoryName: 'Electricity',
        paymentModeId: 'pm_upi',
        paymentModeName: 'Bank NEFT',
        modeCategory: 'digital',
        custodySource: 'bank',
        amount: 1000,
        description: 'Bank electricity payment',
        status: 'approved',
        locked: true,
        createdBy: ACTOR_UID,
        updatedBy: ACTOR_UID,
      }
    );

    // Expected cash per day: 97,596 + 5,000 (cash credit recovery) - 40,000 (digital) - 15,000 (credit sale) - 2,596 (cash drawer exp) = 45,000.00
    const denomCalc = calculateCashDenominations(
      { d500: 90, d200: 0, d100: 0, d50: 0, d20: 0, d10: 0, d5: 0, d2: 0, d1: 0, looseCoinsAmount: 0 },
      45000
    );
    denominations.push({
      id: `${STATION_ID}_${businessDate}`,
      stationId: STATION_ID,
      businessDate,
      counts: { d500: 90, d200: 0, d100: 0, d50: 0, d20: 0, d10: 0, d5: 0, d2: 0, d1: 0, looseCoinsAmount: 0 },
      physicalCashTotal: denomCalc.physicalCashTotal,
      expectedCashSnapshot: 45000,
      differenceSnapshot: denomCalc.difference,
      status: 'submitted',
      createdBy: ACTOR_UID,
      updatedBy: ACTOR_UID,
    });
  }

  const t0 = performance.now();
  const report = buildPeriodAuditReport({
    startDate,
    endDate,
    transactions,
    readings,
    collections,
    creditLedger,
    expenses,
    denominations,
    closings: [],
  });
  const balances = calculateCustomerBalancesFromLedger(creditCustomers, creditLedger);
  const elapsedMs = performance.now() - t0;

  assert.equal(report.dayRows.length, 365);
  assert.equal(report.totals.totalSales, 97596 * 365); // ₹3,56,22,540.00 exact
  assert.equal(report.totals.digitalCollections, 40000 * 365);
  assert.equal(report.totals.creditSales, 15000 * 365);
  assert.equal(report.totals.totalExpenses, 3596 * 365);
  assert.equal(report.totals.expectedCash, 45000 * 365);
  assert.equal(report.totals.actualCash, 45000 * 365);
  assert.equal(report.totals.netCashDifference, 0);
  assert.equal(balances[0].outstandingBalance, 10000 * 365);
  assert.ok(elapsedMs < 2000, `365-day audit aggregation must finish < 2000ms (actual: ${elapsedMs.toFixed(1)}ms)`);
});

test('High-Frequency Concurrent Duplicate Guard: 50 simultaneous UTR normalizations collapse to 1 canonical lock key', async () => {
  const lockSet = new Set<string>();
  const rawUtrs = Array.from({ length: 50 }, (_, idx) =>
    idx % 2 === 0 ? '  utr-9988 7766 ' : 'UTR-99887766'
  );
  const results = await Promise.all(
    rawUtrs.map(async (raw) => {
      const key = `${STATION_ID}_${normalizeUtr(raw)}`;
      if (lockSet.has(key)) return { accepted: false, key };
      lockSet.add(key);
      return { accepted: true, key };
    })
  );
  const accepted = results.filter((r) => r.accepted);
  assert.equal(accepted.length, 1, 'Only 1 of 50 simultaneous duplicate UTR attempts may acquire the lock');
  assert.equal(accepted[0].key, `${STATION_ID}_UTR-99887766`);
});

test('Pagination & Quota Safety: firestoreService bounds collection reads with limit() and avoids unbounded full-collection scans', () => {
  const servicePath = path.resolve(process.cwd(), 'src/services/firestoreService.ts');
  const src = fs.readFileSync(servicePath, 'utf8');
  const limitMatches = src.match(/\blimit\([^)]+\)/g) || [];
  const docIdOrderMatches = src.match(/orderBy\(documentId\(\)\)/g) || [];
  assert.ok(limitMatches.length >= 10, `Expected >= 10 bounded limit() queries in firestoreService.ts, found ${limitMatches.length}`);
  assert.ok(docIdOrderMatches.length >= 1, 'Expected deterministic orderBy(documentId()) pagination support');
});
