import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateCollections,
  aggregateExpenses,
  aggregateRetailReadings,
  buildDailySummary,
  buildPeriodAuditReport,
  calculateCashDenominations,
  calculateNozzleReading,
  EMPTY_DENOMINATION_COUNTS,
  resolveEffectiveRate,
} from './calculations';
import { formatDateDDMMYYYY, formatINR } from './formatting';
import type { CollectionEntry, ExpenseEntry, RetailNozzleReading } from '../types/models';

test('calculateNozzleReading computes net litres and sales amount accurately', () => {
  const res = calculateNozzleReading({
    openingReading: 12540.5,
    closingReading: 13045.75,
    testingQty: 5.25,
    sellingRate: 102.63,
  });
  assert.equal(res.errors.length, 0);
  assert.equal(res.meterDiff, 505.25);
  assert.equal(res.netLitres, 500);
  assert.equal(res.salesAmount, 51315);
});

test('calculateNozzleReading rejects closing < opening and testing > meter diff', () => {
  const badClose = calculateNozzleReading({
    openingReading: 500,
    closingReading: 450,
    testingQty: 0,
    sellingRate: 100,
  });
  assert.ok(badClose.errors.some((e) => e.includes('Closing reading cannot be less')));

  const badTest = calculateNozzleReading({
    openingReading: 500,
    closingReading: 510,
    testingQty: 15,
    sellingRate: 100,
  });
  assert.ok(badTest.errors.some((e) => e.includes('Testing quantity cannot exceed')));
});

test('aggregateRetailReadings separates MS and HSD totals cleanly', () => {
  const totals = aggregateRetailReadings([
    { productCode: 'MS', netLitres: 420.5, salesAmount: 43155.92 },
    { productCode: 'MS', netLitres: 179.5, salesAmount: 18422.09 },
    { productCode: 'HSD', netLitres: 850.25, salesAmount: 78546.1 },
  ]);
  assert.equal(totals.msLitres, 600);
  assert.equal(totals.msAmount, 61578.01);
  assert.equal(totals.hsdLitres, 850.25);
  assert.equal(totals.hsdAmount, 78546.1);
  assert.equal(totals.totalLitres, 1450.25);
  assert.equal(totals.totalAmount, 140124.11);
});

test('aggregateCollections distinguishes cash, digital settlements, and credit receivables without double counting', () => {
  const entries: CollectionEntry[] = [
    {
      id: 'c1', stationId: 'station-main', businessDate: '2026-12-10',
      paymentModeId: 'pm-cash', paymentModeName: 'Cash', modeCategory: 'cash',
      amount: 50000, settlementStatus: 'na', status: 'active', createdBy: 'u1', updatedBy: 'u1',
    },
    {
      id: 'c2', stationId: 'station-main', businessDate: '2026-12-10',
      paymentModeId: 'pm-upi', paymentModeName: 'UPI', modeCategory: 'digital',
      amount: 25000, settlementStatus: 'settled', bankSettlementRef: 'UTR123', status: 'active', createdBy: 'u1', updatedBy: 'u1',
    },
    {
      id: 'c3', stationId: 'station-main', businessDate: '2026-12-10',
      paymentModeId: 'pm-paytm', paymentModeName: 'Paytm', modeCategory: 'digital',
      amount: 10000, settlementStatus: 'pending', status: 'active', createdBy: 'u1', updatedBy: 'u1',
    },
    {
      id: 'c4', stationId: 'station-main', businessDate: '2026-12-10',
      paymentModeId: 'pm-credit', paymentModeName: 'Credit', modeCategory: 'credit',
      amount: 15000, settlementStatus: 'na', status: 'active', createdBy: 'u1', updatedBy: 'u1',
    },
  ];
  const res = aggregateCollections(entries);
  assert.equal(res.cashTotal, 50000);
  assert.equal(res.digitalTotal, 35000);
  assert.equal(res.creditReceivablesTotal, 15000);
  assert.equal(res.receivedCollectionsTotal, 85000);
  assert.equal(res.overallRecordedTotal, 100000);
  assert.equal(res.settledBankTotal, 25000);
  assert.equal(res.pendingBankSettlementTotal, 10000);
});

test('calculateCashDenominations computes exact physical total and difference', () => {
  const result = calculateCashDenominations(
    {
      ...EMPTY_DENOMINATION_COUNTS,
      d500: 40, // 20000
      d200: 15, // 3000
      d100: 10, // 1000
      d50: 4,   // 200
      d10: 5,   // 50
      d1: 3,    // 3
    },
    24300
  );
  assert.equal(result.physicalCashTotal, 24253);
  assert.equal(result.difference, -47);
  assert.equal(result.statusLabel, 'Short Cash');
});

test('buildDailySummary and buildPeriodAuditReport detect missing/incomplete days and enforce approved-only official totals', () => {
  const readingApproved: RetailNozzleReading = {
    id: 'r1', stationId: 'station-main', transactionId: 'tx1', businessDate: '2026-12-01',
    shiftId: 's1', dispenserId: 'd1', dispenserName: 'Dispenser 1', nozzleId: 'n1', nozzleNumber: 'N1',
    productCode: 'MS', openingReading: 1000, closingReading: 1100, testingQty: 0,
    netLitres: 100, sellingRate: 102, salesAmount: 10200, status: 'approved',
    createdBy: 'u1', updatedBy: 'u2',
  };
  const readingDraft: RetailNozzleReading = {
    ...readingApproved, id: 'r_draft', salesAmount: 5100, netLitres: 50, status: 'draft',
  };
  const collection: CollectionEntry = {
    id: 'c1', stationId: 'station-main', businessDate: '2026-12-01',
    paymentModeId: 'pm-cash', paymentModeName: 'Cash', modeCategory: 'cash',
    amount: 10200, settlementStatus: 'na', status: 'active', createdBy: 'u1', updatedBy: 'u1',
  };
  const expenseApproved: ExpenseEntry = {
    id: 'e1', stationId: 'station-main', businessDate: '2026-12-01',
    categoryId: 'cat1', categoryName: 'Stationery', description: 'Receipt rolls',
    amount: 200, paymentModeId: 'pm-cash', paymentModeName: 'Cash', modeCategory: 'cash',
    status: 'approved', createdBy: 'u1', updatedBy: 'u2',
  };
  const expenseDraft: ExpenseEntry = {
    ...expenseApproved, id: 'e_draft', amount: 500, status: 'draft',
  };

  const daily = buildDailySummary({
    businessDate: '2026-12-01',
    transactions: [],
    readings: [readingApproved, readingDraft],
    collections: [collection],
    expenses: [expenseApproved, expenseDraft],
    denomination: {
      id: 'station-main_2026-12-01',
      stationId: 'station-main',
      businessDate: '2026-12-01',
      counts: { ...EMPTY_DENOMINATION_COUNTS, d500: 20 },
      physicalCashTotal: 10000,
      expectedCashSnapshot: 10000,
      differenceSnapshot: 0,
      status: 'approved',
      createdBy: 'u1',
      updatedBy: 'u2',
    },
    closing: null,
  });

  // Official totals strictly exclude draft reading (5100) and draft expense (500)
  assert.equal(daily.retail.totalAmount, 10200);
  assert.equal(daily.expenses.cashExpenses, 200);
  assert.equal(daily.expectedCashInHand, 10000);
  assert.equal(daily.cashDifference, 0);
  assert.equal(daily.reconciliationLabel, 'Matched');
  // Provisional totals capture the combined projection (approved + unapproved pending records) separately
  assert.equal(daily.provisional.hasProvisionalRecords, true);
  assert.equal(daily.provisional.unapprovedReadingCount, 1);
  assert.equal(daily.provisional.unapprovedExpenseCount, 1);
  assert.equal(daily.provisional.retail.totalAmount, 15300); // 10200 approved + 5100 draft
  assert.equal(daily.provisional.expenses.totalExpenses, 700); // 200 approved + 500 draft

  const report = buildPeriodAuditReport({
    startDate: '2026-12-01',
    endDate: '2026-12-03',
    transactions: [],
    readings: [readingApproved],
    collections: [collection],
    expenses: [expenseApproved],
    denominations: [],
    closings: [],
  });

  assert.equal(report.totalCalendarDays, 3);
  assert.equal(report.operatingDays, 1);
  assert.deepEqual(report.missingDates, ['2026-12-02', '2026-12-03']);
  assert.deepEqual(report.incompleteDates, ['2026-12-01']);
  assert.equal(aggregateExpenses([expenseApproved, expenseDraft]).cashExpenses, 200);
  assert.equal(aggregateExpenses([expenseApproved, expenseDraft]).unapprovedCount, 1);
});

test('resolveEffectiveRate preserves historical selling rate for earlier business dates', () => {
  const rate = resolveEffectiveRate(
    'MS',
    '2026-12-05',
    [
      { id: 'r1', stationId: 'station-main', productId: 'ms', productCode: 'MS', rate: 101.5, effectiveDate: '2026-11-01' },
      { id: 'r2', stationId: 'station-main', productId: 'ms', productCode: 'MS', rate: 103.0, effectiveDate: '2026-12-10' },
    ],
    103.0
  );
  assert.equal(rate, 101.5);
});

test('Indian currency and DD-MM-YYYY date formatting work accurately', () => {
  assert.equal(formatINR(123456.5), '₹1,23,456.50');
  assert.equal(formatINR(-450), '-₹450.00');
  assert.equal(formatDateDDMMYYYY('2026-12-20'), '20-12-2026');
});
