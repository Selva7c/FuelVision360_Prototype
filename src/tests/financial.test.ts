import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateCollections,
  aggregateExpenses,
  buildDailySummary,
  buildPeriodAuditReport,
  calculateCashDenominations,
  calculateCustomerBalancesFromLedger,
  calculateLubricantsSummary,
  calculateNozzleReading,
  calculateTankBookAndVariance,
  DEFAULT_PETTY_CASH_FLOAT,
  EMPTY_DENOMINATION_COUNTS,
  findPriorApprovedOpeningReading,
  isRecordHardLocked,
  normalizeIdentifier,
  normalizeUtr,
  normalizeVoucherNumber,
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
} from '../services/transactionGuards';
import type {
  CollectionEntry,
  CreditCustomer,
  CreditLedgerEntry,
  ExpenseEntry,
  FuelTank,
  LubricantProduct,
  LubricantTransaction,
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

  // Historical Cash Diff Anomaly Highlighting (11-12-2026, 20-12-2026, 21-12-2026) preserved unaltered
  const period = buildPeriodAuditReport({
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
  assert.equal(period.cashDiffAnomalies.length, 1);
  assert.equal(period.cashDiffAnomalies[0].businessDate, '2026-12-11');
  assert.equal(period.cashDiffAnomalies[0].classification, 'historical_flagged');
  assert.equal(period.cashDiffAnomalies[0].cashDifference, -500);
});
