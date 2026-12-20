import type {
  CashDenomination,
  CollectionEntry,
  DailyClosing,
  DenominationCounts,
  ExpenseEntry,
  FuelProductCode,
  FuelRateHistory,
  RetailNozzleReading,
  RetailTransaction,
} from '../types/models';
import { enumerateDatesInRange, roundTo } from './formatting';

export const DENOMINATION_SPEC = [
  { key: 'd500', label: '₹500', value: 500 },
  { key: 'd200', label: '₹200', value: 200 },
  { key: 'd100', label: '₹100', value: 100 },
  { key: 'd50', label: '₹50', value: 50 },
  { key: 'd20', label: '₹20', value: 20 },
  { key: 'd10', label: '₹10', value: 10 },
  { key: 'd5', label: '₹5', value: 5 },
  { key: 'd2', label: '₹2', value: 2 },
  { key: 'd1', label: '₹1', value: 1 },
] as const;

export const EMPTY_DENOMINATION_COUNTS: DenominationCounts = {
  d500: 0,
  d200: 0,
  d100: 0,
  d50: 0,
  d20: 0,
  d10: 0,
  d5: 0,
  d2: 0,
  d1: 0,
};

export interface NozzleCalculationInput {
  openingReading: number;
  closingReading: number;
  testingQty: number;
  sellingRate: number;
}

export interface NozzleCalculationResult {
  meterDiff: number;
  netLitres: number;
  salesAmount: number;
  errors: string[];
}

export function calculateNozzleReading(input: NozzleCalculationInput): NozzleCalculationResult {
  const errors: string[] = [];
  const opening = Number(input.openingReading);
  const closing = Number(input.closingReading);
  const testing = Number(input.testingQty);
  const rate = Number(input.sellingRate);

  if (!Number.isFinite(opening) || opening < 0) {
    errors.push('Opening meter reading must be 0 or greater.');
  }
  if (!Number.isFinite(closing) || closing < 0) {
    errors.push('Closing meter reading must be 0 or greater.');
  }
  if (!Number.isFinite(testing) || testing < 0) {
    errors.push('Testing quantity cannot be negative.');
  }
  if (!Number.isFinite(rate) || rate < 0) {
    errors.push('Selling rate cannot be negative.');
  }

  const meterDiff = Number.isFinite(closing) && Number.isFinite(opening)
    ? roundTo(closing - opening, 3)
    : 0;

  if (Number.isFinite(closing) && Number.isFinite(opening) && closing < opening) {
    errors.push('Closing reading cannot be less than opening reading.');
  }
  if (Number.isFinite(testing) && meterDiff >= 0 && testing > meterDiff) {
    errors.push('Testing quantity cannot exceed meter difference.');
  }

  const netLitres = errors.length === 0 ? roundTo(meterDiff - testing, 3) : 0;
  const salesAmount = errors.length === 0 ? roundTo(netLitres * rate, 2) : 0;

  return {
    meterDiff: Math.max(0, meterDiff),
    netLitres: Math.max(0, netLitres),
    salesAmount: Math.max(0, salesAmount),
    errors,
  };
}

export interface RetailTotals {
  msLitres: number;
  msAmount: number;
  hsdLitres: number;
  hsdAmount: number;
  totalLitres: number;
  totalAmount: number;
  readingCount: number;
}

export function aggregateRetailReadings(
  readings: Array<Pick<RetailNozzleReading, 'productCode' | 'netLitres' | 'salesAmount'>>
): RetailTotals {
  let msLitres = 0;
  let msAmount = 0;
  let hsdLitres = 0;
  let hsdAmount = 0;

  for (const r of readings) {
    const l = Number.isFinite(r.netLitres) ? r.netLitres : 0;
    const a = Number.isFinite(r.salesAmount) ? r.salesAmount : 0;
    if (r.productCode === 'MS') {
      msLitres += l;
      msAmount += a;
    } else if (r.productCode === 'HSD') {
      hsdLitres += l;
      hsdAmount += a;
    }
  }

  const roundedMsL = roundTo(msLitres, 3);
  const roundedMsA = roundTo(msAmount, 2);
  const roundedHsdL = roundTo(hsdLitres, 3);
  const roundedHsdA = roundTo(hsdAmount, 2);

  return {
    msLitres: roundedMsL,
    msAmount: roundedMsA,
    hsdLitres: roundedHsdL,
    hsdAmount: roundedHsdA,
    totalLitres: roundTo(roundedMsL + roundedHsdL, 3),
    totalAmount: roundTo(roundedMsA + roundedHsdA, 2),
    readingCount: readings.length,
  };
}

export function resolveEffectiveRate(
  productCode: FuelProductCode,
  businessDate: string,
  rateHistory: FuelRateHistory[],
  fallbackCurrentRate: number
): number {
  const matching = rateHistory
    .filter((r) => r.productCode === productCode && r.effectiveDate <= businessDate)
    .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
  if (matching.length > 0) {
    return roundTo(matching[0].rate, 2);
  }
  return roundTo(fallbackCurrentRate, 2);
}

export interface CollectionModeSummary {
  paymentModeId: string;
  paymentModeName: string;
  modeCategory: 'cash' | 'digital' | 'credit';
  totalAmount: number;
  count: number;
  settledAmount: number;
  pendingSettlementAmount: number;
}

export interface CollectionsBreakdown {
  cashTotal: number;
  digitalTotal: number;
  paytmUpiTotal: number;
  cardTotal: number;
  creditReceivablesTotal: number;
  receivedCollectionsTotal: number; // cash + digital (excludes credit receivables)
  overallRecordedTotal: number; // cash + digital + credit
  pendingBankSettlementTotal: number;
  settledBankTotal: number;
  byMode: CollectionModeSummary[];
}

export function aggregateCollections(entries: CollectionEntry[]): CollectionsBreakdown {
  let cashTotal = 0;
  let digitalTotal = 0;
  let paytmUpiTotal = 0;
  let cardTotal = 0;
  let creditReceivablesTotal = 0;
  let pendingBankSettlementTotal = 0;
  let settledBankTotal = 0;

  const modeMap = new Map<string, CollectionModeSummary>();

  for (const e of entries) {
    const amt = Number.isFinite(e.amount) ? roundTo(e.amount, 2) : 0;
    const key = e.paymentModeId || e.paymentModeName;
    const existing = modeMap.get(key) ?? {
      paymentModeId: e.paymentModeId,
      paymentModeName: e.paymentModeName,
      modeCategory: e.modeCategory,
      totalAmount: 0,
      count: 0,
      settledAmount: 0,
      pendingSettlementAmount: 0,
    };

    existing.totalAmount = roundTo(existing.totalAmount + amt, 2);
    existing.count += 1;

    if (e.modeCategory === 'cash') {
      cashTotal += amt;
    } else if (e.modeCategory === 'digital') {
      digitalTotal += amt;
      const lowerName = e.paymentModeName.toLowerCase();
      if (lowerName.includes('card') || lowerName.includes('pos')) {
        cardTotal += amt;
      } else {
        paytmUpiTotal += amt;
      }
      if (e.settlementStatus === 'settled') {
        settledBankTotal += amt;
        existing.settledAmount = roundTo(existing.settledAmount + amt, 2);
      } else if (e.settlementStatus === 'pending') {
        pendingBankSettlementTotal += amt;
        existing.pendingSettlementAmount = roundTo(existing.pendingSettlementAmount + amt, 2);
      }
    } else if (e.modeCategory === 'credit') {
      creditReceivablesTotal += amt;
    }

    modeMap.set(key, existing);
  }

  const rCash = roundTo(cashTotal, 2);
  const rDigital = roundTo(digitalTotal, 2);
  const rCredit = roundTo(creditReceivablesTotal, 2);

  return {
    cashTotal: rCash,
    digitalTotal: rDigital,
    paytmUpiTotal: roundTo(paytmUpiTotal, 2),
    cardTotal: roundTo(cardTotal, 2),
    creditReceivablesTotal: rCredit,
    receivedCollectionsTotal: roundTo(rCash + rDigital, 2),
    overallRecordedTotal: roundTo(rCash + rDigital + rCredit, 2),
    pendingBankSettlementTotal: roundTo(pendingBankSettlementTotal, 2),
    settledBankTotal: roundTo(settledBankTotal, 2),
    byMode: Array.from(modeMap.values()).sort((a, b) => b.totalAmount - a.totalAmount),
  };
}

export interface DenominationLineResult {
  key: keyof DenominationCounts;
  label: string;
  value: number;
  quantity: number;
  total: number;
}

export interface DenominationSummary {
  lines: DenominationLineResult[];
  totalNotesAndCoins: number;
  physicalCashTotal: number;
  expectedCash: number;
  difference: number; // physicalCashTotal - expectedCash
  statusLabel: 'Matched' | 'Excess Cash' | 'Short Cash';
}

export function calculateCashDenominations(
  counts: DenominationCounts,
  expectedCash: number
): DenominationSummary {
  let physicalCashTotal = 0;
  let totalNotesAndCoins = 0;

  const lines: DenominationLineResult[] = DENOMINATION_SPEC.map((spec) => {
    const rawQty = Number(counts[spec.key] ?? 0);
    const quantity = Number.isFinite(rawQty) && rawQty > 0 ? Math.floor(rawQty) : 0;
    const total = roundTo(quantity * spec.value, 2);
    physicalCashTotal += total;
    totalNotesAndCoins += quantity;
    return {
      key: spec.key,
      label: spec.label,
      value: spec.value,
      quantity,
      total,
    };
  });

  const roundedPhysical = roundTo(physicalCashTotal, 2);
  const roundedExpected = roundTo(Number.isFinite(expectedCash) ? expectedCash : 0, 2);
  const difference = roundTo(roundedPhysical - roundedExpected, 2);

  let statusLabel: 'Matched' | 'Excess Cash' | 'Short Cash' = 'Matched';
  if (difference > 0.009) statusLabel = 'Excess Cash';
  else if (difference < -0.009) statusLabel = 'Short Cash';

  return {
    lines,
    totalNotesAndCoins,
    physicalCashTotal: roundedPhysical,
    expectedCash: roundedExpected,
    difference,
    statusLabel,
  };
}

export interface ExpensesBreakdown {
  totalExpenses: number;
  cashExpenses: number;
  digitalExpenses: number;
  creditExpenses: number;
  byCategory: Array<{ categoryName: string; amount: number; count: number }>;
}

export function aggregateExpenses(expenses: ExpenseEntry[]): ExpensesBreakdown {
  let totalExpenses = 0;
  let cashExpenses = 0;
  let digitalExpenses = 0;
  let creditExpenses = 0;
  const catMap = new Map<string, { categoryName: string; amount: number; count: number }>();

  for (const e of expenses) {
    const amt = Number.isFinite(e.amount) ? roundTo(e.amount, 2) : 0;
    totalExpenses += amt;
    if (e.modeCategory === 'cash') cashExpenses += amt;
    else if (e.modeCategory === 'digital') digitalExpenses += amt;
    else creditExpenses += amt;

    const existing = catMap.get(e.categoryName) ?? { categoryName: e.categoryName, amount: 0, count: 0 };
    existing.amount = roundTo(existing.amount + amt, 2);
    existing.count += 1;
    catMap.set(e.categoryName, existing);
  }

  return {
    totalExpenses: roundTo(totalExpenses, 2),
    cashExpenses: roundTo(cashExpenses, 2),
    digitalExpenses: roundTo(digitalExpenses, 2),
    creditExpenses: roundTo(creditExpenses, 2),
    byCategory: Array.from(catMap.values()).sort((a, b) => b.amount - a.amount),
  };
}

export interface ConsolidatedDailySummary {
  businessDate: string;
  retail: RetailTotals;
  collections: CollectionsBreakdown;
  expenses: ExpensesBreakdown;
  expectedCashInHand: number; // cashCollections - cashExpenses
  actualPhysicalCash: number;
  hasDenominationRecord: boolean;
  cashDifference: number; // actualPhysicalCash - expectedCashInHand
  salesVsAccountedDifference: number; // totalFuelSales - (cash + digital + credit)
  reconciliationLabel: 'Matched' | 'Variance' | 'Pending Cash Count' | 'No Records';
  closingStatus: 'open' | 'closed' | 'verified';
  shiftCount: number;
}

export function buildDailySummary(params: {
  businessDate: string;
  readings: RetailNozzleReading[];
  transactions: RetailTransaction[];
  collections: CollectionEntry[];
  expenses: ExpenseEntry[];
  denomination: CashDenomination | null;
  closing: DailyClosing | null;
}): ConsolidatedDailySummary {
  const retail = aggregateRetailReadings(params.readings);
  const collections = aggregateCollections(params.collections);
  const expenses = aggregateExpenses(params.expenses);

  // Expected physical cash at station = Cash Collections received minus Cash Expenses paid from drawer
  const expectedCashInHand = roundTo(collections.cashTotal - expenses.cashExpenses, 2);
  const hasDenominationRecord = params.denomination !== null;
  const actualPhysicalCash = params.denomination ? roundTo(params.denomination.physicalCashTotal, 2) : 0;
  const cashDifference = hasDenominationRecord
    ? roundTo(actualPhysicalCash - expectedCashInHand, 2)
    : 0;
  const salesVsAccountedDifference = roundTo(retail.totalAmount - collections.overallRecordedTotal, 2);

  const hasAnyRecords =
    params.readings.length > 0 ||
    params.collections.length > 0 ||
    params.expenses.length > 0 ||
    hasDenominationRecord;

  let reconciliationLabel: ConsolidatedDailySummary['reconciliationLabel'] = 'No Records';
  if (hasAnyRecords) {
    if (!hasDenominationRecord && expectedCashInHand > 0) {
      reconciliationLabel = 'Pending Cash Count';
    } else if (Math.abs(cashDifference) < 0.01 && Math.abs(salesVsAccountedDifference) < 0.01) {
      reconciliationLabel = 'Matched';
    } else {
      reconciliationLabel = 'Variance';
    }
  }

  return {
    businessDate: params.businessDate,
    retail,
    collections,
    expenses,
    expectedCashInHand,
    actualPhysicalCash,
    hasDenominationRecord,
    cashDifference,
    salesVsAccountedDifference,
    reconciliationLabel,
    closingStatus: params.closing?.status ?? 'open',
    shiftCount: params.transactions.length,
  };
}

export interface DayWiseReportRow {
  businessDate: string;
  msLitres: number;
  msAmount: number;
  hsdLitres: number;
  hsdAmount: number;
  totalLitres: number;
  totalSales: number;
  cashCollections: number;
  digitalCollections: number;
  creditSales: number;
  totalCollections: number;
  totalExpenses: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  closingStatus: 'open' | 'closed' | 'verified';
  completeness: 'complete' | 'incomplete' | 'missing';
  missingNotes: string[];
}

export interface PeriodAuditReport {
  startDate: string;
  endDate: string;
  totalCalendarDays: number;
  operatingDays: number;
  missingDates: string[];
  incompleteDates: string[];
  dayRows: DayWiseReportRow[];
  totals: {
    msLitres: number;
    msAmount: number;
    hsdLitres: number;
    hsdAmount: number;
    totalLitres: number;
    totalSales: number;
    cashCollections: number;
    digitalCollections: number;
    creditSales: number;
    totalCollections: number;
    totalExpenses: number;
    expectedCash: number;
    actualCash: number;
    netCashDifference: number;
  };
  averages: {
    dailyMsLitres: number;
    dailyHsdLitres: number;
    dailyTotalSales: number;
    dailyExpenses: number;
  };
  collectionsByMode: CollectionModeSummary[];
  expensesByCategory: Array<{ categoryName: string; amount: number; count: number }>;
}

export function buildPeriodAuditReport(params: {
  startDate: string;
  endDate: string;
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  collections: CollectionEntry[];
  expenses: ExpenseEntry[];
  denominations: CashDenomination[];
  closings: DailyClosing[];
}): PeriodAuditReport {
  const allDates = enumerateDatesInRange(params.startDate, params.endDate);
  const dayRows: DayWiseReportRow[] = [];
  const missingDates: string[] = [];
  const incompleteDates: string[] = [];

  const totals = {
    msLitres: 0,
    msAmount: 0,
    hsdLitres: 0,
    hsdAmount: 0,
    totalLitres: 0,
    totalSales: 0,
    cashCollections: 0,
    digitalCollections: 0,
    creditSales: 0,
    totalCollections: 0,
    totalExpenses: 0,
    expectedCash: 0,
    actualCash: 0,
    netCashDifference: 0,
  };

  let operatingDays = 0;

  for (const date of allDates) {
    const dayTx = params.transactions.filter((t) => t.businessDate === date);
    const dayReadings = params.readings.filter((r) => r.businessDate === date);
    const dayCollections = params.collections.filter((c) => c.businessDate === date);
    const dayExpenses = params.expenses.filter((e) => e.businessDate === date);
    const dayDenom = params.denominations.find((d) => d.businessDate === date) ?? null;
    const dayClosing = params.closings.find((c) => c.businessDate === date) ?? null;

    const summary = buildDailySummary({
      businessDate: date,
      transactions: dayTx,
      readings: dayReadings,
      collections: dayCollections,
      expenses: dayExpenses,
      denomination: dayDenom,
      closing: dayClosing,
    });

    const hasAnyActivity =
      dayReadings.length > 0 ||
      dayCollections.length > 0 ||
      dayExpenses.length > 0 ||
      dayDenom !== null;

    const missingNotes: string[] = [];
    let completeness: 'complete' | 'incomplete' | 'missing' = 'complete';

    if (!hasAnyActivity) {
      completeness = 'missing';
      missingDates.push(date);
      missingNotes.push('No daily records saved');
    } else {
      operatingDays += 1;
      if (dayReadings.length === 0) missingNotes.push('Missing retail readings');
      if (dayCollections.length === 0) missingNotes.push('Missing payment collections');
      if (!dayDenom) missingNotes.push('Missing cash denomination');
      if (!dayClosing || dayClosing.status === 'open') missingNotes.push('Daily closing still open');
      if (missingNotes.length > 0) {
        completeness = 'incomplete';
        incompleteDates.push(date);
      }
    }

    const row: DayWiseReportRow = {
      businessDate: date,
      msLitres: summary.retail.msLitres,
      msAmount: summary.retail.msAmount,
      hsdLitres: summary.retail.hsdLitres,
      hsdAmount: summary.retail.hsdAmount,
      totalLitres: summary.retail.totalLitres,
      totalSales: summary.retail.totalAmount,
      cashCollections: summary.collections.cashTotal,
      digitalCollections: summary.collections.digitalTotal,
      creditSales: summary.collections.creditReceivablesTotal,
      totalCollections: summary.collections.overallRecordedTotal,
      totalExpenses: summary.expenses.totalExpenses,
      expectedCash: summary.expectedCashInHand,
      actualCash: summary.actualPhysicalCash,
      cashDifference: summary.cashDifference,
      closingStatus: summary.closingStatus,
      completeness,
      missingNotes,
    };

    dayRows.push(row);

    totals.msLitres = roundTo(totals.msLitres + row.msLitres, 3);
    totals.msAmount = roundTo(totals.msAmount + row.msAmount, 2);
    totals.hsdLitres = roundTo(totals.hsdLitres + row.hsdLitres, 3);
    totals.hsdAmount = roundTo(totals.hsdAmount + row.hsdAmount, 2);
    totals.totalLitres = roundTo(totals.totalLitres + row.totalLitres, 3);
    totals.totalSales = roundTo(totals.totalSales + row.totalSales, 2);
    totals.cashCollections = roundTo(totals.cashCollections + row.cashCollections, 2);
    totals.digitalCollections = roundTo(totals.digitalCollections + row.digitalCollections, 2);
    totals.creditSales = roundTo(totals.creditSales + row.creditSales, 2);
    totals.totalCollections = roundTo(totals.totalCollections + row.totalCollections, 2);
    totals.totalExpenses = roundTo(totals.totalExpenses + row.totalExpenses, 2);
    totals.expectedCash = roundTo(totals.expectedCash + row.expectedCash, 2);
    totals.actualCash = roundTo(totals.actualCash + row.actualCash, 2);
    totals.netCashDifference = roundTo(totals.netCashDifference + row.cashDifference, 2);
  }

  const denom = operatingDays > 0 ? operatingDays : 1;
  const periodCollections = aggregateCollections(
    params.collections.filter((c) => c.businessDate >= params.startDate && c.businessDate <= params.endDate)
  );
  const periodExpenses = aggregateExpenses(
    params.expenses.filter((e) => e.businessDate >= params.startDate && e.businessDate <= params.endDate)
  );

  return {
    startDate: params.startDate,
    endDate: params.endDate,
    totalCalendarDays: allDates.length,
    operatingDays,
    missingDates,
    incompleteDates,
    dayRows,
    totals,
    averages: {
      dailyMsLitres: operatingDays > 0 ? roundTo(totals.msLitres / denom, 2) : 0,
      dailyHsdLitres: operatingDays > 0 ? roundTo(totals.hsdLitres / denom, 2) : 0,
      dailyTotalSales: operatingDays > 0 ? roundTo(totals.totalSales / denom, 2) : 0,
      dailyExpenses: operatingDays > 0 ? roundTo(totals.totalExpenses / denom, 2) : 0,
    },
    collectionsByMode: periodCollections.byMode,
    expensesByCategory: periodExpenses.byCategory,
  };
}
