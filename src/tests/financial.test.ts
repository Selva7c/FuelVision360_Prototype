import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  aggregateCollections,
  aggregateExpenses,
  buildDailySummary,
  buildPeriodAuditReport,
  calculateCashDenominations,
  calculateCustomerBalancesFromLedger,
  calculateLubricantsSummary,
  calculateNozzleReading,
  calculatePettyCashLedger,
  calculateTankBookAndVariance,
  DEFAULT_PETTY_CASH_FLOAT,
  EMPTY_DENOMINATION_COUNTS,
  findPriorApprovedOpeningReading,
  isRecordHardLocked,
  normalizeIdentifier,
  normalizeUtr,
  normalizeVoucherNumber,
  resolveEffectiveRateDetailed,
  validateTankerReceiptQuantity,
} from '../utils/calculations';
import {
  assertDailyClosingTransition,
  assertExpenseTransition,
  assertRetailTransition,
  assertSettlementTransition,
  AuthorizationError,
  DuplicateIdempotencyError,
  StateTransitionError,
} from '../utils/calculations';
import { parseAndValidate17Dec2026Workbook } from '../services/firestoreService';
import type {
  CollectionEntry,
  CreditCustomer,
  CreditLedgerEntry,
  ExpenseEntry,
  FuelTank,
  Lubricant2TMeterReading,
  LubricantProduct,
  LubricantTransaction,
  PettyCashMovement,
  RetailNozzleReading,
  RetailTransaction,
  TankDip,
  TankerReceipt,
} from '../types/models';

test('Retail: DRAFT -> SUBMITTED -> APPROVED hard lock and rollover calculation', () => {
  // Normal state machine
  assert.equal(
    assertRetailTransition({
      currentStatus: null,
      targetStatus: 'draft',
      actorRole: 'shift_operator',
      actorUid: 'op1',
    }).nextLocked,
    false
  );
  assert.equal(
    assertRetailTransition({
      currentStatus: 'draft',
      targetStatus: 'submitted',
      actorRole: 'shift_operator',
      actorUid: 'op1',
    }).nextLocked,
    false
  );
  assert.equal(
    assertRetailTransition({
      currentStatus: 'submitted',
      targetStatus: 'approved',
      actorRole: 'supervisor_manager',
      actorUid: 'sup1',
      createdByUid: 'op1',
    }).nextLocked,
    true
  );

  // Approved shift hard-locked against ordinary edits
  assert.equal(isRecordHardLocked({ status: 'approved', locked: true }), true);
  assert.throws(
    () =>
      assertRetailTransition({
        currentStatus: 'approved',
        currentLocked: true,
        targetStatus: 'draft',
        actorRole: 'admin',
        actorUid: 'adm1',
      }),
    StateTransitionError
  );

  // Exceptional unlock by Owner with mandatory reason succeeds
  assert.equal(
    assertRetailTransition({
      currentStatus: 'approved',
      currentLocked: true,
      targetStatus: 'draft',
      actorRole: 'owner',
      actorUid: 'own1',
      isExceptionalUnlock: true,
      reason: 'Meter calibration slip corrected',
    }).nextLocked,
    false
  );

  // Meter Rollover: opening 999850, closing 150, capacity 1000000, testing 5 -> 300 - 5 = 295 L
  const rollover = calculateNozzleReading({
    openingReading: 999850,
    closingReading: 150,
    testingQty: 5,
    sellingRate: 100,
    isRollover: true,
    meterCapacity: 1000000,
    requirePositiveRate: true,
  });
  assert.equal(rollover.errors.length, 0);
  assert.equal(rollover.isRolloverApplied, true);
  assert.equal(rollover.netLitres, 295);
  assert.equal(rollover.salesAmount, 29500);

  // Without rollover flag, negative meter difference is strictly rejected
  const negWithoutFlag = calculateNozzleReading({
    openingReading: 999850,
    closingReading: 150,
    testingQty: 0,
    sellingRate: 100,
    isRollover: false,
  });
  assert.ok(negWithoutFlag.errors.length > 0);
});

test('Retail: opening carryover ONLY reads prior APPROVED shifts (ignores DRAFT/SUBMITTED)', () => {
  const txs: RetailTransaction[] = [
    {
      id: 'tx_approved', stationId: 's1', businessDate: '2026-12-16', shiftId: 'shift_1', shiftName: 'Morning',
      operatorName: 'Ravi', status: 'approved', locked: true, totalMsLitres: 100, totalMsAmount: 10000,
      totalHsdLitres: 0, totalHsdAmount: 0, totalLitres: 100, totalAmount: 10000, readingCount: 1,
      createdBy: 'u1', updatedBy: 'u2',
    },
    {
      id: 'tx_draft', stationId: 's1', businessDate: '2026-12-17', shiftId: 'shift_1', shiftName: 'Morning',
      operatorName: 'Ravi', status: 'draft', locked: false, totalMsLitres: 50, totalMsAmount: 5000,
      totalHsdLitres: 0, totalHsdAmount: 0, totalLitres: 50, totalAmount: 5000, readingCount: 1,
      createdBy: 'u1', updatedBy: 'u1',
    },
  ];
  const readings: RetailNozzleReading[] = [
    {
      id: 'r1', stationId: 's1', transactionId: 'tx_approved', businessDate: '2026-12-16', shiftId: 'shift_1',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'noz_1', nozzleNumber: 'N1', productCode: 'MS',
      openingReading: 1000, closingReading: 1100, testingQty: 0, netLitres: 100, sellingRate: 100, salesAmount: 10000,
      status: 'approved', locked: true, createdBy: 'u1', updatedBy: 'u2',
    },
    {
      id: 'r2', stationId: 's1', transactionId: 'tx_draft', businessDate: '2026-12-17', shiftId: 'shift_1',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'noz_1', nozzleNumber: 'N1', productCode: 'MS',
      openingReading: 1100, closingReading: 1150, testingQty: 0, netLitres: 50, sellingRate: 100, salesAmount: 5000,
      status: 'draft', locked: false, createdBy: 'u1', updatedBy: 'u1',
    },
  ];

  const carry = findPriorApprovedOpeningReading({
    nozzleId: 'noz_1',
    businessDate: '2026-12-17',
    readings,
    transactions: txs,
  });
  assert.equal(carry.suggestedOpening, 1100);
  assert.equal(carry.sourceShiftId, 'tx_approved');
});

test('Tank Stock: authoritative formula and 10,12,000.47 L capacity anomaly blocked', () => {
  const tank: FuelTank = {
    id: 'tank_ms_1',
    stationId: 'station-main',
    tankCode: 'TANK-MS-01',
    name: 'MS Tank 1',
    productCode: 'MS',
    capacityLitres: 20000,
    openingBookStock: 8000,
    active: true,
  };

  // Block impossible 10,12,000.47 L receipt into 20,000 L tank
  const anomaly = validateTankerReceiptQuantity({
    quantityLitres: 1012000.47,
    tankCapacityLitres: 20000,
    existingStockLitres: 8000,
    businessDate: '2026-12-17',
    invoiceNumber: 'INV-ANOMALY',
    existingReceipts: [],
  });
  assert.equal(anomaly.blocked, true);
  assert.equal(anomaly.requiresExceptionReview, true);
  assert.equal(anomaly.enteredQuantity, 1012000.47);
  assert.equal(anomaly.tankCapacity, 20000);
  assert.equal(anomaly.expectedStock, 1020000.47);

  // Authoritative Closing Book Stock = Opening (8000) + Approved Receipt (10000) - Meter Sales (2500) + Adj (-50) = 15450
  const receipts: TankerReceipt[] = [
    {
      id: 'tr1', stationId: 'station-main', businessDate: '2026-12-17', tankId: 'tank_ms_1', tankName: 'MS Tank 1',
      productCode: 'MS', invoiceNumber: 'INV-1', normalizedInvoiceNumber: 'INV-1', quantityLitres: 10000,
      tankCapacitySnapshot: 20000, existingStockSnapshot: 8000, expectedStockAfter: 18000,
      capacityExceeded: false, status: 'approved', createdBy: 'u1', updatedBy: 'u2',
    },
  ];
  const readings: RetailNozzleReading[] = [
    {
      id: 'r1', stationId: 'station-main', transactionId: 'tx1', businessDate: '2026-12-17', shiftId: 's1',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'n1', nozzleNumber: 'N1', productCode: 'MS',
      openingReading: 0, closingReading: 2500, testingQty: 0, netLitres: 2500, sellingRate: 100, salesAmount: 250000,
      status: 'approved', createdBy: 'u1', updatedBy: 'u2',
    },
  ];
  const dips: TankDip[] = [
    {
      id: 'dip1', stationId: 'station-main', businessDate: '2026-12-17', tankId: 'tank_ms_1', tankName: 'MS Tank 1',
      productCode: 'MS', openingBookStock: 8000, tankerReceiptsLitres: 10000, meterSalesLitres: 2500,
      approvedAdjustmentsLitres: -50, closingBookStock: 15450, physicalDipLitres: 15400, stockVarianceLitres: -50,
      tankCapacitySnapshot: 20000, status: 'approved', locked: true, createdBy: 'u1', updatedBy: 'u2',
    },
  ];

  const stock = calculateTankBookAndVariance({
    tank,
    businessDate: '2026-12-17',
    tankerReceipts: receipts,
    readings,
    stockAdjustments: [
      {
        id: 'adj1', stationId: 'station-main', businessDate: '2026-12-17', tankId: 'tank_ms_1', tankName: 'MS Tank 1',
        productCode: 'MS', adjustmentLitres: -50, reason: 'Evaporation loss approved', status: 'approved',
        createdBy: 'own1', updatedBy: 'own1',
      },
    ],
    tankDips: dips,
  });

  assert.equal(stock.closingBookStock, 15450);
  assert.equal(stock.physicalDipLitres, 15400);
  assert.equal(stock.stockVarianceLitres, -50);
});

test('Collections, UTR Settlement, Credit Customer Normalization & Ledger Balances', () => {
  // UTR Normalization & double settlement blocked
  assert.equal(normalizeUtr('  utr 998877  '), 'UTR998877');
  assert.throws(
    () =>
      assertSettlementTransition({
        currentStatus: 'settled',
        targetStatus: 'settled',
        actorRole: 'owner',
        utr: 'UTR998877',
      }),
    DuplicateIdempotencyError
  );

  // Reversed collections excluded from totals; Card/POS separated from Cash
  const entries: CollectionEntry[] = [
    {
      id: 'c1', stationId: 's1', businessDate: '2026-12-17', paymentModeId: 'pm_cash', paymentModeName: 'Cash',
      modeCategory: 'cash', paymentChannel: 'cash', amount: 40000, settlementStatus: 'na', status: 'active',
      createdBy: 'u1', updatedBy: 'u1',
    },
    {
      id: 'c2', stationId: 's1', businessDate: '2026-12-17', paymentModeId: 'pm_card', paymentModeName: 'Card / POS',
      modeCategory: 'digital', paymentChannel: 'card_pos', amount: 15000, settlementStatus: 'pending', status: 'active',
      createdBy: 'u1', updatedBy: 'u1',
    },
    {
      id: 'c3', stationId: 's1', businessDate: '2026-12-17', paymentModeId: 'pm_upi', paymentModeName: 'UPI',
      modeCategory: 'digital', paymentChannel: 'upi', amount: 12000, settlementStatus: 'reversed', status: 'reversed',
      createdBy: 'u1', updatedBy: 'u1',
    },
  ];
  const col = aggregateCollections(entries);
  assert.equal(col.cashTotal, 40000);
  assert.equal(col.cardTotal, 15000);
  assert.equal(col.paytmUpiTotal, 0);
  assert.equal(col.reversedCount, 1);

  // Credit Customer normalization: "Balu & co" === "Balu & Co"
  assert.equal(normalizeIdentifier('Balu  &  co'), normalizeIdentifier('Balu & Co'));

  const customers: CreditCustomer[] = [
    {
      customerId: 'cust_1', stationId: 's1', displayName: 'Balu & Co', normalizedName: 'balu & co',
      isActive: true, createdBy: 'u1', updatedBy: 'u1',
    },
  ];
  const ledger: CreditLedgerEntry[] = [
    {
      id: 'l1', stationId: 's1', customerId: 'cust_1', customerName: 'Balu & Co', businessDate: '2026-12-17',
      entryType: 'credit_sale', receiptReference: 'SLIP-1', normalizedReceiptRef: 'SLIP-1',
      amount: 25000, status: 'posted', idempotencyKey: 'k1', createdBy: 'u1', updatedBy: 'u1',
    },
    {
      id: 'l2', stationId: 's1', customerId: 'cust_1', customerName: 'Balu & Co', businessDate: '2026-12-17',
      entryType: 'credit_collection', receiptReference: 'REC-1', normalizedReceiptRef: 'REC-1',
      amount: 10000, status: 'posted', idempotencyKey: 'k2', createdBy: 'u1', updatedBy: 'u1',
    },
  ];
  const [bal] = calculateCustomerBalancesFromLedger(customers, ledger);
  assert.equal(bal.outstandingBalance, 15000);
});

test('Cash Denominations, ₹5,000 Petty Cash Separation, Expenses, Lubes Cash Separation & Historical Anomalies', () => {
  // ₹5,000 Petty Cash float is NOT merged into Expected Cash Drawer
  const expenses: ExpenseEntry[] = [
    {
      id: 'e1', stationId: 's1', businessDate: '2026-12-17', categoryId: 'c1', categoryName: 'Tea',
      description: 'Staff tea', amount: 300, paymentModeId: 'pm_cash', paymentModeName: 'Cash',
      modeCategory: 'cash', custodySource: 'cash_drawer', billNumber: 'v-01', status: 'approved',
      createdBy: 'u1', updatedBy: 'u1',
    },
    {
      id: 'e2', stationId: 's1', businessDate: '2026-12-17', categoryId: 'c2', categoryName: 'Misc',
      description: 'Stationery from petty cash', amount: 500, paymentModeId: 'pm_cash', paymentModeName: 'Cash',
      modeCategory: 'cash', custodySource: 'petty_cash', billNumber: 'v-02', status: 'approved',
      createdBy: 'u1', updatedBy: 'u1',
    },
  ];

  // Duplicate voucher normalization
  assert.equal(normalizeVoucherNumber(' v-01 '), 'V-01');

  // Approved expenses cannot be edited directly
  assert.throws(
    () =>
      assertExpenseTransition({
        currentStatus: 'approved',
        targetStatus: 'submitted',
        actorRole: 'supervisor_manager',
      }),
    StateTransitionError
  );

  // Closed business day cannot be modified casually
  assert.throws(
    () =>
      assertDailyClosingTransition({
        currentStatus: 'closed',
        targetStatus: 'open',
        actorRole: 'supervisor_manager',
        reason: 'trying to reopen',
      }),
    AuthorizationError
  );

  const expSummary = aggregateExpenses(expenses);
  assert.equal(expSummary.cashExpenses, 300); // Only cash_drawer deducted from drawer!
  assert.equal(expSummary.pettyCashExpenses, 500);

  const lubeProducts: LubricantProduct[] = [
    {
      id: 'lube_skutex', stationId: 's1', skuCode: 'HP-SKUTEX-800', name: 'HP SKUTEX 800 ML',
      packSize: '800 ML', unit: 'Units', mrp: 350, openingStock: 10, active: true,
    },
  ];
  const lubeTx: LubricantTransaction[] = [
    {
      id: 'lt1', stationId: 's1', businessDate: '2026-12-17', productId: 'lube_skutex',
      productName: 'HP SKUTEX 800 ML', skuCode: 'HP-SKUTEX-800', entryType: 'sale',
      quantity: 2, unitRate: 350, totalAmount: 700, paymentChannel: 'cash', status: 'approved',
      createdBy: 'u1', updatedBy: 'u2',
    },
  ];

  const lubes = calculateLubricantsSummary({
    products: lubeProducts,
    transactions: lubeTx,
    twoTReadings: [],
    businessDate: '2026-12-17',
  });
  assert.equal(lubes.lubesCashAmount, 700);
  assert.equal(lubes.skuLedgers[0].closingStock, 8); // 10 - 2

  const denom = calculateCashDenominations({ ...EMPTY_DENOMINATION_COUNTS, d500: 19 }, 9700, DEFAULT_PETTY_CASH_FLOAT);
  assert.equal(denom.physicalCashTotal, 9500);
  assert.equal(denom.difference, -200);
  assert.equal(denom.reconciliationDisplayLabel, 'Cash Reconciliation Difference (Short Cash)');

  // Daily Summary keeps Retail cash (10000 - 300 = 9700), Petty Cash (5000 - 500 = 4500), and Lubes Cash (700) strictly separate!
  const daily = buildDailySummary({
    businessDate: '2026-12-17',
    readings: [],
    transactions: [],
    collections: [
      {
        id: 'c1', stationId: 's1', businessDate: '2026-12-17', paymentModeId: 'pm_cash', paymentModeName: 'Cash',
        modeCategory: 'cash', amount: 10000, settlementStatus: 'na', status: 'active', createdBy: 'u1', updatedBy: 'u1',
      },
    ],
    expenses,
    denomination: {
      id: 's1_2026-12-17', stationId: 's1', businessDate: '2026-12-17',
      counts: { ...EMPTY_DENOMINATION_COUNTS, d500: 19 },
      physicalCashTotal: 9500, expectedCashSnapshot: 9700, differenceSnapshot: -200,
      status: 'approved', locked: true, createdBy: 'u1', updatedBy: 'u2',
    },
    closing: null,
    lubricantTransactions: lubeTx,
    pettyCashFloat: DEFAULT_PETTY_CASH_FLOAT,
  });

  assert.equal(daily.expectedCashInHand, 9700);
  assert.equal(daily.custody.pettyCashFloatRemaining, 4500);
  assert.equal(daily.custody.lubricantsCashSeparate, 700);
  assert.equal(daily.cashDifference, -200);
  assert.equal(daily.cashDifferenceLabel, 'Cash Reconciliation Difference (Short Cash)');

  // Historical Cash Diff Anomaly Register (no hardcoded dates; driven by stationConfig.approvedHistoricalExceptions)
  const unregisteredPeriod = buildPeriodAuditReport({
    startDate: '2026-12-11',
    endDate: '2026-12-11',
    transactions: [],
    readings: [],
    collections: [
      {
        id: 'c11', stationId: 's1', businessDate: '2026-12-11', paymentModeId: 'pm_cash', paymentModeName: 'Cash',
        modeCategory: 'cash', amount: 50000, settlementStatus: 'na', status: 'active', createdBy: 'u1', updatedBy: 'u1',
      },
    ],
    expenses: [],
    denominations: [
      {
        id: 's1_2026-12-11', stationId: 's1', businessDate: '2026-12-11',
        counts: { ...EMPTY_DENOMINATION_COUNTS, d500: 99 },
        physicalCashTotal: 49500, expectedCashSnapshot: 50000, differenceSnapshot: -500,
        status: 'submitted', createdBy: 'u1', updatedBy: 'u1',
      },
    ],
    closings: [],
  });
  assert.equal(unregisteredPeriod.cashDiffAnomalies.length, 1);
  assert.equal(unregisteredPeriod.cashDiffAnomalies[0].classification, 'new_operational');

  const registeredPeriod = buildPeriodAuditReport({
    startDate: '2026-12-11',
    endDate: '2026-12-11',
    transactions: [],
    readings: [],
    collections: [
      {
        id: 'c11', stationId: 's1', businessDate: '2026-12-11', paymentModeId: 'pm_cash', paymentModeName: 'Cash',
        modeCategory: 'cash', amount: 50000, settlementStatus: 'na', status: 'active', createdBy: 'u1', updatedBy: 'u1',
      },
    ],
    expenses: [],
    denominations: [
      {
        id: 's1_2026-12-11', stationId: 's1', businessDate: '2026-12-11',
        counts: { ...EMPTY_DENOMINATION_COUNTS, d500: 99 },
        physicalCashTotal: 49500, expectedCashSnapshot: 50000, differenceSnapshot: -500,
        status: 'submitted', createdBy: 'u1', updatedBy: 'u1',
      },
    ],
    closings: [],
    approvedHistoricalExceptions: [
      {
        businessDate: '2026-12-11',
        category: 'cash_diff',
        note: 'Verified opening migration variance',
        approvedByUid: 'own_1',
        approvedByName: 'Owner',
        approvedAt: '2026-12-18T10:00:00Z',
        acknowledgedAmount: -500,
      },
    ],
  });
  assert.equal(registeredPeriod.cashDiffAnomalies[0].classification, 'historical_flagged');
  assert.equal(registeredPeriod.cashDiffAnomalies[0].cashDifference, -500);
});

test('Real 17.12.2026.xlsx Workbook: exact SHA-256, E42 expected cash (₹65,393.55), physical cash (₹65,253.12 with ₹16,253.12 coins), diff (-₹140.43), HP SKUTEX (97->96), 2T Machine 1 (₹876) & Lubes Grand Total (₹1,291)', async (t) => {
  const candidatePaths = [
    process.env.WORKBOOK_17DEC2026_PATH || '',
    '/home/antigravity/upload/483edb13-3b6b-4bbe-91b2-f4285f197ad5/17.12.2026.xlsx',
    path.resolve(process.cwd(), '17.12.2026.xlsx'),
  ].filter(Boolean);
  const realPath = candidatePaths.find((p) => fs.existsSync(p));
  if (!realPath) {
    t.skip('BLOCKED: External customer source workbook 17.12.2026.xlsx is not present in this environment (no synthetic substitute permitted).');
    return;
  }
  const buf = fs.readFileSync(realPath);
  const parsed = await parseAndValidate17Dec2026Workbook(new Uint8Array(buf), '17.12.2026.xlsx');

  assert.equal(
    parsed.sha256Checksum,
    'c75bb02fbeb4d6c0dbe503ab0dd857337b8008f822315737017d4d0e20e7f17e'
  );
  assert.deepEqual(parsed.sheetNames, ['Retail', 'Lubes']);

  // Retail MS & HSD exact match
  assert.equal(parsed.retail.msNetLitres, 624.14);
  assert.equal(parsed.retail.msGrossLitres, 644.14);
  assert.equal(parsed.retail.msRate, 108.36);
  assert.equal(parsed.retail.msAmount, 67631.81);

  assert.equal(parsed.retail.hsdNetLitres, 1307.05);
  assert.equal(parsed.retail.hsdGrossLitres, 1317.05);
  assert.equal(parsed.retail.hsdRate, 100.19);
  assert.equal(parsed.retail.hsdAmount, 130953.34);

  assert.equal(parsed.retail.totalFuelSales, 198585.15);
  assert.equal(parsed.retail.digitalTotal, 84332.88);
  assert.equal(parsed.retail.advancesTotal, 0);
  assert.equal(parsed.retail.receiptsTotal, 0);
  assert.equal(parsed.retail.creditSalesTotal, 41487.72);
  assert.equal(parsed.retail.expensesTotal, 7371);

  // Cash denominations with decimal paise loose coin amount (₹16,253.12)
  assert.equal(parsed.retail.denominationCounts.looseCoinsAmount, 16253.12);
  assert.equal(parsed.retail.physicalCashTotal, 65253.12);
  assert.equal(parsed.retail.pettyCashFloat, 5000);
  assert.equal(parsed.retail.todayCardAuxiliary.total, 16253.12);

  // Exact Excel E42 / E43 reconciliation against FuelVision 360 engine
  assert.equal(parsed.retail.workbookExpectedCash, 65393.55);
  assert.equal(parsed.retail.workbookCashDifference, -140.43);
  assert.equal(parsed.reconciliation.engineExpectedCash, 65393.55);
  assert.equal(parsed.reconciliation.enginePhysicalCash, 65253.12);
  assert.equal(parsed.reconciliation.engineCashDifference, -140.43);
  assert.equal(parsed.reconciliation.matched, true);

  // Lubes sheet exact match (including HP SKUTEX 800 ML = 97 -> 96, Sales 1 @ ₹415)
  assert.equal(parsed.lubes.skus.length, 11);
  const skutex = parsed.lubes.skus.find((s) => s.skuName.includes('SKUTEX'));
  assert.ok(skutex);
  assert.equal(skutex.openingStock, 97);
  assert.equal(skutex.closingStock, 96);
  assert.equal(skutex.salesQty, 1);
  assert.equal(skutex.mrp, 415);
  assert.equal(skutex.salesAmount, 415);

  assert.equal(parsed.lubes.packedLubesTotal, 415);
  assert.equal(parsed.lubes.machine2T.openingMeter, 414.463);
  assert.equal(parsed.lubes.machine2T.closingMeter, 416.653);
  assert.equal(parsed.lubes.machine2T.salesLitres, 2.19);
  assert.equal(parsed.lubes.machine2T.salesAmount, 876);
  assert.equal(parsed.lubes.grandTotal, 1291);
  assert.equal(parsed.reconciliation.engineLubesGrandTotal, 1291);

  // Unexplained auxiliary cells (2 T BERAL / MG / 4 CAN CREDIT) preserved verbatim
  assert.ok(parsed.lubes.unexplainedAuxiliaryCells.some((c) => c.cellRef === 'Lubes!N13' && c.rawValue.includes('BERAL')));
  assert.ok(parsed.lubes.unexplainedAuxiliaryCells.some((c) => c.cellRef === 'Lubes!O20' && c.rawValue.includes('CREDIT')));
});

test('Tank Stock: reduces by GROSS dispensed (incl. testing unless returned), excludes DRAFT readings, and respects station-configurable tank capacity', () => {
  const customTank: FuelTank = {
    id: 'tank_ms_15k',
    stationId: 's1',
    tankCode: 'T-MS-15K',
    name: 'MS Tank 15KL',
    productCode: 'MS',
    capacityLitres: 15000, // station-configured, NOT hardcoded 20,000 L
    openingBookStock: 10000,
    active: true,
    updatedBy: 'adm',
  };

  // Validate station-configured 15,000 L capacity (6,000 L receipt -> 16,000 L > 15,000 L blocked!)
  const capCheck = validateTankerReceiptQuantity({
    quantityLitres: 6000,
    tankCapacityLitres: customTank.capacityLitres,
    existingStockLitres: 10000,
    businessDate: '2026-12-17',
    invoiceNumber: 'INV-15K-01',
    existingReceipts: [],
  });
  assert.equal(capCheck.requiresExceptionReview, true);

  const readings: RetailNozzleReading[] = [
    // Approved reading: gross 217.06 L (net 207.06 + testing 10 L NOT returned to tank)
    {
      id: 'r_ap', stationId: 's1', transactionId: 'tx1', businessDate: '2026-12-17', shiftId: 'sh1',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'n1', nozzleNumber: 'MS-1', productCode: 'MS',
      openingReading: 52772.83, closingReading: 52989.89, grossDispensedLitres: 217.06, testingQty: 10,
      testingReturnedToTank: false, netLitres: 207.06, sellingRate: 108.36, salesAmount: 22437.02,
      status: 'approved', locked: true, createdBy: 'op1', updatedBy: 'sup1',
    },
    // Approved reading where testing WAS returned to tank (gross 110, testing 10 returned -> reduces by 100 L only)
    {
      id: 'r_ap_ret', stationId: 's1', transactionId: 'tx2', businessDate: '2026-12-17', shiftId: 'sh1',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'n2', nozzleNumber: 'MS-2', productCode: 'MS',
      openingReading: 1000, closingReading: 1110, grossDispensedLitres: 110, testingQty: 10,
      testingReturnedToTank: true, netLitres: 100, sellingRate: 108.36, salesAmount: 10836,
      status: 'approved', locked: true, createdBy: 'op1', updatedBy: 'sup1',
    },
    // Draft reading: MUST be excluded from official closing book stock!
    {
      id: 'r_draft', stationId: 's1', transactionId: 'tx3', businessDate: '2026-12-17', shiftId: 'sh2',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'n1', nozzleNumber: 'MS-1', productCode: 'MS',
      openingReading: 52989.89, closingReading: 53489.89, grossDispensedLitres: 500, testingQty: 0,
      netLitres: 500, sellingRate: 108.36, salesAmount: 54180,
      status: 'draft', locked: false, createdBy: 'op1', updatedBy: 'op1',
    },
  ];

  const stock = calculateTankBookAndVariance({
    tank: customTank,
    tankerReceipts: [],
    readings,
    tankDips: [],
    stockAdjustments: [],
    businessDate: '2026-12-17',
  });

  // Total physical withdrawal = 217.06 (testing NOT returned) + 100 (testing returned) = 317.06 L
  // Draft 500 L MUST NOT affect official stock!
  assert.equal(stock.meterSalesLitres, 317.06);
  assert.equal(stock.approvedGrossDispensedLitres, 327.06);
  assert.equal(stock.approvedTestingLitres, 20);
  assert.equal(stock.approvedNetSalesLitres, 307.06);
  assert.equal(stock.draftSalesExcludedLitres, 500);
  assert.equal(stock.closingBookStock, 9682.94);
  assert.equal(stock.tankCapacityLitres, 15000);
});

test('Historical Rate Protection: never reconstructs historical sales from mutable currentRate when history is missing', () => {
  const history = [
    { id: 'rh1', stationId: 's1', productId: 'prod_ms', productCode: 'MS' as const, rate: 108.36, effectiveDate: '2026-12-17', createdBy: 'adm' },
  ];

  // 1. Historical date WITH rate history -> uses exact history rate
  const matched = resolveEffectiveRateDetailed('MS', '2026-12-17', history, 105.0, { referenceTodayISO: '2026-12-21' });
  assert.equal(matched.rate, 108.36);
  assert.equal(matched.source, 'rate_history');
  assert.equal(matched.rateMissingFlag, false);

  // 2. Earlier historical date WITHOUT rate history -> flags missing historical rate instead of substituting mutable 105.00!
  const missing = resolveEffectiveRateDetailed('MS', '2026-12-10', history, 105.0, { referenceTodayISO: '2026-12-21' });
  assert.equal(missing.rate, 0);
  assert.equal(missing.source, 'missing_historical_rate');
  assert.equal(missing.rateMissingFlag, true);

  // 3. Transaction snapshot ALWAYS takes precedence over both history and current rate
  const snap = resolveEffectiveRateDetailed('MS', '2026-12-10', history, 105.0, {
    referenceTodayISO: '2026-12-21',
    storedTransactionRate: 107.5,
  });
  assert.equal(snap.rate, 107.5);
  assert.equal(snap.source, 'transaction_snapshot');
  assert.equal(snap.rateMissingFlag, false);
});

test('Petty Cash Movement & Replenishment Model + Non-Operating Days vs Missing Days', () => {
  const movements: PettyCashMovement[] = [
    {
      id: 'm1', stationId: 's1', businessDate: '2026-12-17', movementType: 'replenishment',
      amount: 2000, reason: 'Owner replenished float', status: 'approved', locked: true, createdBy: 'own1', updatedBy: 'sa1',
    },
    {
      id: 'm2', stationId: 's1', businessDate: '2026-12-17', movementType: 'return_to_drawer',
      amount: 500, reason: 'Excess float returned', status: 'approved', locked: true, createdBy: 'sup1', updatedBy: 'own1',
    },
    {
      id: 'm3', stationId: 's1', businessDate: '2026-12-17', movementType: 'replenishment',
      amount: 9999, reason: 'Unapproved draft replenishment — must be excluded', status: 'draft', createdBy: 'op1', updatedBy: 'op1',
    },
  ];
  const ledger = calculatePettyCashLedger({
    openingFloat: 5000,
    pettyCashExpenses: 1200,
    movements,
    businessDate: '2026-12-17',
  });
  // 5000 + 2000 - 1200 - 500 = 5300 (draft 9999 excluded!)
  assert.equal(ledger.approvedReplenishments, 2000);
  assert.equal(ledger.approvedReturnsToDrawer, 500);
  assert.equal(ledger.closingBalance, 5300);

  // Period audit distinguishes non-operating days from missing days
  const period = buildPeriodAuditReport({
    startDate: '2026-12-16',
    endDate: '2026-12-18',
    transactions: [],
    readings: [],
    collections: [],
    expenses: [],
    denominations: [],
    closings: [],
    nonOperatingDates: ['2026-12-17'],
  });
  assert.deepEqual(period.nonOperatingDates, ['2026-12-17']);
  assert.deepEqual(period.missingDates, ['2026-12-16', '2026-12-18']);
  assert.equal(period.dayRows.find((r) => r.businessDate === '2026-12-17')?.completeness, 'non_operating');
  assert.equal(period.dayRows.find((r) => r.businessDate === '2026-12-16')?.completeness, 'missing');
});

test('Defect 7: Explicit tank-to-nozzle mapping (no equal-splitting) & explicit mappingError when unmapped across multiple tanks', () => {
  const tank1: FuelTank = {
    id: 'tank_ms_1', stationId: 's1', tankCode: 'MS-T1', name: 'MS Tank 1', productCode: 'MS',
    capacityLitres: 20000, openingBookStock: 10000, active: true,
  };
  const tank2: FuelTank = {
    id: 'tank_ms_2', stationId: 's1', tankCode: 'MS-T2', name: 'MS Tank 2', productCode: 'MS',
    capacityLitres: 15000, openingBookStock: 8000, active: true,
  };
  const nozzles = [
    { id: 'n1', stationId: 's1', dispenserId: 'd1', dispenserName: 'D1', nozzleNumber: 'N1', productId: 'p_ms', productCode: 'MS' as const, tankId: 'tank_ms_1', active: true },
    { id: 'n2', stationId: 's1', dispenserId: 'd1', dispenserName: 'D1', nozzleNumber: 'N2', productId: 'p_ms', productCode: 'MS' as const, tankId: 'tank_ms_2', active: true },
    { id: 'n_unmapped', stationId: 's1', dispenserId: 'd2', dispenserName: 'D2', nozzleNumber: 'N3', productId: 'p_ms', productCode: 'MS' as const, active: true },
  ];

  // Mapped readings: 300 L on tank_ms_1, 700 L on tank_ms_2 (MUST NOT split 500/500!)
  const mappedReadings: RetailNozzleReading[] = [
    {
      id: 'r1', stationId: 's1', transactionId: 't1', businessDate: '2026-12-17', shiftId: 'sh1',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'n1', nozzleNumber: 'N1', tankId: 'tank_ms_1',
      productCode: 'MS', openingReading: 100, closingReading: 400, grossDispensedLitres: 300, testingQty: 0,
      netLitres: 300, sellingRate: 102.63, salesAmount: 30789, status: 'approved', createdBy: 'u1', updatedBy: 'u2',
    },
    {
      id: 'r2', stationId: 's1', transactionId: 't1', businessDate: '2026-12-17', shiftId: 'sh1',
      dispenserId: 'd1', dispenserName: 'D1', nozzleId: 'n2', nozzleNumber: 'N2', tankId: 'tank_ms_2',
      productCode: 'MS', openingReading: 200, closingReading: 900, grossDispensedLitres: 700, testingQty: 0,
      netLitres: 700, sellingRate: 102.63, salesAmount: 71841, status: 'approved', createdBy: 'u1', updatedBy: 'u2',
    },
  ];

  const mappedNozzles = nozzles.slice(0, 2);
  const t1Calc = calculateTankBookAndVariance({
    tank: tank1, businessDate: '2026-12-17', tankerReceipts: [], readings: mappedReadings,
    stockAdjustments: [], tankDips: [], nozzles: mappedNozzles, allProductTanks: [tank1, tank2],
  });
  const t2Calc = calculateTankBookAndVariance({
    tank: tank2, businessDate: '2026-12-17', tankerReceipts: [], readings: mappedReadings,
    stockAdjustments: [], tankDips: [], nozzles: mappedNozzles, allProductTanks: [tank1, tank2],
  });
  assert.equal(t1Calc.meterSalesLitres, 300);
  assert.equal(t1Calc.closingBookStock, 9700);
  assert.equal(t1Calc.mappingError, null);
  assert.equal(t2Calc.meterSalesLitres, 700);
  assert.equal(t2Calc.closingBookStock, 7300);
  assert.equal(t2Calc.mappingError, null);

  // Unmapped reading across multi-tank MS -> MUST surface mappingError & unmappedNozzleIds (never guess!)
  const unmappedReadings: RetailNozzleReading[] = [
    ...mappedReadings,
    {
      id: 'r3', stationId: 's1', transactionId: 't1', businessDate: '2026-12-17', shiftId: 'sh1',
      dispenserId: 'd2', dispenserName: 'D2', nozzleId: 'n_unmapped', nozzleNumber: 'N3',
      productCode: 'MS', openingReading: 0, closingReading: 150, grossDispensedLitres: 150, testingQty: 0,
      netLitres: 150, sellingRate: 102.63, salesAmount: 15394.5, status: 'approved', createdBy: 'u1', updatedBy: 'u2',
    },
  ];
  const errCalc = calculateTankBookAndVariance({
    tank: tank1, businessDate: '2026-12-17', tankerReceipts: [], readings: unmappedReadings,
    stockAdjustments: [], tankDips: [], nozzles, allProductTanks: [tank1, tank2],
  });
  assert.ok(errCalc.mappingError && errCalc.mappingError.includes('Ambiguous tank-to-nozzle mapping'));
  assert.deepEqual(errCalc.unmappedNozzleIds, ['N3']);
  assert.equal(errCalc.meterSalesLitres, 300); // Still does NOT silently absorb the unmapped 150 L
});

test('Defect 9: Credit Ledger strictly accepts only posted entries (rejects arbitrary status strings)', () => {
  const customers: CreditCustomer[] = [
    {
      customerId: 'c1', stationId: 's1', displayName: 'Strict Ledger Fleet', normalizedName: 'strict ledger fleet',
      creditLimit: 50000, isActive: true, createdBy: 'sa', updatedBy: 'sa',
    },
  ];
  const ledger: CreditLedgerEntry[] = [
    {
      id: 'l0', stationId: 's1', businessDate: '2026-12-01', customerId: 'c1', customerName: 'Strict Ledger Fleet',
      entryType: 'adjustment', amount: 1000, receiptReference: 'OPEN', normalizedReceiptRef: 'OPEN', status: 'posted',
      idempotencyKey: 'k0', createdBy: 'sa', updatedBy: 'sa',
    },
    {
      id: 'l1', stationId: 's1', businessDate: '2026-12-17', customerId: 'c1', customerName: 'Strict Ledger Fleet',
      entryType: 'credit_sale', amount: 500, receiptReference: 'REF1', normalizedReceiptRef: 'REF1', status: 'posted',
      idempotencyKey: 'k1', createdBy: 'op1', updatedBy: 'op1',
    },
    {
      id: 'l2', stationId: 's1', businessDate: '2026-12-17', customerId: 'c1', customerName: 'Strict Ledger Fleet',
      entryType: 'credit_sale', amount: 9999, receiptReference: 'REF2', normalizedReceiptRef: 'REF2',
      status: 'pending_fake_status' as unknown as 'posted',
      idempotencyKey: 'k2', createdBy: 'op1', updatedBy: 'op1',
    },
    {
      id: 'l3', stationId: 's1', businessDate: '2026-12-17', customerId: 'c1', customerName: 'Strict Ledger Fleet',
      entryType: 'credit_collection', amount: 300, receiptReference: 'SET1', normalizedReceiptRef: 'SET1', status: 'reversed',
      idempotencyKey: 'k3', createdBy: 'op1', updatedBy: 'own1',
    },
    {
      id: 'l4', stationId: 's1', businessDate: '2026-12-17', customerId: 'c1', customerName: 'Strict Ledger Fleet',
      entryType: 'credit_collection', amount: 200, receiptReference: 'SET2', normalizedReceiptRef: 'SET2', status: 'posted',
      idempotencyKey: 'k4', createdBy: 'op1', updatedBy: 'op1',
    },
  ];

  const [bal] = calculateCustomerBalancesFromLedger(customers, ledger);
  // 1000 opening + 500 posted sale - 200 posted settlement = 1300 (ignores 'pending_fake_status' 9999 and 'reversed' 300!)
  assert.equal(bal.totalCreditSales, 500);
  assert.equal(bal.totalCreditCollections, 200);
  assert.equal(bal.outstandingBalance, 1300);
});

test('Defect 15: Lubricants period report strictly scopes purchases, sales, and 2T readings by startDate/endDate/stationId', () => {
  const products: LubricantProduct[] = [
    {
      id: 'lube_1', stationId: 's1', skuCode: 'HP-20W40', name: 'HP Racer 20W40',
      packSize: '1L', unit: 'Units', mrp: 400, openingStock: 50, active: true,
    },
  ];
  const tx: LubricantTransaction[] = [
    // Prior period (Nov 2026) -> reduces period opening stock from 50 to 45!
    {
      id: 'lt_nov', stationId: 's1', businessDate: '2026-11-28', productId: 'lube_1',
      productName: 'HP Racer 20W40', skuCode: 'HP-20W40', entryType: 'sale',
      quantity: 5, unitRate: 400, totalAmount: 2000, paymentChannel: 'cash', status: 'approved',
      createdBy: 'u1', updatedBy: 'u2',
    },
    // Selected period (Dec 1-10) -> 10 purchased, 3 sold
    {
      id: 'lt_dec_p', stationId: 's1', businessDate: '2026-12-03', productId: 'lube_1',
      productName: 'HP Racer 20W40', skuCode: 'HP-20W40', entryType: 'purchase',
      quantity: 10, unitRate: 300, totalAmount: 3000, paymentChannel: 'cash', status: 'approved',
      createdBy: 'u1', updatedBy: 'u2',
    },
    {
      id: 'lt_dec_s', stationId: 's1', businessDate: '2026-12-05', productId: 'lube_1',
      productName: 'HP Racer 20W40', skuCode: 'HP-20W40', entryType: 'sale',
      quantity: 3, unitRate: 400, totalAmount: 1200, paymentChannel: 'cash', status: 'approved',
      createdBy: 'u1', updatedBy: 'u2',
    },
    // Out-of-range future period (Dec 20) -> MUST NOT appear in Dec 1-10 report!
    {
      id: 'lt_dec_late', stationId: 's1', businessDate: '2026-12-20', productId: 'lube_1',
      productName: 'HP Racer 20W40', skuCode: 'HP-20W40', entryType: 'sale',
      quantity: 20, unitRate: 400, totalAmount: 8000, paymentChannel: 'cash', status: 'approved',
      createdBy: 'u1', updatedBy: 'u2',
    },
    // Different station -> MUST NOT leak into s1!
    {
      id: 'lt_other_station', stationId: 's2', businessDate: '2026-12-05', productId: 'lube_1',
      productName: 'HP Racer 20W40', skuCode: 'HP-20W40', entryType: 'sale',
      quantity: 7, unitRate: 400, totalAmount: 2800, paymentChannel: 'cash', status: 'approved',
      createdBy: 'u1', updatedBy: 'u2',
    },
  ];
  const twoT: Lubricant2TMeterReading[] = [
    {
      id: '2t_dec5', stationId: 's1', businessDate: '2026-12-05', machineName: '2T Machine 1',
      openingMeter: 100, closingMeter: 104, testingQty: 0, netLitres: 4, ratePerLitre: 120, salesAmount: 480,
      paymentChannel: 'cash', status: 'approved', idempotencyKey: 'k2t_1', createdBy: 'u1', updatedBy: 'u2',
    },
    {
      id: '2t_dec20', stationId: 's1', businessDate: '2026-12-20', machineName: '2T Machine 1',
      openingMeter: 104, closingMeter: 120, testingQty: 0, netLitres: 16, ratePerLitre: 120, salesAmount: 1920,
      paymentChannel: 'cash', status: 'approved', idempotencyKey: 'k2t_2', createdBy: 'u1', updatedBy: 'u2',
    },
  ];

  const dec1to10 = calculateLubricantsSummary({
    products, transactions: tx, twoTReadings: twoT,
    startDate: '2026-12-01', endDate: '2026-12-10', stationId: 's1',
  });
  assert.equal(dec1to10.skuLedgers[0].openingStock, 45); // 50 - 5 from Nov
  assert.equal(dec1to10.skuLedgers[0].purchasesQty, 10);
  assert.equal(dec1to10.skuLedgers[0].salesQty, 3);
  assert.equal(dec1to10.skuLedgers[0].closingStock, 52); // 45 + 10 - 3
  assert.equal(dec1to10.skuLedgers[0].salesAmount, 1200);
  assert.equal(dec1to10.twoTMachineSalesAmount, 480);
  assert.equal(dec1to10.totalSalesAmount, 1680); // 1200 + 480 (excludes Nov 2000, Dec 20 8000+1920, s2 2800!)
});

test('Defect 11: invokeTrustedCallable fails closed by default when backend callable fails or is undeployed (never silently falls back)', async () => {
  const { invokeTrustedCallable } = await import('../services/firestoreService');
  await assert.rejects(
    () => invokeTrustedCallable('transitionDailyClosingState', { stationId: 's1', businessDate: '2026-12-17' }),
    /Trusted backend operation|Cloud Functions unavailable|fail-closed/i
  );
  // Explicit opt-in fallback still works only when allowUndeployedFallback === true
  const explicitOptIn = await invokeTrustedCallable(
    'nonFinancialTelemetryOp',
    { ok: true },
    { allowUndeployedFallback: true }
  );
  assert.equal(explicitOptIn.invoked, false);
});

