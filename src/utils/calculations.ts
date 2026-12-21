import type { User } from "firebase/auth";
import { BOOTSTRAPPED_SUPER_ADMIN_EMAIL } from "../firebase";
import type { AdminTabId, AdminTabVisibilityMap, AppScreenId, ConfigurableModuleKey, ConfigurableRole, DailyClosingStatus, DenominationStatus, ExpenseStatus, RetailStatus, RoleModuleAccessMap, SettlementStatus, TankDipStatus, UserProfile, UserRole } from "../types/models";
import type {
  CashDenomination,
  CollectionEntry,
  CreditCustomer,
  CreditLedgerEntry,
  CustodyPaymentChannel,
  DailyClosing,
  DenominationCounts,
  ExpenseEntry,
  FuelProductCode,
  FuelRateHistory,
  FuelTank,
  Lubricant2TMeterReading,
  LubricantProduct,
  LubricantTransaction,
  RetailNozzleReading,
  RetailTransaction,
  StockAdjustment,
  TankDip,
  TankerReceipt,
} from '../types/models';
import { enumerateDatesInRange, roundTo } from './formatting';

export const DEFAULT_PETTY_CASH_FLOAT = 5000;
export const HISTORICAL_CASH_DIFF_ANOMALY_DATES = [
  '2026-12-11',
  '2026-12-20',
  '2026-12-21',
] as const;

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

// ---------------------------------------------------------------------------
// Deterministic Normalization & Idempotency Helpers
// ---------------------------------------------------------------------------
export function normalizeIdentifier(raw?: string | null): string {
  if (!raw) return '';
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeUtr(raw?: string | null): string {
  if (!raw) return '';
  return raw.trim().replace(/\s+/g, '').toUpperCase();
}

export function normalizeVoucherNumber(raw?: string | null): string {
  if (!raw) return '';
  return raw.trim().replace(/\s+/g, '').toUpperCase();
}

export function buildIdempotencyKey(...parts: Array<string | number | undefined | null>): string {
  return parts
    .map((p) =>
      String(p ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '_')
    )
    .filter(Boolean)
    .join('__');
}

/**
 * Derives authoritative lock status from persisted server state — never temporary UI state.
 */
export function isRecordHardLocked(record: { status?: string; locked?: boolean } | null | undefined): boolean {
  if (!record) return false;
  const st = (record.status || '').toLowerCase();
  return record.locked === true || st === 'approved' || st === 'locked' || st === 'closed' || st === 'verified';
}

// ---------------------------------------------------------------------------
// 1. Retail MS & HSD Nozzle Meter Calculations (including Rollover)
// ---------------------------------------------------------------------------
export interface NozzleCalculationInput {
  openingReading: number;
  closingReading: number;
  testingQty: number;
  sellingRate: number;
  isRollover?: boolean;
  meterCapacity?: number;
  requirePositiveRate?: boolean;
}

export interface NozzleCalculationResult {
  meterDiff: number;
  netLitres: number;
  salesAmount: number;
  isRolloverApplied: boolean;
  errors: string[];
}

export function calculateNozzleReading(input: NozzleCalculationInput): NozzleCalculationResult {
  const errors: string[] = [];
  const opening = Number(input.openingReading);
  const closing = Number(input.closingReading);
  const testing = Number(input.testingQty);
  const rate = Number(input.sellingRate);
  const isRollover = Boolean(input.isRollover);
  const meterCapacity = Number(input.meterCapacity ?? 0);

  if (!Number.isFinite(opening) || opening < 0) {
    errors.push('Opening meter reading must be 0 or greater.');
  }
  if (!Number.isFinite(closing) || closing < 0) {
    errors.push('Closing meter reading must be 0 or greater.');
  }
  if (!Number.isFinite(testing) || testing < 0) {
    errors.push('Testing quantity cannot be negative.');
  }
  if (input.requirePositiveRate) {
    if (!Number.isFinite(rate) || rate <= 0) {
      errors.push('Selling rate must be greater than 0.');
    }
  } else if (!Number.isFinite(rate) || rate < 0) {
    errors.push('Selling rate cannot be negative.');
  }

  let meterDiff = 0;
  let isRolloverApplied = false;

  if (Number.isFinite(opening) && Number.isFinite(closing)) {
    if (isRollover) {
      if (!Number.isFinite(meterCapacity) || meterCapacity <= opening) {
        errors.push('Meter rollover requires a configured meter capacity strictly greater than the opening reading.');
      } else if (closing >= opening) {
        errors.push('Rollover flag is enabled, but closing reading is greater than or equal to opening reading.');
      } else {
        meterDiff = roundTo(meterCapacity - opening + closing, 3);
        isRolloverApplied = true;
      }
    } else {
      meterDiff = roundTo(closing - opening, 3);
      if (closing < opening) {
        errors.push('Closing reading cannot be less than opening reading unless an authorized meter rollover is recorded.');
      }
    }
  }

  if (Number.isFinite(testing) && meterDiff >= 0 && testing > meterDiff) {
    errors.push('Testing quantity cannot exceed meter difference.');
  }

  const netLitres = errors.length === 0 ? roundTo(meterDiff - testing, 3) : 0;
  if (netLitres < 0) {
    errors.push('Net litres cannot be negative.');
  }

  const salesAmount = errors.length === 0 ? roundTo(netLitres * rate, 2) : 0;

  return {
    meterDiff: Math.max(0, meterDiff),
    netLitres: Math.max(0, netLitres),
    salesAmount: Math.max(0, salesAmount),
    isRolloverApplied,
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

/**
 * Finds the prior FINALIZED (APPROVED) shift reading for opening meter carryover.
 * Strictly ignores DRAFT and unapproved shifts per Section 5.4.
 */
export function findPriorApprovedOpeningReading(params: {
  nozzleId: string;
  businessDate: string;
  readings: RetailNozzleReading[];
  transactions: RetailTransaction[];
}): { suggestedOpening: number; sourceShiftId?: string; sourceShiftName?: string; sourceDate?: string } {
  const approvedTxMap = new Map<string, RetailTransaction>();
  for (const tx of params.transactions) {
    if (tx.status === 'approved' || tx.locked === true) {
      approvedTxMap.set(tx.id, tx);
    }
  }

  const eligible = params.readings
    .filter((r) => {
      if (r.nozzleId !== params.nozzleId) return false;
      if (r.businessDate > params.businessDate) return false;
      const parentApproved = approvedTxMap.has(r.transactionId);
      return parentApproved || r.status === 'approved' || r.locked === true;
    })
    .sort((a, b) => String(b.businessDate ?? '').localeCompare(String(a.businessDate ?? '')) || b.closingReading - a.closingReading);

  if (eligible.length === 0) {
    return { suggestedOpening: 0 };
  }

  const latest = eligible[0];
  const tx = approvedTxMap.get(latest.transactionId);
  return {
    suggestedOpening: roundTo(latest.closingReading, 3),
    sourceShiftId: latest.transactionId,
    sourceShiftName: tx?.shiftName || latest.shiftId,
    sourceDate: latest.businessDate,
  };
}

export function resolveEffectiveRate(
  productCode: FuelProductCode,
  businessDate: string,
  rateHistory: FuelRateHistory[],
  fallbackCurrentRate: number
): number {
  const matching = rateHistory
    .filter((r) => r.productCode === productCode && String(r.effectiveDate ?? '') <= businessDate)
    .sort((a, b) => String(b.effectiveDate ?? '').localeCompare(String(a.effectiveDate ?? '')));
  if (matching.length > 0) {
    return roundTo(matching[0].rate, 2);
  }
  return roundTo(fallbackCurrentRate, 2);
}

// ---------------------------------------------------------------------------
// 2. Fuel Stock, Tank Dip & Tanker Receipt Authoritative Calculations
// ---------------------------------------------------------------------------
export interface TankStockCalculationResult {
  tankId: string;
  tankName: string;
  productCode: FuelProductCode;
  tankCapacityLitres: number;
  openingBookStock: number;
  tankerReceiptsLitres: number;
  meterSalesLitres: number;
  approvedAdjustmentsLitres: number;
  closingBookStock: number;
  physicalDipLitres: number | null;
  stockVarianceLitres: number | null; // physicalDipLitres - closingBookStock
  abnormalVariance: boolean;
  capacityExceeded: boolean;
}

/**
 * Authoritative Stock Formula (Section 6.1):
 * Closing Book Stock = Opening Book Stock + Tanker Receipts − Meter Sales ± Approved Adjustments
 * Stock Variance = Physical Dip Stock − Closing Book Stock
 * Note: Tank dip variance NEVER automatically alters book stock; only approved StockAdjustments do.
 */
export function calculateTankBookAndVariance(params: {
  tank: FuelTank;
  businessDate: string;
  tankerReceipts: TankerReceipt[];
  readings: RetailNozzleReading[];
  stockAdjustments: StockAdjustment[];
  tankDips: TankDip[];
  totalTanksForProduct?: number;
}): TankStockCalculationResult {
  const { tank, businessDate } = params;

  // Approved receipts up to and including businessDate for this tank
  const receiptsUpToDate = params.tankerReceipts.filter(
    (r) =>
      r.tankId === tank.id &&
      r.businessDate <= businessDate &&
      r.status === 'approved'
  );
  const receiptsOnDate = receiptsUpToDate.filter((r) => r.businessDate === businessDate);
  const priorReceipts = receiptsUpToDate.filter((r) => r.businessDate < businessDate);

  // Meter sales for this product (split across tanks of same product only if multiple tanks exist)
  const productCount = Math.max(1, params.totalTanksForProduct ?? 1);
  const salesUpToDate = params.readings.filter(
    (r) => r.productCode === tank.productCode && r.businessDate <= businessDate
  );
  const priorSalesLitres = roundTo(
    salesUpToDate
      .filter((r) => r.businessDate < businessDate)
      .reduce((acc, r) => acc + (Number.isFinite(r.netLitres) ? r.netLitres : 0), 0) / productCount,
    3
  );
  const daySalesLitres = roundTo(
    salesUpToDate
      .filter((r) => r.businessDate === businessDate)
      .reduce((acc, r) => acc + (Number.isFinite(r.netLitres) ? r.netLitres : 0), 0) / productCount,
    3
  );

  // Only APPROVED stock adjustments alter book stock
  const approvedAdjUpToDate = params.stockAdjustments.filter(
    (a) => a.tankId === tank.id && a.businessDate <= businessDate && a.status === 'approved'
  );
  const priorAdjLitres = roundTo(
    approvedAdjUpToDate
      .filter((a) => a.businessDate < businessDate)
      .reduce((acc, a) => acc + (Number.isFinite(a.adjustmentLitres) ? a.adjustmentLitres : 0), 0),
    3
  );
  const dayAdjLitres = roundTo(
    approvedAdjUpToDate
      .filter((a) => a.businessDate === businessDate)
      .reduce((acc, a) => acc + (Number.isFinite(a.adjustmentLitres) ? a.adjustmentLitres : 0), 0),
    3
  );

  const priorReceiptsLitres = roundTo(
    priorReceipts.reduce((acc, r) => acc + (Number.isFinite(r.quantityLitres) ? r.quantityLitres : 0), 0),
    3
  );
  const dayReceiptsLitres = roundTo(
    receiptsOnDate.reduce((acc, r) => acc + (Number.isFinite(r.quantityLitres) ? r.quantityLitres : 0), 0),
    3
  );

  const openingBookStock = roundTo(
    tank.openingBookStock + priorReceiptsLitres - priorSalesLitres + priorAdjLitres,
    3
  );
  const closingBookStock = roundTo(
    openingBookStock + dayReceiptsLitres - daySalesLitres + dayAdjLitres,
    3
  );

  const dayDip = params.tankDips.find((d) => d.tankId === tank.id && d.businessDate === businessDate) ?? null;
  const physicalDipLitres = dayDip ? roundTo(dayDip.physicalDipLitres, 3) : null;
  const stockVarianceLitres =
    physicalDipLitres !== null ? roundTo(physicalDipLitres - closingBookStock, 3) : null;

  // Abnormal variance threshold: > 0.75% of tank capacity or > 150 litres
  const varianceThreshold = Math.max(150, roundTo(tank.capacityLitres * 0.0075, 2));
  const abnormalVariance =
    stockVarianceLitres !== null && Math.abs(stockVarianceLitres) > varianceThreshold;
  const capacityExceeded =
    (physicalDipLitres !== null && physicalDipLitres > tank.capacityLitres) ||
    closingBookStock > tank.capacityLitres;

  return {
    tankId: tank.id,
    tankName: tank.name,
    productCode: tank.productCode,
    tankCapacityLitres: tank.capacityLitres,
    openingBookStock,
    tankerReceiptsLitres: dayReceiptsLitres,
    meterSalesLitres: daySalesLitres,
    approvedAdjustmentsLitres: dayAdjLitres,
    closingBookStock,
    physicalDipLitres,
    stockVarianceLitres,
    abnormalVariance,
    capacityExceeded,
  };
}

export interface TankerReceiptValidationResult {
  valid: boolean;
  requiresExceptionReview: boolean;
  blocked: boolean;
  enteredQuantity: number;
  tankCapacity: number;
  existingStock: number;
  expectedStock: number;
  excessOverCapacity: number;
  errors: string[];
  warnings: string[];
}

export function validateTankerReceiptQuantity(params: {
  quantityLitres: number;
  tankCapacityLitres: number;
  existingStockLitres: number;
  businessDate: string;
  invoiceNumber: string;
  existingReceipts: TankerReceipt[];
  editingReceiptId?: string;
}): TankerReceiptValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const qty = roundTo(Number(params.quantityLitres), 3);
  const cap = roundTo(Number(params.tankCapacityLitres), 3);
  const existing = roundTo(Number(params.existingStockLitres), 3);
  const expectedStock = roundTo(existing + (Number.isFinite(qty) ? qty : 0), 3);
  const excessOverCapacity = roundTo(Math.max(0, expectedStock - cap), 3);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.businessDate)) {
    errors.push('Invalid business date. Expected YYYY-MM-DD.');
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    errors.push('Tanker receipt quantity must be greater than 0 litres.');
  }
  if (!Number.isFinite(cap) || cap <= 0) {
    errors.push('Tank capacity must be configured and greater than 0 litres.');
  }
  const normInv = normalizeVoucherNumber(params.invoiceNumber);
  if (!normInv) {
    errors.push('Tanker invoice / delivery challan reference is required.');
  } else {
    const duplicate = params.existingReceipts.find(
      (r) =>
        r.id !== params.editingReceiptId &&
        r.status !== 'rejected' &&
        normalizeVoucherNumber(r.invoiceNumber) === normInv
    );
    if (duplicate) {
      errors.push(`Duplicate tanker receipt reference "${params.invoiceNumber}" already recorded on ${duplicate.businessDate}.`);
    }
  }

  let blocked = errors.length > 0;
  let requiresExceptionReview = false;

  // Hard block impossible/extreme quantities (e.g., 10,12,000.47 L into a 20,000 L tank)
  if (Number.isFinite(qty) && Number.isFinite(cap) && cap > 0) {
    if (qty > cap) {
      blocked = true;
      requiresExceptionReview = true;
      errors.push(
        `Entered receipt (${qty.toLocaleString('en-IN')} L) exceeds configured tank capacity (${cap.toLocaleString('en-IN')} L) by ${roundTo(qty - cap, 2).toLocaleString('en-IN')} L. Automatic acceptance blocked.`
      );
    } else if (expectedStock > cap) {
      requiresExceptionReview = true;
      warnings.push(
        `Expected stock after receipt (${expectedStock.toLocaleString('en-IN')} L) exceeds tank capacity (${cap.toLocaleString('en-IN')} L) by ${excessOverCapacity.toLocaleString('en-IN')} L. Requires explicit exceptional review and authorization.`
      );
    }
  }

  return {
    valid: errors.length === 0 && !requiresExceptionReview,
    requiresExceptionReview,
    blocked,
    enteredQuantity: Number.isFinite(qty) ? qty : 0,
    tankCapacity: Number.isFinite(cap) ? cap : 0,
    existingStock: Number.isFinite(existing) ? existing : 0,
    expectedStock: Number.isFinite(expectedStock) ? expectedStock : 0,
    excessOverCapacity,
    errors,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 3. Collections & Payment Custody Separation (Cash, UPI, Card/POS, Credit, Other)
// ---------------------------------------------------------------------------
export function resolvePaymentChannel(
  entry: Pick<CollectionEntry, 'modeCategory' | 'paymentModeName' | 'paymentChannel'>
): CustodyPaymentChannel {
  if (entry.paymentChannel) return entry.paymentChannel;
  const cat = String(entry.modeCategory || '').trim().toLowerCase();
  const lower = (entry.paymentModeName || '').trim().toLowerCase();
  if (cat === 'cash' || (cat !== 'credit' && cat !== 'digital' && lower.includes('cash'))) return 'cash';
  if (cat === 'credit' || lower.includes('credit')) return 'credit';
  if (lower.includes('card') || lower.includes('pos') || lower.includes('swipe')) {
    return 'card_pos';
  }
  if (lower.includes('upi') || lower.includes('paytm') || lower.includes('phonepe') || lower.includes('gpay') || lower.includes('qr')) {
    return 'upi';
  }
  return cat === 'digital' ? 'upi' : 'other';
}

export interface CollectionModeSummary {
  paymentModeId: string;
  paymentModeName: string;
  modeCategory: 'cash' | 'digital' | 'credit';
  channel: CustodyPaymentChannel;
  totalAmount: number;
  count: number;
  settledAmount: number;
  pendingSettlementAmount: number;
  submittedSettlementAmount: number;
}

export interface CollectionsBreakdown {
  cashTotal: number;
  digitalTotal: number; // upi + card_pos (kept separately below)
  paytmUpiTotal: number;
  cardTotal: number;
  otherTotal: number;
  creditReceivablesTotal: number;
  receivedCollectionsTotal: number; // cash + digital + other (excludes credit receivables)
  overallRecordedTotal: number; // cash + digital + other + credit
  pendingBankSettlementTotal: number;
  submittedBankSettlementTotal: number;
  settledBankTotal: number;
  reversedCount: number;
  byMode: CollectionModeSummary[];
}

export function aggregateCollections(entries: CollectionEntry[]): CollectionsBreakdown {
  let cashTotal = 0;
  let digitalTotal = 0;
  let paytmUpiTotal = 0;
  let cardTotal = 0;
  let otherTotal = 0;
  let creditReceivablesTotal = 0;
  let pendingBankSettlementTotal = 0;
  let submittedBankSettlementTotal = 0;
  let settledBankTotal = 0;
  let reversedCount = 0;

  const modeMap = new Map<string, CollectionModeSummary>();

  for (const e of entries) {
    // Reversed or rejected payments are retained for audit but never counted in active totals
    if (e.status === 'reversed' || e.settlementStatus === 'reversed' || e.settlementStatus === 'rejected') {
      reversedCount += 1;
      continue;
    }

    const amt = Number.isFinite(e.amount) ? roundTo(e.amount, 2) : 0;
    const channel = resolvePaymentChannel(e);
    const key = e.paymentModeId || e.paymentModeName;
    const existing = modeMap.get(key) ?? {
      paymentModeId: e.paymentModeId,
      paymentModeName: e.paymentModeName,
      modeCategory: e.modeCategory,
      channel,
      totalAmount: 0,
      count: 0,
      settledAmount: 0,
      pendingSettlementAmount: 0,
      submittedSettlementAmount: 0,
    };

    existing.totalAmount = roundTo(existing.totalAmount + amt, 2);
    existing.count += 1;

    if (channel === 'cash') {
      cashTotal += amt;
    } else if (channel === 'upi' || channel === 'card_pos') {
      digitalTotal += amt;
      if (channel === 'card_pos') {
        cardTotal += amt;
      } else {
        paytmUpiTotal += amt;
      }
      if (e.settlementStatus === 'settled') {
        settledBankTotal += amt;
        existing.settledAmount = roundTo(existing.settledAmount + amt, 2);
      } else if (e.settlementStatus === 'submitted') {
        submittedBankSettlementTotal += amt;
        existing.submittedSettlementAmount = roundTo(existing.submittedSettlementAmount + amt, 2);
      } else if (e.settlementStatus === 'pending') {
        pendingBankSettlementTotal += amt;
        existing.pendingSettlementAmount = roundTo(existing.pendingSettlementAmount + amt, 2);
      }
    } else if (channel === 'credit') {
      creditReceivablesTotal += amt;
    } else {
      otherTotal += amt;
    }

    modeMap.set(key, existing);
  }

  const rCash = roundTo(cashTotal, 2);
  const rDigital = roundTo(digitalTotal, 2);
  const rOther = roundTo(otherTotal, 2);
  const rCredit = roundTo(creditReceivablesTotal, 2);

  return {
    cashTotal: rCash,
    digitalTotal: rDigital,
    paytmUpiTotal: roundTo(paytmUpiTotal, 2),
    cardTotal: roundTo(cardTotal, 2),
    otherTotal: rOther,
    creditReceivablesTotal: rCredit,
    receivedCollectionsTotal: roundTo(rCash + rDigital + rOther, 2),
    overallRecordedTotal: roundTo(rCash + rDigital + rOther + rCredit, 2),
    pendingBankSettlementTotal: roundTo(pendingBankSettlementTotal, 2),
    submittedBankSettlementTotal: roundTo(submittedBankSettlementTotal, 2),
    settledBankTotal: roundTo(settledBankTotal, 2),
    reversedCount,
    byMode: Array.from(modeMap.values()).sort((a, b) => b.totalAmount - a.totalAmount),
  };
}

// ---------------------------------------------------------------------------
// 4. Credit Ledger & Customer Balance Computation (Derived Strictly From Ledger)
// ---------------------------------------------------------------------------
export interface CustomerLedgerSummary {
  customerId: string;
  displayName: string;
  normalizedName: string;
  phone?: string;
  isActive: boolean;
  totalCreditSales: number;
  totalCreditCollections: number;
  totalAdjustments: number;
  outstandingBalance: number;
  entryCount: number;
  lastActivityDate?: string;
}

export function calculateCustomerBalancesFromLedger(
  customers: CreditCustomer[],
  ledgerEntries: CreditLedgerEntry[],
  asOfBusinessDate?: string
): CustomerLedgerSummary[] {
  const filteredEntries = asOfBusinessDate
    ? ledgerEntries.filter((e) => e.businessDate <= asOfBusinessDate)
    : ledgerEntries;

  const map = new Map<string, CustomerLedgerSummary>();
  for (const c of customers) {
    map.set(c.customerId, {
      customerId: c.customerId,
      displayName: c.displayName,
      normalizedName: c.normalizedName || normalizeIdentifier(c.displayName),
      phone: c.phone,
      isActive: c.isActive,
      totalCreditSales: 0,
      totalCreditCollections: 0,
      totalAdjustments: 0,
      outstandingBalance: 0,
      entryCount: 0,
    });
  }

  for (const entry of filteredEntries) {
    if (entry.status === 'reversed') continue;
    const summary = map.get(entry.customerId) ?? {
      customerId: entry.customerId,
      displayName: entry.customerName,
      normalizedName: normalizeIdentifier(entry.customerName),
      isActive: true,
      totalCreditSales: 0,
      totalCreditCollections: 0,
      totalAdjustments: 0,
      outstandingBalance: 0,
      entryCount: 0,
    };

    const amt = Number.isFinite(entry.amount) ? roundTo(entry.amount, 2) : 0;
    if (entry.entryType === 'credit_sale') {
      summary.totalCreditSales = roundTo(summary.totalCreditSales + amt, 2);
      summary.outstandingBalance = roundTo(summary.outstandingBalance + amt, 2);
    } else if (entry.entryType === 'credit_collection') {
      summary.totalCreditCollections = roundTo(summary.totalCreditCollections + amt, 2);
      summary.outstandingBalance = roundTo(summary.outstandingBalance - amt, 2);
    } else if (entry.entryType === 'adjustment') {
      summary.totalAdjustments = roundTo(summary.totalAdjustments + amt, 2);
      summary.outstandingBalance = roundTo(summary.outstandingBalance + amt, 2);
    }
    summary.entryCount += 1;
    if (!summary.lastActivityDate || entry.businessDate > summary.lastActivityDate) {
      summary.lastActivityDate = entry.businessDate;
    }
    map.set(entry.customerId, summary);
  }

  return Array.from(map.values()).sort((a, b) => b.outstandingBalance - a.outstandingBalance);
}

// ---------------------------------------------------------------------------
// 5. Cash Denominations & Custody Balances (₹5,000 Petty Cash Strictly Separated)
// ---------------------------------------------------------------------------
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
  pettyCashFloat: number;
  difference: number; // physicalCashTotal - expectedCash
  statusLabel: 'Matched' | 'Excess Cash' | 'Short Cash';
  reconciliationDisplayLabel:
    | 'Matched'
    | 'Cash Reconciliation Difference (Excess Cash)'
    | 'Cash Reconciliation Difference (Short Cash)';
}

export function calculateCashDenominations(
  counts: DenominationCounts,
  expectedCash: number,
  pettyCashFloat = DEFAULT_PETTY_CASH_FLOAT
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
  let reconciliationDisplayLabel: DenominationSummary['reconciliationDisplayLabel'] = 'Matched';
  if (difference > 0.009) {
    statusLabel = 'Excess Cash';
    reconciliationDisplayLabel = 'Cash Reconciliation Difference (Excess Cash)';
  } else if (difference < -0.009) {
    statusLabel = 'Short Cash';
    reconciliationDisplayLabel = 'Cash Reconciliation Difference (Short Cash)';
  }

  return {
    lines,
    totalNotesAndCoins,
    physicalCashTotal: roundedPhysical,
    expectedCash: roundedExpected,
    pettyCashFloat: roundTo(Math.max(0, pettyCashFloat), 2),
    difference,
    statusLabel,
    reconciliationDisplayLabel,
  };
}

// ---------------------------------------------------------------------------
// 6. Expenses Aggregation with Custody Source Separation
// ---------------------------------------------------------------------------
export interface ExpensesBreakdown {
  totalExpenses: number;
  cashExpenses: number; // Cash Drawer deductions ONLY (excludes Petty Cash float deductions!)
  pettyCashExpenses: number;
  bankExpenses: number;
  digitalExpenses: number;
  creditExpenses: number;
  reversedCount: number;
  byCategory: Array<{ categoryName: string; amount: number; count: number }>;
}

export function aggregateExpenses(expenses: ExpenseEntry[]): ExpensesBreakdown {
  let totalExpenses = 0;
  let cashExpenses = 0;
  let pettyCashExpenses = 0;
  let bankExpenses = 0;
  let digitalExpenses = 0;
  let creditExpenses = 0;
  let reversedCount = 0;
  const catMap = new Map<string, { categoryName: string; amount: number; count: number }>();

  for (const e of expenses) {
    if (e.status === 'reversed' || e.status === 'cancelled') {
      reversedCount += 1;
      continue;
    }

    const amt = Number.isFinite(e.amount) ? roundTo(e.amount, 2) : 0;
    totalExpenses += amt;

    if (e.custodySource === 'petty_cash') {
      pettyCashExpenses += amt;
    } else if (e.custodySource === 'bank') {
      bankExpenses += amt;
    } else if (e.custodySource === 'digital') {
      digitalExpenses += amt;
    } else if (e.custodySource === 'cash_drawer') {
      cashExpenses += amt;
    } else {
      // Backward compatibility for historical expenses without explicit custodySource
      if (e.modeCategory === 'cash') cashExpenses += amt;
      else if (e.modeCategory === 'digital') digitalExpenses += amt;
      else creditExpenses += amt;
    }

    const existing = catMap.get(e.categoryName) ?? { categoryName: e.categoryName, amount: 0, count: 0 };
    existing.amount = roundTo(existing.amount + amt, 2);
    existing.count += 1;
    catMap.set(e.categoryName, existing);
  }

  return {
    totalExpenses: roundTo(totalExpenses, 2),
    cashExpenses: roundTo(cashExpenses, 2),
    pettyCashExpenses: roundTo(pettyCashExpenses, 2),
    bankExpenses: roundTo(bankExpenses, 2),
    digitalExpenses: roundTo(digitalExpenses, 2),
    creditExpenses: roundTo(creditExpenses, 2),
    reversedCount,
    byCategory: Array.from(catMap.values()).sort((a, b) => b.amount - a.amount),
  };
}

// ---------------------------------------------------------------------------
// 7. Lubricants Independent Stock Ledger & Separated Cash Calculations
// ---------------------------------------------------------------------------
export interface LubricantSkuLedger {
  productId: string;
  skuCode: string;
  productName: string;
  packSize: string;
  mrp: number;
  openingStock: number;
  purchasesQty: number;
  salesQty: number;
  approvedWriteOffsQty: number;
  approvedAdjustmentsQty: number;
  closingStock: number;
  salesAmount: number;
  cashSalesAmount: number;
  nonCashSalesAmount: number;
}

export interface LubricantsDaySummary {
  totalSalesAmount: number;
  lubesCashAmount: number; // Strictly separated from Retail cash custody
  lubesDigitalAmount: number;
  lubesCreditAmount: number;
  twoTMachineSalesAmount: number;
  twoTMachineCashAmount: number;
  skuLedgers: LubricantSkuLedger[];
}

/**
 * Authoritative Lubricants Formula (Section 12.2):
 * Closing Stock = Opening Stock + Purchases − Sales − Approved Write-offs ± Approved Adjustments
 */
export function calculateLubricantsSummary(params: {
  products: LubricantProduct[];
  transactions: LubricantTransaction[];
  twoTReadings: Lubricant2TMeterReading[];
  businessDate?: string;
}): LubricantsDaySummary {
  const targetDate = params.businessDate;
  const relevantTx = targetDate
    ? params.transactions.filter((t) => t.businessDate <= targetDate)
    : params.transactions;
  const dayTx = targetDate
    ? params.transactions.filter((t) => t.businessDate === targetDate)
    : params.transactions;
  const day2T = targetDate
    ? params.twoTReadings.filter((r) => r.businessDate === targetDate)
    : params.twoTReadings;

  const skuLedgers: LubricantSkuLedger[] = params.products.map((prod) => {
    const pTx = relevantTx.filter((t) => t.productId === prod.id);
    const pDayTx = dayTx.filter((t) => t.productId === prod.id);
    let purchasesQty = 0;
    let salesQty = 0;
    let approvedWriteOffsQty = 0;
    let approvedAdjustmentsQty = 0;

    for (const tx of pTx) {
      const q = Number.isFinite(tx.quantity) ? tx.quantity : 0;
      if (tx.entryType === 'purchase') purchasesQty += q;
      else if (tx.entryType === 'sale') salesQty += q;
      else if (tx.entryType === 'write_off' && tx.status === 'approved') approvedWriteOffsQty += q;
      else if (tx.entryType === 'adjustment' && tx.status === 'approved') approvedAdjustmentsQty += q;
    }

    let salesAmount = 0;
    let cashSalesAmount = 0;
    let nonCashSalesAmount = 0;
    for (const tx of pDayTx) {
      if (tx.entryType !== 'sale') continue;
      const amt = roundTo(tx.totalAmount, 2);
      salesAmount += amt;
      if (tx.paymentChannel === 'cash') cashSalesAmount += amt;
      else nonCashSalesAmount += amt;
    }

    const closingStock = roundTo(
      prod.openingStock + purchasesQty - salesQty - approvedWriteOffsQty + approvedAdjustmentsQty,
      3
    );

    return {
      productId: prod.id,
      skuCode: prod.skuCode,
      productName: prod.name,
      packSize: prod.packSize,
      mrp: prod.mrp,
      openingStock: prod.openingStock,
      purchasesQty: roundTo(purchasesQty, 3),
      salesQty: roundTo(salesQty, 3),
      approvedWriteOffsQty: roundTo(approvedWriteOffsQty, 3),
      approvedAdjustmentsQty: roundTo(approvedAdjustmentsQty, 3),
      closingStock,
      salesAmount: roundTo(salesAmount, 2),
      cashSalesAmount: roundTo(cashSalesAmount, 2),
      nonCashSalesAmount: roundTo(nonCashSalesAmount, 2),
    };
  });

  let lubesCash = 0;
  let lubesDigital = 0;
  let lubesCredit = 0;
  for (const tx of dayTx) {
    if (tx.entryType !== 'sale') continue;
    const amt = roundTo(tx.totalAmount, 2);
    if (tx.paymentChannel === 'cash') lubesCash += amt;
    else if (tx.paymentChannel === 'credit') lubesCredit += amt;
    else if (tx.paymentChannel === 'upi' || tx.paymentChannel === 'card_pos') lubesDigital += amt;
  }

  let twoTSales = 0;
  let twoTCash = 0;
  for (const r of day2T) {
    const amt = roundTo(r.salesAmount, 2);
    twoTSales += amt;
    if (r.paymentChannel === 'cash') twoTCash += amt;
    else if (r.paymentChannel === 'credit') lubesCredit += amt;
    else lubesDigital += amt;
  }

  const totalLubesCash = roundTo(lubesCash + twoTCash, 2);
  const totalSales = roundTo(totalLubesCash + lubesDigital + lubesCredit, 2);

  return {
    totalSalesAmount: totalSales,
    lubesCashAmount: totalLubesCash,
    lubesDigitalAmount: roundTo(lubesDigital, 2),
    lubesCreditAmount: roundTo(lubesCredit, 2),
    twoTMachineSalesAmount: roundTo(twoTSales, 2),
    twoTMachineCashAmount: roundTo(twoTCash, 2),
    skuLedgers,
  };
}

// ---------------------------------------------------------------------------
// 8. Authoritative Daily Financial Reconciliation Service (Section 11)
// ---------------------------------------------------------------------------
export interface CustodyBalances {
  cashDrawerExpected: number; // Retail Cash Collections - Cash Drawer Expenses (excludes Petty Cash & Lubes Cash)
  pettyCashFloatOpening: number;
  pettyCashExpenses: number;
  pettyCashFloatRemaining: number; // pettyCashFloatOpening - pettyCashExpenses
  lubricantsCashSeparate: number; // Strictly separate from Retail cash drawer
  digitalUpiCollections: number;
  cardPosCollections: number;
  creditSalesIssued: number;
  creditCollectionsReceived: number;
}

export interface ConsolidatedDailySummary {
  businessDate: string;
  retail: RetailTotals;
  collections: CollectionsBreakdown;
  expenses: ExpensesBreakdown;
  lubricantsCash: number;
  lubricantsSales: number;
  creditCollectionsReceived: number;
  custody: CustodyBalances;
  expectedCashInHand: number; // Cash Drawer Expected = retailCash - cashDrawerExpenses
  actualPhysicalCash: number;
  hasDenominationRecord: boolean;
  cashDifference: number; // actualPhysicalCash - expectedCashInHand
  cashDifferenceLabel:
    | 'Matched'
    | 'Cash Reconciliation Difference (Short Cash)'
    | 'Cash Reconciliation Difference (Excess Cash)'
    | 'Pending Cash Count';
  salesVsAccountedDifference: number; // totalFuelSales - (cash + digital + credit)
  reconciliationLabel: 'Matched' | 'Variance' | 'Pending Cash Count' | 'No Records';
  closingStatus: 'open' | 'submitted' | 'closed' | 'verified';
  shiftCount: number;
  unapprovedShiftCount: number;
  unsettledDigitalCount: number;
  isHistoricalAnomalyDate: boolean;
}

export function buildDailySummary(params: {
  businessDate: string;
  readings: RetailNozzleReading[];
  transactions: RetailTransaction[];
  collections: CollectionEntry[];
  expenses: ExpenseEntry[];
  denomination: CashDenomination | null;
  closing: DailyClosing | null;
  creditLedger?: CreditLedgerEntry[];
  lubricantTransactions?: LubricantTransaction[];
  lubricant2TReadings?: Lubricant2TMeterReading[];
  pettyCashFloat?: number;
}): ConsolidatedDailySummary {
  const retail = aggregateRetailReadings(params.readings);
  const collections = aggregateCollections(params.collections);
  const expenses = aggregateExpenses(params.expenses);

  const pettyCashOpening = roundTo(params.pettyCashFloat ?? DEFAULT_PETTY_CASH_FLOAT, 2);
  const pettyCashRemaining = roundTo(pettyCashOpening - expenses.pettyCashExpenses, 2);

  // Separate Lubricants cash calculation (never merged silently into Retail cash custody)
  const lubesSummary = calculateLubricantsSummary({
    products: [],
    transactions: params.lubricantTransactions || [],
    twoTReadings: params.lubricant2TReadings || [],
    businessDate: params.businessDate,
  });

  const creditCollectionsReceived = roundTo(
    (params.creditLedger || [])
      .filter(
        (e) =>
          e.businessDate === params.businessDate &&
          e.entryType === 'credit_collection' &&
          e.status !== 'reversed'
      )
      .reduce((acc, e) => acc + (Number.isFinite(e.amount) ? e.amount : 0), 0),
    2
  );

  // Expected Retail Cash Drawer = Retail Cash Collections minus Cash Drawer Expenses
  // Petty Cash Float (₹5,000) and Lubricants Cash are displayed & tracked separately!
  const expectedCashInHand = roundTo(collections.cashTotal - expenses.cashExpenses, 2);
  const hasDenominationRecord = params.denomination !== null;
  const actualPhysicalCash = params.denomination ? roundTo(params.denomination.physicalCashTotal, 2) : 0;
  const cashDifference = hasDenominationRecord
    ? roundTo(actualPhysicalCash - expectedCashInHand, 2)
    : 0;
  const salesVsAccountedDifference = roundTo(retail.totalAmount - collections.overallRecordedTotal, 2);

  let cashDifferenceLabel: ConsolidatedDailySummary['cashDifferenceLabel'] = 'Pending Cash Count';
  if (hasDenominationRecord) {
    if (cashDifference < -0.009) {
      cashDifferenceLabel = 'Cash Reconciliation Difference (Short Cash)';
    } else if (cashDifference > 0.009) {
      cashDifferenceLabel = 'Cash Reconciliation Difference (Excess Cash)';
    } else {
      cashDifferenceLabel = 'Matched';
    }
  }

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

  const unapprovedShiftCount = params.transactions.filter((t) => t.status !== 'approved').length;
  const unsettledDigitalCount = params.collections.filter(
    (c) =>
      c.modeCategory === 'digital' &&
      c.status !== 'reversed' &&
      c.settlementStatus !== 'settled' &&
      c.settlementStatus !== 'rejected' &&
      c.settlementStatus !== 'reversed'
  ).length;

  const isHistoricalAnomalyDate = (HISTORICAL_CASH_DIFF_ANOMALY_DATES as readonly string[]).includes(
    params.businessDate
  );

  return {
    businessDate: params.businessDate,
    retail,
    collections,
    expenses,
    lubricantsCash: lubesSummary.lubesCashAmount,
    lubricantsSales: lubesSummary.totalSalesAmount,
    creditCollectionsReceived,
    custody: {
      cashDrawerExpected: expectedCashInHand,
      pettyCashFloatOpening: pettyCashOpening,
      pettyCashExpenses: expenses.pettyCashExpenses,
      pettyCashFloatRemaining: pettyCashRemaining,
      lubricantsCashSeparate: lubesSummary.lubesCashAmount,
      digitalUpiCollections: collections.paytmUpiTotal,
      cardPosCollections: collections.cardTotal,
      creditSalesIssued: collections.creditReceivablesTotal,
      creditCollectionsReceived,
    },
    expectedCashInHand,
    actualPhysicalCash,
    hasDenominationRecord,
    cashDifference,
    cashDifferenceLabel,
    salesVsAccountedDifference,
    reconciliationLabel,
    closingStatus: params.closing?.status ?? 'open',
    shiftCount: params.transactions.length,
    unapprovedShiftCount,
    unsettledDigitalCount,
    isHistoricalAnomalyDate,
  };
}

// ---------------------------------------------------------------------------
// 9. Period Audit Report with Operating-Day Completeness & Cash Diff Anomalies
// ---------------------------------------------------------------------------
export interface CashDiffAnomalyItem {
  businessDate: string;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  differenceType: 'Short Cash' | 'Excess Cash';
  classification: 'historical_flagged' | 'new_operational';
  cashCollections: number;
  cashExpenses: number;
  sourceDetails: string;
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
  upiCollections: number;
  cardPosCollections: number;
  creditSales: number;
  totalCollections: number;
  totalExpenses: number;
  lubricantsCash: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  closingStatus: 'open' | 'submitted' | 'closed' | 'verified';
  completeness: 'complete' | 'incomplete' | 'missing';
  missingNotes: string[];
  hasDraftRecords: boolean;
  hasUnapprovedRecords: boolean;
  hasUnsettledCollections: boolean;
  hasStockVariance: boolean;
}

export interface PeriodAuditReport {
  startDate: string;
  endDate: string;
  totalCalendarDays: number;
  operatingDays: number;
  completeOperatingDays: number;
  missingDates: string[];
  incompleteDates: string[];
  incompleteReasonsByDate: Record<string, string[]>;
  cashDiffAnomalies: CashDiffAnomalyItem[];
  dayRows: DayWiseReportRow[];
  hasDraftRecords: boolean;
  hasSubmittedUnapprovedRecords: boolean;
  hasOpenUnclosedDays: boolean;
  hasUnverifiedDays: boolean;
  hasUnresolvedVariances: boolean;
  totals: {
    msLitres: number;
    msAmount: number;
    hsdLitres: number;
    hsdAmount: number;
    totalLitres: number;
    totalSales: number;
    cashCollections: number;
    digitalCollections: number;
    upiCollections: number;
    cardPosCollections: number;
    creditSales: number;
    totalCollections: number;
    totalExpenses: number;
    lubricantsCash: number;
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
  tankDips?: TankDip[];
  lubricantTransactions?: LubricantTransaction[];
  lubricant2TReadings?: Lubricant2TMeterReading[];
}): PeriodAuditReport {
  const allDates = enumerateDatesInRange(params.startDate, params.endDate);
  const dayRows: DayWiseReportRow[] = [];
  const missingDates: string[] = [];
  const incompleteDates: string[] = [];
  const incompleteReasonsByDate: Record<string, string[]> = {};
  const cashDiffAnomalies: CashDiffAnomalyItem[] = [];

  const totals = {
    msLitres: 0,
    msAmount: 0,
    hsdLitres: 0,
    hsdAmount: 0,
    totalLitres: 0,
    totalSales: 0,
    cashCollections: 0,
    digitalCollections: 0,
    upiCollections: 0,
    cardPosCollections: 0,
    creditSales: 0,
    totalCollections: 0,
    totalExpenses: 0,
    lubricantsCash: 0,
    expectedCash: 0,
    actualCash: 0,
    netCashDifference: 0,
  };

  let operatingDays = 0;
  let completeOperatingDays = 0;
  let hasDraftRecords = false;
  let hasSubmittedUnapprovedRecords = false;
  let hasOpenUnclosedDays = false;
  let hasUnverifiedDays = false;
  let hasUnresolvedVariances = false;

  for (const date of allDates) {
    const dayTx = params.transactions.filter((t) => t.businessDate === date);
    const dayReadings = params.readings.filter((r) => r.businessDate === date);
    const dayCollections = params.collections.filter((c) => c.businessDate === date);
    const dayExpenses = params.expenses.filter((e) => e.businessDate === date);
    const dayDenom = params.denominations.find((d) => d.businessDate === date) ?? null;
    const dayClosing = params.closings.find((c) => c.businessDate === date) ?? null;
    const dayDips = (params.tankDips || []).filter((d) => d.businessDate === date);

    const summary = buildDailySummary({
      businessDate: date,
      transactions: dayTx,
      readings: dayReadings,
      collections: dayCollections,
      expenses: dayExpenses,
      denomination: dayDenom,
      closing: dayClosing,
      lubricantTransactions: params.lubricantTransactions,
      lubricant2TReadings: params.lubricant2TReadings,
    });

    const hasAnyActivity =
      dayTx.length > 0 ||
      dayReadings.length > 0 ||
      dayCollections.length > 0 ||
      dayExpenses.length > 0 ||
      dayDenom !== null ||
      dayDips.length > 0;

    const dayHasDraft =
      dayTx.some((t) => t.status === 'draft') ||
      dayDenom?.status === 'draft' ||
      dayDips.some((d) => d.status === 'draft') ||
      dayExpenses.some((e) => e.status === 'draft');

    const dayHasUnapproved =
      dayTx.some((t) => t.status !== 'approved') ||
      (dayDenom !== null && dayDenom.status !== 'approved') ||
      dayDips.some((d) => d.status !== 'approved');

    const dayHasUnsettled = summary.unsettledDigitalCount > 0;
    const dayHasStockVariance = dayDips.some((d) => Math.abs(d.stockVarianceLitres) > 0.01);

    const missingNotes: string[] = [];
    let completeness: 'complete' | 'incomplete' | 'missing' = 'complete';

    if (!hasAnyActivity) {
      completeness = 'missing';
      missingDates.push(date);
      missingNotes.push('No operating records saved');
    } else {
      operatingDays += 1;
      if (dayHasDraft) hasDraftRecords = true;
      if (dayHasUnapproved) hasSubmittedUnapprovedRecords = true;
      if (!dayClosing || dayClosing.status === 'open' || dayClosing.status === 'submitted') {
        hasOpenUnclosedDays = true;
      }
      if (!dayClosing || dayClosing.status !== 'verified') {
        hasUnverifiedDays = true;
      }

      if (dayReadings.length === 0) missingNotes.push('Missing retail nozzle readings');
      if (dayTx.some((t) => t.status === 'draft')) missingNotes.push('Unfinished DRAFT shift(s)');
      if (dayTx.some((t) => t.status === 'submitted')) missingNotes.push('Unapproved SUBMITTED shift(s)');
      if (dayCollections.length === 0) missingNotes.push('Missing payment collections');
      if (dayHasUnsettled) missingNotes.push(`${summary.unsettledDigitalCount} unsettled digital collection(s)`);
      if (!dayDenom) missingNotes.push('Missing physical cash denomination tally');
      if (!dayClosing || dayClosing.status === 'open' || dayClosing.status === 'submitted') {
        missingNotes.push(`Daily closing not finalized (${dayClosing?.status || 'open'})`);
      } else if (dayClosing.status === 'closed') {
        missingNotes.push('Closed day pending audit verification');
      }
      if (dayHasStockVariance) missingNotes.push('Unresolved tank-dip stock variance');

      if (missingNotes.length > 0) {
        completeness = 'incomplete';
        incompleteDates.push(date);
        incompleteReasonsByDate[date] = missingNotes;
      } else {
        completeOperatingDays += 1;
      }

      if (Math.abs(summary.cashDifference) >= 0.01 || dayHasStockVariance) {
        hasUnresolvedVariances = true;
      }

      // Highlight Cash Diff anomalies (especially 11-12-2026, 20-12-2026, 21-12-2026) without altering data
      if (
        (summary.hasDenominationRecord && Math.abs(summary.cashDifference) >= 0.01) ||
        summary.isHistoricalAnomalyDate
      ) {
        if (Math.abs(summary.cashDifference) >= 0.01 || (dayClosing && Math.abs(dayClosing.cashDifference) >= 0.01)) {
          const diffVal = summary.hasDenominationRecord
            ? summary.cashDifference
            : (dayClosing?.cashDifference ?? 0);
          cashDiffAnomalies.push({
            businessDate: date,
            expectedCash: summary.expectedCashInHand,
            actualCash: summary.hasDenominationRecord ? summary.actualPhysicalCash : (dayClosing?.actualCash ?? 0),
            cashDifference: diffVal,
            differenceType: diffVal < 0 ? 'Short Cash' : 'Excess Cash',
            classification: summary.isHistoricalAnomalyDate ? 'historical_flagged' : 'new_operational',
            cashCollections: summary.collections.cashTotal,
            cashExpenses: summary.expenses.cashExpenses,
            sourceDetails: `Cash Collections ${summary.collections.cashTotal.toFixed(2)} − Cash Drawer Expenses ${summary.expenses.cashExpenses.toFixed(2)} = Expected ${summary.expectedCashInHand.toFixed(2)}; Physical Count ${(summary.hasDenominationRecord ? summary.actualPhysicalCash : (dayClosing?.actualCash ?? 0)).toFixed(2)}`,
          });
        }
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
      upiCollections: summary.collections.paytmUpiTotal,
      cardPosCollections: summary.collections.cardTotal,
      creditSales: summary.collections.creditReceivablesTotal,
      totalCollections: summary.collections.overallRecordedTotal,
      totalExpenses: summary.expenses.totalExpenses,
      lubricantsCash: summary.lubricantsCash,
      expectedCash: summary.expectedCashInHand,
      actualCash: summary.actualPhysicalCash,
      cashDifference: summary.cashDifference,
      closingStatus: summary.closingStatus,
      completeness,
      missingNotes,
      hasDraftRecords: dayHasDraft,
      hasUnapprovedRecords: dayHasUnapproved,
      hasUnsettledCollections: dayHasUnsettled,
      hasStockVariance: dayHasStockVariance,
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
    totals.upiCollections = roundTo(totals.upiCollections + row.upiCollections, 2);
    totals.cardPosCollections = roundTo(totals.cardPosCollections + row.cardPosCollections, 2);
    totals.creditSales = roundTo(totals.creditSales + row.creditSales, 2);
    totals.totalCollections = roundTo(totals.totalCollections + row.totalCollections, 2);
    totals.totalExpenses = roundTo(totals.totalExpenses + row.totalExpenses, 2);
    totals.lubricantsCash = roundTo(totals.lubricantsCash + row.lubricantsCash, 2);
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
    completeOperatingDays,
    missingDates,
    incompleteDates,
    incompleteReasonsByDate,
    cashDiffAnomalies,
    dayRows,
    hasDraftRecords,
    hasSubmittedUnapprovedRecords,
    hasOpenUnclosedDays,
    hasUnverifiedDays,
    hasUnresolvedVariances,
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


// ===========================================================================
// 10. Centralized 5-Role RBAC Permission Matrix
// ===========================================================================
export const ALL_ROLES: readonly UserRole[] = [
  'shift_operator',
  'supervisor_manager',
  'owner',
  'admin',
  'super_admin',
] as const;

export const ROLE_LABELS: Record<UserRole, string> = {
  shift_operator: 'Shift Operator',
  supervisor_manager: 'Supervisor / Manager',
  owner: 'Owner',
  admin: 'Admin',
  super_admin: 'Super Admin',
};

export const ROLE_RANK: Record<UserRole, number> = {
  shift_operator: 1,
  supervisor_manager: 2,
  owner: 3,
  admin: 4,
  super_admin: 5,
};

export type PermissionKey =
  // Screen access
  | 'screen.dashboard'
  | 'screen.retail'
  | 'screen.tankStock'
  | 'screen.collections'
  | 'screen.creditLedger'
  | 'screen.cashDenominations'
  | 'screen.expenses'
  | 'screen.dailySummary'
  | 'screen.lubricants'
  | 'screen.reports'
  | 'screen.admin'
  | 'screen.superAdmin'
  // View access
  | 'view.operationalHistory'
  | 'view.financialReports'
  | 'view.auditLogs'
  | 'view.baselineReference'
  // Create operations
  | 'create.retailShift'
  | 'create.tankDip'
  | 'create.tankerReceipt'
  | 'create.collection'
  | 'create.creditEntry'
  | 'create.cashDenomination'
  | 'create.expense'
  | 'create.lubricantEntry'
  // Edit operations
  | 'edit.draftRecords'
  | 'edit.sellingRateOverride' // SUPER ADMIN ONLY
  | 'edit.protectedMasterFields' // SUPER ADMIN ONLY
  | 'edit.lockedRecordOverride' // SUPER ADMIN ONLY
  | 'edit.approvedExpenses'
  // Delete / Cancel operations
  | 'delete.draftRecords'
  | 'delete.approvedRecords' // Never casual delete; strictly super_admin recovery only
  // Submit operations
  | 'submit.retailShift'
  | 'submit.tankDip'
  | 'submit.collection'
  | 'submit.cashDenomination'
  | 'submit.expense'
  | 'submit.lubricantEntry'
  | 'submit.dailyClosing'
  // Approve / Return operations
  | 'approve.retailShift'
  | 'approve.tankDip'
  | 'approve.tankerReceipt'
  | 'approve.stockAdjustment'
  | 'approve.settlement'
  | 'approve.cashDenomination'
  | 'approve.expense'
  | 'approve.lubricantEntry'
  | 'approve.dailyClose'
  | 'approve.dailyVerify'
  | 'return.forCorrection'
  // Lock / Unlock / Reopen operations
  | 'lock.records'
  | 'unlock.approvedRecord'
  | 'reopen.closedBusinessDay'
  // Financial adjustments & reversals
  | 'adjustment.financial'
  | 'adjustment.stock'
  | 'reversal.payment'
  | 'reversal.credit'
  | 'reversal.expense'
  // Export permissions
  | 'export.excel'
  | 'export.pdf'
  | 'export.csv'
  | 'export.print'
  // Configuration access
  | 'config.stationDetails'
  | 'config.fuelProducts'
  | 'config.lubricantsCatalog'
  | 'config.dispensersNozzles'
  | 'config.fuelTanks'
  | 'config.fuelRates'
  | 'config.shifts'
  | 'config.paymentModes'
  | 'config.expenseCategories'
  | 'config.generalSettings'
  | 'config.reportConfiguration' // SUPER ADMIN ONLY — Admin strictly excluded
  | 'config.guides'
  | 'config.rolesPermissions'
  | 'config.modules' // SUPER ADMIN ONLY — Admin strictly excluded
  | 'system.errorLog' // SUPER ADMIN ONLY — Admin strictly excluded
  // Staff management
  | 'staff.view'
  | 'staff.manage'
  | 'staff.assignSuperAdmin' // SUPER ADMIN ONLY — prevents privilege escalation
  // Audit & Reference data loader
  | 'audit.view'
  | 'referenceLoader.access' // SUPER ADMIN ONLY — Admin strictly excluded
  | 'referenceLoader.execute'; // SUPER ADMIN ONLY — Admin strictly excluded

const SHIFT_OPERATOR_PERMISSIONS: PermissionKey[] = [
  'screen.dashboard',
  'screen.retail',
  'screen.tankStock',
  'screen.collections',
  'screen.creditLedger',
  'screen.cashDenominations',
  'screen.expenses',
  'screen.dailySummary',
  'screen.lubricants',
  'screen.reports',
  'view.operationalHistory',
  'create.retailShift',
  'create.tankDip',
  'create.tankerReceipt',
  'create.collection',
  'create.creditEntry',
  'create.cashDenomination',
  'create.expense',
  'create.lubricantEntry',
  'edit.draftRecords',
  'delete.draftRecords',
  'submit.retailShift',
  'submit.tankDip',
  'submit.collection',
  'submit.cashDenomination',
  'submit.expense',
  'submit.lubricantEntry',
  'export.print',
  'export.pdf',
];

const SUPERVISOR_MANAGER_PERMISSIONS: PermissionKey[] = [
  ...SHIFT_OPERATOR_PERMISSIONS,
  'view.financialReports',
  'submit.dailyClosing',
  'approve.retailShift',
  'approve.tankDip',
  'approve.tankerReceipt',
  'approve.settlement',
  'approve.cashDenomination',
  'approve.expense',
  'approve.lubricantEntry',
  'approve.dailyClose',
  'return.forCorrection',
  'lock.records',
  'export.excel',
  'export.csv',
  'staff.view',
];

const OWNER_PERMISSIONS: PermissionKey[] = [
  ...SUPERVISOR_MANAGER_PERMISSIONS,
  'view.auditLogs',
  'view.baselineReference',
  'audit.view',
  'approve.stockAdjustment',
  'approve.dailyVerify',
  'unlock.approvedRecord',
  'reopen.closedBusinessDay',
  'adjustment.financial',
  'adjustment.stock',
  'reversal.payment',
  'reversal.credit',
  'reversal.expense',
];

const ADMIN_PERMISSIONS: PermissionKey[] = [
  ...OWNER_PERMISSIONS,
  'screen.admin',
  'config.stationDetails',
  'config.fuelProducts',
  'config.lubricantsCatalog',
  'config.dispensersNozzles',
  'config.fuelTanks',
  'config.fuelRates',
  'config.shifts',
  'config.paymentModes',
  'config.expenseCategories',
  'config.generalSettings',
  'config.guides',
  'config.rolesPermissions',
  'staff.manage',
  // STRICT EXCLUSIONS for Admin:
  // - NO screen.superAdmin
  // - NO config.modules (H. Modules)
  // - NO config.reportConfiguration (Report Configuration — 16 Reports)
  // - NO system.errorLog (Super Admin-only System Error Log)
  // - NO referenceLoader.access / referenceLoader.execute
  // - NO staff.assignSuperAdmin
  // - NO edit.sellingRateOverride / edit.protectedMasterFields / edit.lockedRecordOverride
];

const SUPER_ADMIN_PERMISSIONS: PermissionKey[] = [
  ...ADMIN_PERMISSIONS,
  'screen.superAdmin',
  'config.modules',
  'config.reportConfiguration',
  'system.errorLog',
  'staff.assignSuperAdmin',
  'referenceLoader.access',
  'referenceLoader.execute',
  'edit.sellingRateOverride',
  'edit.protectedMasterFields',
  'edit.lockedRecordOverride',
  'edit.approvedExpenses',
  'delete.approvedRecords',
];

export const ROLE_PERMISSION_MATRIX: Record<UserRole, ReadonlySet<PermissionKey>> = {
  shift_operator: new Set(SHIFT_OPERATOR_PERMISSIONS),
  supervisor_manager: new Set(SUPERVISOR_MANAGER_PERMISSIONS),
  owner: new Set(OWNER_PERMISSIONS),
  admin: new Set(ADMIN_PERMISSIONS),
  super_admin: new Set(SUPER_ADMIN_PERMISSIONS),
};

/**
 * Safely normalizes legacy or persisted role names into one of the 5 authoritative roles.
 * Legacy 'operator' maps to 'shift_operator' without mutating historical records.
 */
export function normalizeRole(rawRole?: string | null): UserRole {
  if (!rawRole) return 'shift_operator';
  const cleaned = rawRole.trim().toLowerCase();
  if (cleaned === 'super_admin' || cleaned === 'superadmin') return 'super_admin';
  if (cleaned === 'admin') return 'admin';
  if (cleaned === 'owner') return 'owner';
  if (cleaned === 'supervisor_manager' || cleaned === 'supervisor' || cleaned === 'manager') {
    return 'supervisor_manager';
  }
  return 'shift_operator';
}

export function resolveEffectiveRole(
  fbUser: User | null,
  profile: UserProfile | null
): UserRole {
  if (!fbUser || !fbUser.emailVerified) return 'shift_operator';
  if (fbUser.email?.toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase()) {
    return 'super_admin';
  }
  if (!profile || !profile.active) return 'shift_operator';
  return normalizeRole(profile.role);
}

export function hasPermission(role: UserRole, permission: PermissionKey): boolean {
  return ROLE_PERMISSION_MATRIX[role]?.has(permission) ?? false;
}

export const SUPER_ADMIN_ONLY_TABS: readonly AdminTabId[] = [
  'modules',
  'reportConfig',
  'errorLog',
  'referenceLoader',
] as const;

export const ADMIN_TOGGLEABLE_TABS: Array<{ id: AdminTabId; label: string; description: string }> = [
  { id: 'station', label: 'A. Station Details', description: 'Station name, HPCL dealer code, address, contact details' },
  { id: 'products', label: 'B. Fuel Products', description: 'MS (Petrol) & HSD (Diesel) product master' },
  { id: 'lubricantsCatalog', label: 'Lubricants Catalog', description: 'Packed lubricant SKUs (HP SKUTEX, Koolgard, Racer 4T, 2T)' },
  { id: 'dispensers', label: 'C. Dispensers & Nozzles', description: 'Dispenser islands, nozzles, linked tanks, meter capacity' },
  { id: 'tanks', label: 'Fuel Tanks', description: 'Underground tank capacity master & opening stock' },
  { id: 'rates', label: 'D. Fuel Rates', description: 'MS & HSD selling rate effective-date history' },
  { id: 'shifts', label: 'E. Shifts', description: 'Morning, Evening, Night shift definitions' },
  { id: 'paymentModes', label: 'F. Payment Modes', description: 'Cash, UPI/Paytm, Card/POS, Credit classifications' },
  { id: 'expenseCategories', label: 'G. Expense Categories', description: 'Station expense categories dropdown master' },
  { id: 'general', label: 'I. General Settings', description: 'Currency, date format, ₹5,000 petty cash float, disclaimers' },
  { id: 'staffAudit', label: 'Staff & Audit Log', description: 'Shared staff directory, role assignments (up to Admin), audit logs' },
  { id: 'rolesPermissions', label: 'Roles & Responsibilities', description: 'Role matrix and responsibility reference' },
  { id: 'productGuide', label: 'Product Guide & Formulas', description: 'Interactive formulas, worked examples, and calculator' },
  { id: 'screenFlow', label: 'Screen Flow & Usage Guide', description: 'Interactive clickable workflow diagram and screen walkthroughs' },
];

export type ModuleMatrixCategory = 'operational' | 'admin_console' | 'super_admin_only';

export interface ModuleRoleMatrixRow {
  key: ConfigurableModuleKey;
  label: string;
  description: string;
  category: ModuleMatrixCategory;
  screenId?: AppScreenId;
  adminTabId?: AdminTabId;
}

export const MODULE_ROLE_MATRIX_ROWS: readonly ModuleRoleMatrixRow[] = [
  // Operational Screens (Left Navigation Bar)
  {
    key: 'screen:dashboard',
    label: 'Dashboard',
    description: 'Executive KPIs, MS/HSD sales overview, tank stock summary & credit dues',
    category: 'operational',
    screenId: 'dashboard',
  },
  {
    key: 'screen:retail',
    label: 'Retail (MS & HSD)',
    description: 'Daily shift nozzle meter readings, testing deductions, approvals & hard-lock',
    category: 'operational',
    screenId: 'retail',
  },
  {
    key: 'screen:tankStock',
    label: 'Tank Stock & Dip',
    description: 'Physical tank dips, 20,000 L tanker receipts, book vs physical stock variance',
    category: 'operational',
    screenId: 'tankStock',
  },
  {
    key: 'screen:collections',
    label: 'Collections (Cash / Digital / Card)',
    description: 'Cash, UPI/Paytm, Card/POS receipts & idempotent UTR bank settlement',
    category: 'operational',
    screenId: 'collections',
  },
  {
    key: 'screen:creditLedger',
    label: 'Credit Ledger',
    description: 'Fleet & corporate credit sales, customer balances & credit payment recovery',
    category: 'operational',
    screenId: 'creditLedger',
  },
  {
    key: 'screen:cashDenominations',
    label: 'Cash Denominations',
    description: 'Physical ₹500–₹1 note & coin tally separate from ₹5,000 Petty Cash float',
    category: 'operational',
    screenId: 'cashDenominations',
  },
  {
    key: 'screen:expenses',
    label: 'Expenses',
    description: 'Station vouchers with Cash Drawer vs Petty Cash vs Bank custody tracking',
    category: 'operational',
    screenId: 'expenses',
  },
  {
    key: 'screen:dailySummary',
    label: 'Daily Summary & Closing',
    description: 'Authoritative expected vs actual cash reconciliation & OPEN → VERIFIED closure',
    category: 'operational',
    screenId: 'dailySummary',
  },
  {
    key: 'screen:lubricants',
    label: 'Lubricants & 2T Machine',
    description: 'Packed lubricant SKU sales/purchases ledger & 2T Machine 1 meter entries',
    category: 'operational',
    screenId: 'lubricants',
  },
  {
    key: 'screen:reports',
    label: 'Reports & Audit (16 Reports)',
    description: 'Period statements, cash difference audit & Excel/PDF/CSV/Print exports',
    category: 'operational',
    screenId: 'reports',
  },

  // Admin Console Modules (Master Data, Settings & Interactive Guides)
  ...ADMIN_TOGGLEABLE_TABS.map(
    (tab): ModuleRoleMatrixRow => ({
      key: `adminTab:${tab.id}`,
      label: tab.label,
      description: tab.description,
      category: 'admin_console',
      adminTabId: tab.id,
    })
  ),

  // Super Admin Exclusive Modules (Permanently locked OFF for all other roles)
  {
    key: 'adminTab:modules',
    label: 'H. Modules (Global Station Switches)',
    description: 'Enable/disable operational modules globally for the entire station',
    category: 'super_admin_only',
    adminTabId: 'modules',
  },
  {
    key: 'adminTab:reportConfig',
    label: 'Report Configuration (16 Reports)',
    description: 'Configure report roles, export formats, approval gates & DRAFT watermarks',
    category: 'super_admin_only',
    adminTabId: 'reportConfig',
  },
  {
    key: 'adminTab:errorLog',
    label: 'System Error Log',
    description: 'Diagnostic error telemetry, root-cause explanations & recommended fixes',
    category: 'super_admin_only',
    adminTabId: 'errorLog',
  },
  {
    key: 'adminTab:referenceLoader',
    label: 'Reference Data Loader (17-Dec-2026)',
    description: 'Idempotent baseline register loader & master initialization controls',
    category: 'super_admin_only',
    adminTabId: 'referenceLoader',
  },
] as const;

export const CONFIGURABLE_ROLES: readonly ConfigurableRole[] = [
  'shift_operator',
  'supervisor_manager',
  'owner',
  'admin',
] as const;

const SUPER_ADMIN_ONLY_MODULE_KEYS = new Set<ConfigurableModuleKey>([
  'adminTab:modules',
  'adminTab:reportConfig',
  'adminTab:errorLog',
  'adminTab:referenceLoader',
]);

export function getDefaultModuleAccessForRole(
  role: UserRole,
  moduleKey: ConfigurableModuleKey
): boolean {
  if (role === 'super_admin') return true;
  if (SUPER_ADMIN_ONLY_MODULE_KEYS.has(moduleKey)) return false;
  if (moduleKey.startsWith('screen:')) return true;
  // Admin Console tabs default ON for Admin, OFF for Shift Operator / Supervisor / Owner
  return role === 'admin';
}

export function isModuleEnabledForRole(
  role: UserRole,
  moduleKey: ConfigurableModuleKey,
  roleModuleAccess?: RoleModuleAccessMap,
  adminTabVisibility?: AdminTabVisibilityMap
): boolean {
  if (role === 'super_admin') return true;
  if (SUPER_ADMIN_ONLY_MODULE_KEYS.has(moduleKey)) return false;

  const explicit = roleModuleAccess?.[role]?.[moduleKey];
  if (typeof explicit === 'boolean') {
    return explicit;
  }

  // Backward compatibility: honor legacy adminTabVisibility for Admin tabs
  if (role === 'admin' && moduleKey.startsWith('adminTab:')) {
    const tabId = moduleKey.slice('adminTab:'.length) as AdminTabId;
    if (adminTabVisibility && typeof adminTabVisibility[tabId] === 'boolean') {
      return adminTabVisibility[tabId] as boolean;
    }
  }

  return getDefaultModuleAccessForRole(role, moduleKey);
}

/**
 * Determines whether `actorRole` is allowed to toggle `moduleKey` for `targetRole` in the Roles x Modules Matrix.
 * - Super Admin: may toggle any non-exclusive module for Shift Operator, Supervisor/Manager, Owner, and Admin.
 * - Admin: may toggle ONLY Shift Operator, Supervisor/Manager, and Owner (never Admin or Super Admin,
 *   never Super Admin-exclusive modules, and never a module Super Admin disabled for Admin).
 * - Other roles: read-only / no access.
 */
export function canActorEditModuleForRole(
  actorRole: UserRole,
  targetRole: UserRole,
  moduleKey: ConfigurableModuleKey,
  roleModuleAccess?: RoleModuleAccessMap,
  adminTabVisibility?: AdminTabVisibilityMap
): boolean {
  if (targetRole === 'super_admin') return false;
  if (SUPER_ADMIN_ONLY_MODULE_KEYS.has(moduleKey)) return false;
  if (actorRole === 'super_admin') return true;
  if (actorRole === 'admin') {
    if (targetRole === 'admin') return false;
    // Admin cannot delegate a module that Super Admin disabled for Admin
    return isModuleEnabledForRole('admin', moduleKey, roleModuleAccess, adminTabVisibility);
  }
  return false;
}

export function extractAdminTabVisibilityFromRoleMatrix(
  roleModuleAccess?: RoleModuleAccessMap,
  fallback?: AdminTabVisibilityMap
): AdminTabVisibilityMap {
  const result: AdminTabVisibilityMap = { ...(fallback || {}) };
  for (const tab of ADMIN_TOGGLEABLE_TABS) {
    const key: ConfigurableModuleKey = `adminTab:${tab.id}`;
    const explicit = roleModuleAccess?.admin?.[key];
    if (typeof explicit === 'boolean') {
      result[tab.id] = explicit;
    } else if (typeof result[tab.id] !== 'boolean') {
      result[tab.id] = true;
    }
  }
  return result;
}

export function canAccessScreen(
  role: UserRole,
  screenId: AppScreenId,
  roleModuleAccess?: RoleModuleAccessMap,
  adminTabVisibility?: AdminTabVisibilityMap
): boolean {
  if (role === 'super_admin') return true;
  if (screenId === 'superAdmin') return false;
  if (screenId === 'admin') {
    // Admin or any role granted at least one Admin Console tab in the Modules x Roles Matrix
    return ADMIN_TOGGLEABLE_TABS.some((tab) =>
      isModuleEnabledForRole(role, `adminTab:${tab.id}`, roleModuleAccess, adminTabVisibility)
    );
  }

  const screenPermMap: Record<Exclude<AppScreenId, 'admin' | 'superAdmin'>, PermissionKey> = {
    dashboard: 'screen.dashboard',
    retail: 'screen.retail',
    tankStock: 'screen.tankStock',
    collections: 'screen.collections',
    creditLedger: 'screen.creditLedger',
    cashDenominations: 'screen.cashDenominations',
    expenses: 'screen.expenses',
    dailySummary: 'screen.dailySummary',
    lubricants: 'screen.lubricants',
    reports: 'screen.reports',
  };
  if (!hasPermission(role, screenPermMap[screenId])) return false;
  return isModuleEnabledForRole(
    role,
    `screen:${screenId}` as ConfigurableModuleKey,
    roleModuleAccess,
    adminTabVisibility
  );
}

export function canAccessAdminTab(
  role: UserRole,
  tabId: AdminTabId,
  adminTabVisibility?: AdminTabVisibilityMap,
  roleModuleAccess?: RoleModuleAccessMap
): boolean {
  if (role === 'super_admin') return true;
  if (tabId === 'modules') return false;
  if (tabId === 'reportConfig') return false;
  if (tabId === 'errorLog') return false;
  if (tabId === 'referenceLoader') return false;
  return isModuleEnabledForRole(role, `adminTab:${tabId}`, roleModuleAccess, adminTabVisibility);
}

export interface DummyTestAccount {
  role: Exclude<UserRole, 'super_admin'>;
  roleLabel: string;
  displayName: string;
  email: string;
  password: string;
  scopeSummary: string;
}

export const DUMMY_TEST_ACCOUNTS: readonly DummyTestAccount[] = [
  {
    role: 'shift_operator',
    roleLabel: 'Shift Operator',
    displayName: 'Ramesh Kumar (Demo Operator)',
    email: 'operator.demo@duraienergyfuels.in',
    password: 'Durai@Op2026!',
    scopeSummary: 'Enters daily Retail MS/HSD readings, Tank Dips, Collections, Credit Slips, Cash Denominations & Expenses as DRAFT → SUBMITTED.',
  },
  {
    role: 'supervisor_manager',
    roleLabel: 'Supervisor / Manager',
    displayName: 'Suresh Babu (Demo Supervisor)',
    email: 'supervisor.demo@duraienergyfuels.in',
    password: 'Durai@Sup2026!',
    scopeSummary: 'Reviews & approves operator entries, returns with reason, settles digital UTRs, approves dips/denominations/expenses, and closes business day.',
  },
  {
    role: 'owner',
    roleLabel: 'Owner',
    displayName: 'Durai Owner (Demo Owner)',
    email: 'owner.demo@duraienergyfuels.in',
    password: 'Durai@Own2026!',
    scopeSummary: 'Audits financial reports & audit logs, marks closed days VERIFIED, authorizes exceptional unlocks, reopens, stock adjustments & reversals.',
  },
  {
    role: 'admin',
    roleLabel: 'Admin',
    displayName: 'Karthik Admin (Demo Admin)',
    email: 'admin.demo@duraienergyfuels.in',
    password: 'Durai@Adm2026!',
    scopeSummary: 'Full operational + Admin console access (synced with Super Admin tab toggles), strictly excluding H. Modules, Report Configuration, Error Log, Reference Loader & Super Admin role.',
  },
] as const;

export interface RoleResponsibilityInfo {
  role: UserRole;
  label: string;
  tagline: string;
  canSeeScreens: string[];
  keyResponsibilities: string[];
  cannotDo: string[];
  realWorldExample: string;
}

export const ROLE_RESPONSIBILITY_GUIDE: readonly RoleResponsibilityInfo[] = [
  {
    role: 'shift_operator',
    label: 'Shift Operator',
    tagline: 'Frontline pump attendant & shift cashier',
    canSeeScreens: ['Dashboard', 'Retail MS & HSD', 'Tank Stock & Dip', 'Collections', 'Credit Ledger', 'Cash Denominations', 'Expenses', 'Lubricants (if enabled)', 'Reports (permitted)'],
    keyResponsibilities: [
      'Enter morning/evening/night MS & HSD nozzle meter readings and testing litres.',
      'Record daily physical tank dips and tanker unloading receipts.',
      'Log cash, UPI/Paytm, Card/POS, and Credit sales collections during the shift.',
      'Count physical ₹500–₹1 notes & coins and log daily station vouchers/expenses.',
      'Save work as DRAFT while shift is active and Submit for Review at handover.',
    ],
    cannotDo: [
      'Cannot approve their own submitted shifts or unlock approved records.',
      'Cannot settle bank UTRs, reverse payments, or close/verify business days.',
      'Cannot change selling rates, master setup, staff roles, or open Admin/Super Admin.',
    ],
    realWorldExample: 'At 2:00 PM shift handover, Ramesh enters N1 closing meter 10,505 L, logs ₹45,000 Cash + ₹6,315 UPI, counts the notes, and clicks Submit for Review.',
  },
  {
    role: 'supervisor_manager',
    label: 'Supervisor / Manager',
    tagline: 'Forecourt shift verifier & daily operations controller',
    canSeeScreens: ['Dashboard', 'Retail MS & HSD', 'Tank Stock & Dip', 'Collections', 'Credit Ledger', 'Cash Denominations', 'Expenses', 'Daily Summary', 'Lubricants (if enabled)', 'Reports & Audit'],
    keyResponsibilities: [
      'Verify operator meter readings, testing litres, and opening meter carryover.',
      'Approve valid shifts (hard-locking them) or Return for Correction with a mandatory reason.',
      'Verify bank statement UTRs and move digital collections PENDING → SETTLED.',
      'Approve tank dips, cash denomination sheets, and expense vouchers.',
      'Reconcile Expected vs Actual Drawer Cash on Daily Summary and mark day CLOSED.',
    ],
    cannotDo: [
      'Cannot approve their own submitted shifts (separation of duties).',
      'Cannot reopen CLOSED/VERIFIED days or delete approved records.',
      'Cannot access Admin/Super Admin configuration, H. Modules, or Reference Loaders.',
    ],
    realWorldExample: 'Suresh checks Ramesh’s submitted shift, verifies the Paytm UTR on the bank portal, marks it SETTLED, approves the cash count, and closes 21-12-2026.',
  },
  {
    role: 'owner',
    label: 'Owner',
    tagline: 'Station proprietor & financial audit authority',
    canSeeScreens: ['Dashboard', 'Retail MS & HSD', 'Tank Stock & Dip', 'Collections', 'Credit Ledger', 'Cash Denominations', 'Expenses', 'Daily Summary', 'Lubricants (if enabled)', 'Reports & Audit'],
    keyResponsibilities: [
      'Audit Daily Summary and all financial/profitability/credit/stock reports.',
      'Inspect Audit Completeness Notices and Cash Reconciliation Difference anomalies.',
      'Mark CLOSED days as VERIFIED for final accounting sign-off.',
      'Authorize exceptional unlocks, day reopens, stock adjustments, and payment/credit/expense reversals with full audit reason.',
    ],
    cannotDo: [
      'Cannot toggle H. Modules or execute 17-12-2026 Reference Data Loaders.',
      'Cannot modify Super Admin-only protected configuration fields or escalate roles.',
    ],
    realWorldExample: 'Owner reviews the December audit notice, sees a ₹300 short cash variance, verifies the explanation, and marks the closed business day VERIFIED.',
  },
  {
    role: 'admin',
    label: 'Admin',
    tagline: 'Operations & staff administrator (governed by Super Admin toggles)',
    canSeeScreens: ['All Operational Screens', 'Admin Panel (every tab enabled by Super Admin)'],
    keyResponsibilities: [
      'Manage the shared Staff Directory (add/edit/deactivate staff and assign roles up to Admin).',
      'Perform full operational entries, approvals, settlements, daily closings, and verifications.',
      'View all permitted Admin panel tabs dynamically controlled by Super Admin.',
      'Review immutable Audit Logs and operational guides.',
    ],
    cannotDo: [
      'Strictly excluded from H. Modules, Report Configuration (16 Reports), System Error Log, and Reference Data Loaders.',
      'Cannot see any Admin tab disabled by Super Admin (e.g., if Fuel Products or Lubricants Catalog are disabled).',
      'Cannot grant, edit, or revoke Super Admin privileges or edit Super Admin-only protected fields.',
    ],
    realWorldExample: 'Karthik adds a new operator "Arun" in the shared Staff Directory (immediately available on Retail dropdowns), but cannot open H. Modules, Report Config, or Error Log.',
  },
  {
    role: 'super_admin',
    label: 'Super Admin',
    tagline: 'Full system governor & master configuration owner',
    canSeeScreens: ['Every Operational Screen', 'Full Super Admin Console (All 18 Tabs)'],
    keyResponsibilities: [
      'Full add/edit/enable/disable/delete control over Station Details, Fuel Products, Lubricants Catalog, Dispensers, Nozzles, Tanks, Fuel Rates, Shifts, Payment Modes, Expense Categories, and General Settings.',
      'Exclusive control over H. Modules, Admin Tab Visibility toggles, Report Configuration (16 Reports), System Error Log, 17-12-2026 Reference Data Loader, and Super Admin role assignments.',
      'Exclusive editability on protected rate/config fields across the application.',
    ],
    cannotDo: [
      'Audit Logs and historical 17-12-2026 baseline records remain append-only and cannot be silently erased.',
    ],
    realWorldExample: 'Selva Kumar disables Fuel Products & Lubricants Catalog for Admin, configures Report #10 to require CLOSED days, inspects any system error in Error Log, and updates MS/HSD rates.',
  },
] as const;

/**
 * Prevents privilege escalation:
 * - Only Super Admin can assign, modify, or revoke the 'super_admin' role.
 * - Admin can assign/manage shift_operator, supervisor_manager, owner, and admin (never super_admin).
 */
export function canAssignRole(actorRole: UserRole, targetRole: UserRole, existingTargetRole?: UserRole): boolean {
  if (!hasPermission(actorRole, 'staff.manage')) return false;
  if (targetRole === 'super_admin' || existingTargetRole === 'super_admin') {
    return hasPermission(actorRole, 'staff.assignSuperAdmin');
  }
  return actorRole === 'super_admin' || actorRole === 'admin';
}

/**
 * Separation of duties:
 * - Shift Operator can NEVER approve records (including their own).
 * - Supervisor/Manager cannot approve their own submitted operational record unless elevated (Owner/Admin/Super Admin).
 */
export function canApproveSubmittedRecord(
  actorRole: UserRole,
  actorUid: string,
  submittedByUid?: string,
  permission: PermissionKey = 'approve.retailShift'
): boolean {
  if (!hasPermission(actorRole, permission)) return false;
  if (actorRole === 'shift_operator') return false;
  if (actorRole === 'supervisor_manager' && submittedByUid && submittedByUid === actorUid) {
    return false;
  }
  return true;
}

/**
 * Enforces "Keep the fields editable for only super admin" consistently across
 * operational rate overrides, protected master/config fields, locked records, and system settings.
 */
export type SuperAdminProtectedField =
  | 'retail_selling_rate'
  | 'lubricant_unit_rate'
  | 'meter_rollover_capacity'
  | 'locked_record_fields'
  | 'station_config_fields'
  | 'report_config_fields'
  | 'baseline_reference_fields'
  | 'module_toggles'
  | 'reference_loader';

export function isSuperAdminEditableOnly(role: UserRole): boolean {
  return role === 'super_admin';
}

export function canEditProtectedField(role: UserRole, _field: SuperAdminProtectedField): boolean {
  return role === 'super_admin';
}

export function getPermissionMatrixRows(): Array<{
  permission: PermissionKey;
  shift_operator: boolean;
  supervisor_manager: boolean;
  owner: boolean;
  admin: boolean;
  super_admin: boolean;
}> {
  const allPerms = Array.from(ROLE_PERMISSION_MATRIX.super_admin);
  return allPerms.map((permission) => ({
    permission,
    shift_operator: ROLE_PERMISSION_MATRIX.shift_operator.has(permission),
    supervisor_manager: ROLE_PERMISSION_MATRIX.supervisor_manager.has(permission),
    owner: ROLE_PERMISSION_MATRIX.owner.has(permission),
    admin: ROLE_PERMISSION_MATRIX.admin.has(permission),
    super_admin: ROLE_PERMISSION_MATRIX.super_admin.has(permission),
  }));
}

// ===========================================================================
// 11. Transaction Guards, State Machines & Atomic Concurrency Engine
// ===========================================================================
export class ConcurrencyConflictError extends Error {
  readonly code = 'CONCURRENCY_CONFLICT';
  readonly expectedVersion: number;
  readonly actualVersion: number;
  constructor(entity: string, expectedVersion: number, actualVersion: number) {
    super(
      `Concurrency conflict on ${entity}: your copy is version ${expectedVersion}, but server version is ${actualVersion}. Reload and review the latest changes before saving.`
    );
    this.name = 'ConcurrencyConflictError';
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export class AuthorizationError extends Error {
  readonly code = 'PERMISSION_DENIED';
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class StateTransitionError extends Error {
  readonly code = 'INVALID_STATE_TRANSITION';
  constructor(message: string) {
    super(message);
    this.name = 'StateTransitionError';
  }
}

export class DuplicateIdempotencyError extends Error {
  readonly code = 'DUPLICATE_OPERATION';
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateIdempotencyError';
  }
}

export function assertRecordVersion(
  entityLabel: string,
  expectedVersion: number | undefined,
  serverVersion: number | undefined
): number {
  const actual = typeof serverVersion === 'number' ? serverVersion : 1;
  if (typeof expectedVersion === 'number' && expectedVersion !== actual) {
    throw new ConcurrencyConflictError(entityLabel, expectedVersion, actual);
  }
  return actual + 1;
}

export function assertRetailTransition(params: {
  currentStatus: RetailStatus | null;
  currentLocked?: boolean;
  targetStatus: RetailStatus;
  actorRole: UserRole;
  actorUid: string;
  createdByUid?: string;
  reason?: string;
  isReturnForCorrection?: boolean;
  isExceptionalUnlock?: boolean;
}): { nextLocked: boolean } {
  const { currentStatus, currentLocked, targetStatus, actorRole, actorUid, createdByUid } = params;
  const locked = currentLocked === true || currentStatus === 'approved';

  // Creation
  if (currentStatus === null) {
    if (targetStatus === 'approved') {
      throw new StateTransitionError('New retail shifts cannot be created directly as APPROVED. Save as DRAFT or SUBMITTED first.');
    }
    if (!hasPermission(actorRole, 'create.retailShift')) {
      throw new AuthorizationError('You do not have permission to create retail shift entries.');
    }
    return { nextLocked: false };
  }

  // Exceptional Unlock from APPROVED -> DRAFT
  if (locked) {
    if (params.isExceptionalUnlock && targetStatus === 'draft') {
      if (!hasPermission(actorRole, 'unlock.approvedRecord')) {
        throw new AuthorizationError('Only authorized Owner or Super Admin can perform an exceptional unlock.');
      }
      if (!params.reason || params.reason.trim().length < 5) {
        throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to unlock an approved shift.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError(
      'This retail shift is APPROVED and hard-locked. Direct edits are rejected; use an authorized unlock or adjustment workflow.'
    );
  }

  if (currentStatus === 'draft') {
    if (targetStatus === 'draft') {
      if (!hasPermission(actorRole, 'edit.draftRecords')) {
        throw new AuthorizationError('Permission denied to edit draft shifts.');
      }
      return { nextLocked: false };
    }
    if (targetStatus === 'submitted') {
      if (!hasPermission(actorRole, 'submit.retailShift')) {
        throw new AuthorizationError('Permission denied to submit shift for review.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError('Draft shifts must be SUBMITTED before they can be APPROVED.');
  }

  if (currentStatus === 'submitted') {
    if (targetStatus === 'approved') {
      if (!canApproveSubmittedRecord(actorRole, actorUid, createdByUid, 'approve.retailShift')) {
        throw new AuthorizationError(
          'Approval denied: Shift Operators cannot approve records, and supervisors cannot self-approve their own submission.'
        );
      }
      return { nextLocked: true };
    }
    if (targetStatus === 'draft' && params.isReturnForCorrection) {
      if (!hasPermission(actorRole, 'return.forCorrection')) {
        throw new AuthorizationError('Only Supervisor/Manager, Owner, Admin, or Super Admin can return a shift for correction.');
      }
      if (!params.reason || params.reason.trim().length < 3) {
        throw new StateTransitionError('A mandatory reason is required when returning a submitted shift for correction.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError(
      'Submitted shifts cannot be directly edited. Return for correction with a reason or approve.'
    );
  }

  throw new StateTransitionError(`Unsupported retail transition: ${String(currentStatus)} -> ${String(targetStatus)}`);
}

export function assertTankDipTransition(params: {
  currentStatus: TankDipStatus | null;
  currentLocked?: boolean;
  targetStatus: TankDipStatus;
  actorRole: UserRole;
  actorUid: string;
  createdByUid?: string;
  reason?: string;
}): { nextLocked: boolean } {
  const locked = params.currentLocked === true || params.currentStatus === 'approved';
  if (locked) {
    throw new StateTransitionError('Approved tank dips are immutable. Create a separate approved Stock Adjustment instead.');
  }
  if (params.currentStatus === null) {
    if (params.targetStatus === 'approved') {
      throw new StateTransitionError('Tank dips must be saved as DRAFT or SUBMITTED before approval.');
    }
    return { nextLocked: false };
  }
  if (params.currentStatus === 'draft') {
    if (params.targetStatus === 'draft' || params.targetStatus === 'submitted') {
      return { nextLocked: false };
    }
    throw new StateTransitionError('Draft tank dips must be SUBMITTED before APPROVED.');
  }
  if (params.currentStatus === 'submitted') {
    if (params.targetStatus === 'approved') {
      if (!canApproveSubmittedRecord(params.actorRole, params.actorUid, params.createdByUid, 'approve.tankDip')) {
        throw new AuthorizationError('Not authorized to approve this tank dip.');
      }
      return { nextLocked: true };
    }
    if (params.targetStatus === 'draft') {
      if (!hasPermission(params.actorRole, 'return.forCorrection') || !params.reason?.trim()) {
        throw new StateTransitionError('Returning a submitted tank dip requires supervisor permission and a mandatory reason.');
      }
      return { nextLocked: false };
    }
  }
  throw new StateTransitionError(`Invalid tank dip transition: ${params.currentStatus} -> ${params.targetStatus}`);
}

export function assertSettlementTransition(params: {
  currentStatus: SettlementStatus;
  targetStatus: SettlementStatus;
  actorRole: UserRole;
  utr?: string;
  reason?: string;
}): void {
  const { currentStatus, targetStatus, actorRole } = params;
  if (currentStatus === 'reversed') {
    throw new StateTransitionError('Reversed payment records are immutable.');
  }
  if (currentStatus === 'settled') {
    if (targetStatus === 'settled') {
      throw new DuplicateIdempotencyError('This payment is already settled and cannot be settled twice.');
    }
    if (targetStatus === 'reversed') {
      if (!hasPermission(actorRole, 'reversal.payment')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can reverse a settled payment.');
      }
      if (!params.reason?.trim()) {
        throw new StateTransitionError('A mandatory reason is required to reverse a payment.');
      }
      return;
    }
    throw new StateTransitionError(`Cannot transition SETTLED payment to ${targetStatus}.`);
  }
  if (currentStatus === 'pending') {
    if (targetStatus === 'submitted') return;
    if (targetStatus === 'settled') {
      if (!hasPermission(actorRole, 'approve.settlement')) {
        throw new AuthorizationError('Settlement requires Supervisor/Manager, Owner, Admin, or Super Admin sign-off.');
      }
      if (!params.utr?.trim()) {
        throw new StateTransitionError('Bank settlement reference / UTR is required to mark a digital payment as SETTLED.');
      }
      return;
    }
    if (targetStatus === 'rejected') {
      if (!hasPermission(actorRole, 'approve.settlement') || !params.reason?.trim()) {
        throw new StateTransitionError('Rejecting a payment requires supervisor authorization and a reason.');
      }
      return;
    }
  }
  if (currentStatus === 'submitted') {
    if (targetStatus === 'settled') {
      if (!hasPermission(actorRole, 'approve.settlement')) {
        throw new AuthorizationError('Settlement requires authorized sign-off.');
      }
      if (!params.utr?.trim()) {
        throw new StateTransitionError('Bank settlement reference / UTR is required.');
      }
      return;
    }
    if (targetStatus === 'rejected' || targetStatus === 'reversed') {
      if (!hasPermission(actorRole, 'approve.settlement') || !params.reason?.trim()) {
        throw new StateTransitionError('Rejecting or reversing a submitted payment requires authorization and reason.');
      }
      return;
    }
  }
  throw new StateTransitionError(`Invalid settlement transition: ${currentStatus} -> ${targetStatus}`);
}

export function assertDenominationTransition(params: {
  currentStatus: DenominationStatus | null;
  currentLocked?: boolean;
  targetStatus: DenominationStatus;
  actorRole: UserRole;
  actorUid: string;
  createdByUid?: string;
  reason?: string;
}): { nextLocked: boolean } {
  const locked = params.currentLocked === true || params.currentStatus === 'approved';
  if (locked) {
    if (params.targetStatus === 'draft' && hasPermission(params.actorRole, 'unlock.approvedRecord') && params.reason?.trim()) {
      return { nextLocked: false };
    }
    throw new StateTransitionError('Approved cash denomination tally is hard-locked.');
  }
  if (params.currentStatus === null) {
    if (params.targetStatus === 'approved') {
      throw new StateTransitionError('Cash tally must be submitted before approval.');
    }
    return { nextLocked: false };
  }
  if (params.currentStatus === 'draft') {
    if (params.targetStatus === 'draft' || params.targetStatus === 'submitted') {
      return { nextLocked: false };
    }
    throw new StateTransitionError('Draft cash tally must be submitted before approval.');
  }
  if (params.currentStatus === 'submitted') {
    if (params.targetStatus === 'approved') {
      if (!canApproveSubmittedRecord(params.actorRole, params.actorUid, params.createdByUid, 'approve.cashDenomination')) {
        throw new AuthorizationError('Not authorized to approve this cash denomination tally.');
      }
      return { nextLocked: true };
    }
    if (params.targetStatus === 'draft') {
      if (!hasPermission(params.actorRole, 'return.forCorrection') || !params.reason?.trim()) {
        throw new StateTransitionError('Returning a submitted cash tally requires supervisor permission and a reason.');
      }
      return { nextLocked: false };
    }
  }
  throw new StateTransitionError(`Invalid denomination transition: ${params.currentStatus} -> ${params.targetStatus}`);
}

export function assertExpenseTransition(params: {
  currentStatus: ExpenseStatus | null;
  targetStatus: ExpenseStatus;
  actorRole: UserRole;
  reason?: string;
  businessDayClosed?: boolean;
}): { nextLocked: boolean } {
  if (params.businessDayClosed && !hasPermission(params.actorRole, 'adjustment.financial')) {
    throw new AuthorizationError(
      'Expenses belonging to CLOSED or VERIFIED business days cannot be modified without Owner/Admin/Super Admin adjustment authorization.'
    );
  }
  const cur = params.currentStatus;
  if (cur === 'approved' || cur === 'locked') {
    if (params.targetStatus === 'reversed') {
      if (!hasPermission(params.actorRole, 'reversal.expense') || !params.reason?.trim()) {
        throw new AuthorizationError('Reversing an approved expense requires Owner/Admin/Super Admin role and a mandatory reason.');
      }
      return { nextLocked: true };
    }
    throw new StateTransitionError('Approved expenses cannot be edited or physically deleted. Create a reversal record instead.');
  }
  if (cur === 'reversed' || cur === 'cancelled') {
    throw new StateTransitionError('Reversed/cancelled expenses are immutable.');
  }
  if (params.targetStatus === 'approved') {
    if (!hasPermission(params.actorRole, 'approve.expense')) {
      throw new AuthorizationError('Only Supervisor/Manager, Owner, Admin, or Super Admin can approve expenses.');
    }
    return { nextLocked: true };
  }
  return { nextLocked: false };
}

export function assertDailyClosingTransition(params: {
  currentStatus: DailyClosingStatus | null;
  targetStatus: DailyClosingStatus;
  actorRole: UserRole;
  reason?: string;
}): { nextLocked: boolean } {
  const cur = params.currentStatus ?? 'open';
  const target = params.targetStatus;

  if (cur === 'closed' || cur === 'verified') {
    if (target === 'verified' && cur === 'closed') {
      if (!hasPermission(params.actorRole, 'approve.dailyVerify')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can verify a closed business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'open') {
      if (!hasPermission(params.actorRole, 'reopen.closedBusinessDay')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can reopen a CLOSED or VERIFIED business day.');
      }
      if (!params.reason || params.reason.trim().length < 5) {
        throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to reopen a closed business day.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError(`Business day is ${cur.toUpperCase()} and protected from direct edits.`);
  }

  if (cur === 'open') {
    if (target === 'open') return { nextLocked: false };
    if (target === 'submitted') {
      if (!hasPermission(params.actorRole, 'submit.dailyClosing')) {
        throw new AuthorizationError('Only Supervisor/Manager or higher can submit a daily closing.');
      }
      return { nextLocked: false };
    }
    if (target === 'closed') {
      if (!hasPermission(params.actorRole, 'approve.dailyClose')) {
        throw new AuthorizationError('Only Supervisor/Manager or higher can close a business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'verified') {
      if (!hasPermission(params.actorRole, 'approve.dailyVerify')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can mark a day as VERIFIED.');
      }
      return { nextLocked: true };
    }
  }

  if (cur === 'submitted') {
    if (target === 'closed') {
      if (!hasPermission(params.actorRole, 'approve.dailyClose')) {
        throw new AuthorizationError('Not authorized to close business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'verified') {
      if (!hasPermission(params.actorRole, 'approve.dailyVerify')) {
        throw new AuthorizationError('Not authorized to verify business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'open') {
      if (!hasPermission(params.actorRole, 'return.forCorrection') || !params.reason?.trim()) {
        throw new StateTransitionError('Returning a submitted closing requires supervisor role and a reason.');
      }
      return { nextLocked: false };
    }
  }

  throw new StateTransitionError(`Invalid business day closing transition: ${cur} -> ${target}`);
}

export function assertStaffRoleMutationAllowed(
  actorRole: UserRole,
  targetRole: UserRole,
  existingTargetRole?: UserRole
): void {
  if (!canAssignRole(actorRole, targetRole, existingTargetRole)) {
    throw new AuthorizationError(
      'Privilege escalation blocked: Admin cannot grant, modify, or revoke the Super Admin role.'
    );
  }
}

/**
 * Deterministic in-memory atomic transaction store used by backend/tests to verify
 * concurrency safety, optimistic locking, and idempotency under parallel requests.
 */
export class AtomicRecordEngine<T extends { recordVersion?: number; idempotencyKey?: string }> {
  private readonly records = new Map<string, T>();
  private readonly idempotencyKeys = new Map<string, string>();
  private readonly locks = new Set<string>();

  get(id: string): T | undefined {
    const val = this.records.get(id);
    return val ? structuredClone(val) : undefined;
  }

  setSeed(id: string, value: T): void {
    this.records.set(id, structuredClone(value));
    if (value.idempotencyKey) {
      this.idempotencyKeys.set(value.idempotencyKey, id);
    }
  }

  async executeAtomic<R>(params: {
    lockKey: string;
    idempotencyKey?: string;
    handler: (
      read: (id: string) => T | undefined,
      write: (id: string, value: T) => void
    ) => R;
  }): Promise<{ result: R; deduplicated: boolean }> {
    // Immediate atomic claim of lockKey (simulates Firestore optimistic transaction conflict)
    if (this.locks.has(params.lockKey)) {
      throw new ConcurrencyConflictError(params.lockKey, -1, -1);
    }
    this.locks.add(params.lockKey);
    try {
      if (params.idempotencyKey && this.idempotencyKeys.has(params.idempotencyKey)) {
        throw new DuplicateIdempotencyError(
          `Duplicate financial mutation blocked for idempotency key: ${params.idempotencyKey}`
        );
      }
      // Yield one microtask so concurrent callers race genuinely on the same lockKey
      await Promise.resolve();

      const stagedWrites = new Map<string, T>();
      const read = (id: string): T | undefined => {
        if (stagedWrites.has(id)) return structuredClone(stagedWrites.get(id)!);
        return this.get(id);
      };
      const write = (id: string, value: T): void => {
        stagedWrites.set(id, structuredClone(value));
      };

      const result = params.handler(read, write);

      // Commit staged writes atomically
      for (const [k, v] of stagedWrites.entries()) {
        this.records.set(k, v);
      }
      if (params.idempotencyKey) {
        this.idempotencyKeys.set(params.idempotencyKey, params.lockKey);
      }
      return { result, deduplicated: false };
    } finally {
      this.locks.delete(params.lockKey);
    }
  }
}
