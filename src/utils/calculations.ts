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
  HistoricalExceptionRecord,
  Lubricant2TMeterReading,
  LubricantProduct,
  LubricantTransaction,
  ModuleConfig,
  PettyCashMovement,
  ReportTypeId,
  RetailNozzleReading,
  RetailTransaction,
  StockAdjustment,
  TankDip,
  TankerReceipt,
} from '../types/models';
import { enumerateDatesInRange, getTodayISO, roundTo } from './formatting';

export const DEFAULT_PETTY_CASH_FLOAT = 5000;
/**
 * Approved historical exception register defaults to empty — no hardcoded magic dates.
 * Stations register acknowledged historical exceptions via StationConfig.approvedHistoricalExceptions.
 */
export const DEFAULT_HISTORICAL_EXCEPTIONS: readonly HistoricalExceptionRecord[] = [] as const;

/** Exact integer paise conversion helpers to eliminate floating-point drift in financial totals */
export function toPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) return 0;
  return Math.round((rupees + Number.EPSILON) * 100);
}

export function fromPaise(paise: number): number {
  if (!Number.isFinite(paise)) return 0;
  return Math.round(paise) / 100;
}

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
  looseCoinsAmount: 0,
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
  /** Physical fuel dispensed through nozzle (Closing - Opening, or rollover-adjusted) */
  grossDispensedLitres: number;
  /** Testing fuel dispensed (deducted from customer billing; reduces tank stock unless explicitly returned to tank) */
  testingLitres: number;
  /** Saleable fuel billed to customers = grossDispensedLitres - testingLitres */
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

  const salesAmount = errors.length === 0 ? fromPaise(Math.round(netLitres * rate * 100)) : 0;
  const grossDispensedLitres = Math.max(0, meterDiff);
  const safeTesting = Number.isFinite(testing) && testing > 0 ? roundTo(testing, 3) : 0;

  return {
    meterDiff: grossDispensedLitres,
    grossDispensedLitres,
    testingLitres: safeTesting,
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

export interface EffectiveRateResolution {
  rate: number;
  source: 'transaction_snapshot' | 'rate_history' | 'active_product_rate' | 'missing_historical_rate';
  effectiveDate?: string;
  rateMissingFlag: boolean;
}

/**
 * Resolves the authoritative fuel selling rate without ever reconstructing historical sales
 * from a mutable current selling rate:
 * 1. Preserves stored transaction snapshot rate when present (> 0).
 * 2. Otherwise looks up the latest FuelRateHistory record with effectiveDate <= businessDate.
 * 3. For historical dates (businessDate < referenceTodayISO) with NO rate history, returns rate = 0
 *    and rateMissingFlag = true so the transaction is flagged for authorized reconciliation.
 * 4. Only allows active product.currentRate for today / active operational day when no history exists.
 */
export function resolveEffectiveRateDetailed(
  productCode: FuelProductCode,
  businessDate: string,
  rateHistory: FuelRateHistory[],
  fallbackCurrentRate: number,
  options?: { storedTransactionRate?: number; referenceTodayISO?: string }
): EffectiveRateResolution {
  if (
    typeof options?.storedTransactionRate === 'number' &&
    Number.isFinite(options.storedTransactionRate) &&
    options.storedTransactionRate > 0
  ) {
    return {
      rate: roundTo(options.storedTransactionRate, 2),
      source: 'transaction_snapshot',
      rateMissingFlag: false,
    };
  }

  const matching = rateHistory
    .filter((r) => r.productCode === productCode && String(r.effectiveDate ?? '') <= businessDate)
    .sort((a, b) => String(b.effectiveDate ?? '').localeCompare(String(a.effectiveDate ?? '')));
  if (matching.length > 0) {
    return {
      rate: roundTo(matching[0].rate, 2),
      source: 'rate_history',
      effectiveDate: matching[0].effectiveDate,
      rateMissingFlag: false,
    };
  }

  const todayISO = options?.referenceTodayISO || getTodayISO();
  if (businessDate < todayISO) {
    return {
      rate: 0,
      source: 'missing_historical_rate',
      rateMissingFlag: true,
    };
  }

  return {
    rate: roundTo(fallbackCurrentRate, 2),
    source: 'active_product_rate',
    rateMissingFlag: false,
  };
}

export function resolveEffectiveRate(
  productCode: FuelProductCode,
  businessDate: string,
  rateHistory: FuelRateHistory[],
  fallbackCurrentRate: number,
  options?: { storedTransactionRate?: number; referenceTodayISO?: string }
): number {
  return resolveEffectiveRateDetailed(
    productCode,
    businessDate,
    rateHistory,
    fallbackCurrentRate,
    options
  ).rate;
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
  /** Physical fuel dispensed reducing tank book stock (Gross dispensed unless testingReturnedToTank === true) */
  meterSalesLitres: number;
  approvedGrossDispensedLitres: number;
  approvedTestingLitres: number;
  approvedNetSalesLitres: number;
  /** Unapproved (draft/submitted) nozzle volume excluded from official book stock */
  draftSalesExcludedLitres: number;
  approvedAdjustmentsLitres: number;
  closingBookStock: number;
  physicalDipLitres: number | null;
  stockVarianceLitres: number | null; // physicalDipLitres - closingBookStock
  abnormalVariance: boolean;
  capacityExceeded: boolean;
  /** Nozzle IDs/numbers lacking explicit tank mapping (never equal-split across multiple tanks) */
  unmappedNozzleIds: string[];
  mappingError: string | null;
}

function getTankReductionLitres(reading: RetailNozzleReading): number {
  const net = Number.isFinite(reading.netLitres) ? reading.netLitres : 0;
  const testing = Number.isFinite(reading.testingQty) ? reading.testingQty : 0;
  if (reading.testingReturnedToTank === true) {
    return net;
  }
  if (typeof reading.grossDispensedLitres === 'number' && Number.isFinite(reading.grossDispensedLitres)) {
    return reading.grossDispensedLitres;
  }
  return roundTo(net + testing, 3);
}

/**
 * Authoritative Stock Formula (Corrections 4, 7, 13 & 14):
 * - Opening Book Stock carries forward strictly from APPROVED prior receipts, APPROVED prior dispensed fuel,
 *   and APPROVED prior stock adjustments. Draft/submitted entries NEVER alter official book stock.
 * - Tank consumption uses explicit tank-to-nozzle mapping (`reading.tankId` or `nozzle.tankId`).
 *   NEVER splits consumption equally across multiple tanks of the same product; flags `mappingError` if ambiguous.
 * - Tank stock reduces by actual physical fuel dispensed (grossDispensedLitres, including testing),
 *   unless reading.testingReturnedToTank === true is explicitly documented.
 * - Tank capacity is read from station-configured tank.capacityLitres (never hardcoded to 20,000 L).
 * - Stock Variance = Physical Dip Stock − Closing Book Stock (dip variance never auto-alters book stock).
 */
export function calculateTankBookAndVariance(params: {
  tank: FuelTank;
  businessDate: string;
  tankerReceipts: TankerReceipt[];
  readings: RetailNozzleReading[];
  stockAdjustments: StockAdjustment[];
  tankDips: TankDip[];
  nozzles?: import('../types/models').Nozzle[];
  allProductTanks?: FuelTank[];
  /** @deprecated Do NOT equal-split across tanks; pass `nozzles` and `allProductTanks` for explicit mapping */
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

  // Explicit Tank-to-Nozzle Mapping (Defect 7: NEVER invent an equal split across multiple tanks)
  const nozzleTankMap = new Map<string, string>();
  for (const n of params.nozzles || []) {
    if (n.tankId && n.tankId.trim()) {
      nozzleTankMap.set(n.id, n.tankId.trim());
    }
  }
  const sameProductTankCount = params.allProductTanks
    ? params.allProductTanks.filter((t) => t.productCode === tank.productCode && t.active !== false).length
    : Math.max(1, params.totalTanksForProduct ?? 1);

  const productReadingsUpToDate = params.readings.filter(
    (r) => r.productCode === tank.productCode && r.businessDate <= businessDate
  );

  const unmappedSet = new Set<string>();
  const mappedReadingsForTank: RetailNozzleReading[] = [];

  for (const r of productReadingsUpToDate) {
    const resolvedTankId = (r.tankId && r.tankId.trim()) || nozzleTankMap.get(r.nozzleId) || '';
    if (resolvedTankId) {
      if (resolvedTankId === tank.id) {
        mappedReadingsForTank.push(r);
      }
    } else if (sameProductTankCount === 1) {
      // Unambiguous single-tank station for this product: safe backward compatibility with legacy readings
      mappedReadingsForTank.push(r);
    } else {
      // Multiple tanks share this product and nozzle has no tankId -> DO NOT equal-split; flag explicit mapping error!
      unmappedSet.add(r.nozzleNumber || r.nozzleId);
    }
  }

  // Also detect any active nozzles of this product missing tankId when multiple tanks exist
  if (sameProductTankCount > 1 && params.nozzles) {
    for (const n of params.nozzles) {
      if (n.productCode === tank.productCode && n.active !== false && !n.tankId?.trim()) {
        unmappedSet.add(n.nozzleNumber || n.id);
      }
    }
  }

  const unmappedNozzleIds = Array.from(unmappedSet);
  const mappingError =
    unmappedNozzleIds.length > 0
      ? `Ambiguous tank-to-nozzle mapping for ${tank.productCode}: configure Tank ID on nozzle(s) ${unmappedNozzleIds.join(', ')}. Equal-split allocation is prohibited.`
      : null;

  // ONLY APPROVED readings reduce official book stock
  const approvedReadingsUpToDate = mappedReadingsForTank.filter(
    (r) => r.status === 'approved' || r.locked === true
  );
  const unapprovedDayReadings = mappedReadingsForTank.filter(
    (r) => r.businessDate === businessDate && r.status !== 'approved' && r.locked !== true
  );

  const priorDispensedLitres = roundTo(
    approvedReadingsUpToDate
      .filter((r) => r.businessDate < businessDate)
      .reduce((acc, r) => acc + getTankReductionLitres(r), 0),
    3
  );
  const dayApprovedReadings = approvedReadingsUpToDate.filter((r) => r.businessDate === businessDate);
  const dayDispensedLitres = roundTo(
    dayApprovedReadings.reduce((acc, r) => acc + getTankReductionLitres(r), 0),
    3
  );
  const approvedGrossDispensedLitres = roundTo(
    dayApprovedReadings.reduce(
      (acc, r) =>
        acc +
        (typeof r.grossDispensedLitres === 'number' && Number.isFinite(r.grossDispensedLitres)
          ? r.grossDispensedLitres
          : roundTo((r.netLitres || 0) + (r.testingQty || 0), 3)),
      0
    ),
    3
  );
  const approvedTestingLitres = roundTo(
    dayApprovedReadings.reduce((acc, r) => acc + (Number.isFinite(r.testingQty) ? r.testingQty : 0), 0),
    3
  );
  const approvedNetSalesLitres = roundTo(
    dayApprovedReadings.reduce((acc, r) => acc + (Number.isFinite(r.netLitres) ? r.netLitres : 0), 0),
    3
  );
  const draftSalesExcludedLitres = roundTo(
    unapprovedDayReadings.reduce((acc, r) => acc + getTankReductionLitres(r), 0),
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
    tank.openingBookStock + priorReceiptsLitres - priorDispensedLitres + priorAdjLitres,
    3
  );
  const closingBookStock = roundTo(
    openingBookStock + dayReceiptsLitres - dayDispensedLitres + dayAdjLitres,
    3
  );

  const dayDip = params.tankDips.find((d) => d.tankId === tank.id && d.businessDate === businessDate) ?? null;
  const physicalDipLitres = dayDip ? roundTo(dayDip.physicalDipLitres, 3) : null;
  const stockVarianceLitres =
    physicalDipLitres !== null ? roundTo(physicalDipLitres - closingBookStock, 3) : null;

  // Abnormal variance threshold derived from station-configured tank capacity (> 0.75% of capacity or > 150 L)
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
    meterSalesLitres: dayDispensedLitres,
    approvedGrossDispensedLitres,
    approvedTestingLitres,
    approvedNetSalesLitres,
    draftSalesExcludedLitres,
    approvedAdjustmentsLitres: dayAdjLitres,
    closingBookStock,
    physicalDipLitres,
    stockVarianceLitres,
    abnormalVariance,
    capacityExceeded,
    unmappedNozzleIds,
    mappingError,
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
  /** Cash/non-fuel receipts recorded separately (mapped to Excel E41 / B40 Receipts) */
  explicitReceiptsTotal: number;
  receivedCollectionsTotal: number; // cash + digital + other (excludes credit receivables)
  overallRecordedTotal: number; // cash + digital + other + credit
  pendingBankSettlementTotal: number;
  submittedBankSettlementTotal: number;
  settledBankTotal: number;
  reversedCount: number;
  byMode: CollectionModeSummary[];
}

export function aggregateCollections(entries: CollectionEntry[]): CollectionsBreakdown {
  let cashPaise = 0;
  let digitalPaise = 0;
  let paytmUpiPaise = 0;
  let cardPaise = 0;
  let otherPaise = 0;
  let creditReceivablesPaise = 0;
  let explicitReceiptsPaise = 0;
  let pendingBankSettlementPaise = 0;
  let submittedBankSettlementPaise = 0;
  let settledBankPaise = 0;
  let reversedCount = 0;

  const modeMap = new Map<string, CollectionModeSummary>();

  for (const e of entries) {
    // Reversed or rejected payments are retained for audit but never counted in active totals
    if (e.status === 'reversed' || e.settlementStatus === 'reversed' || e.settlementStatus === 'rejected') {
      reversedCount += 1;
      continue;
    }

    const amt = Number.isFinite(e.amount) ? fromPaise(toPaise(e.amount)) : 0;
    const amtPaise = toPaise(amt);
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

    existing.totalAmount = fromPaise(toPaise(existing.totalAmount) + amtPaise);
    existing.count += 1;

    if (
      e.collectionPurpose === 'receipt' ||
      e.collectionPurpose === 'credit_recovery' ||
      e.collectionPurpose === 'advance_return'
    ) {
      explicitReceiptsPaise += amtPaise;
    }

    if (channel === 'cash') {
      cashPaise += amtPaise;
    } else if (channel === 'upi' || channel === 'card_pos') {
      digitalPaise += amtPaise;
      if (channel === 'card_pos') {
        cardPaise += amtPaise;
      } else {
        paytmUpiPaise += amtPaise;
      }
      if (e.settlementStatus === 'settled') {
        settledBankPaise += amtPaise;
        existing.settledAmount = fromPaise(toPaise(existing.settledAmount) + amtPaise);
      } else if (e.settlementStatus === 'submitted') {
        submittedBankSettlementPaise += amtPaise;
        existing.submittedSettlementAmount = fromPaise(toPaise(existing.submittedSettlementAmount) + amtPaise);
      } else if (e.settlementStatus === 'pending') {
        pendingBankSettlementPaise += amtPaise;
        existing.pendingSettlementAmount = fromPaise(toPaise(existing.pendingSettlementAmount) + amtPaise);
      }
    } else if (channel === 'credit') {
      creditReceivablesPaise += amtPaise;
    } else {
      otherPaise += amtPaise;
    }

    modeMap.set(key, existing);
  }

  const rCash = fromPaise(cashPaise);
  const rDigital = fromPaise(digitalPaise);
  const rOther = fromPaise(otherPaise);
  const rCredit = fromPaise(creditReceivablesPaise);

  return {
    cashTotal: rCash,
    digitalTotal: rDigital,
    paytmUpiTotal: fromPaise(paytmUpiPaise),
    cardTotal: fromPaise(cardPaise),
    otherTotal: rOther,
    creditReceivablesTotal: rCredit,
    explicitReceiptsTotal: fromPaise(explicitReceiptsPaise),
    receivedCollectionsTotal: fromPaise(cashPaise + digitalPaise + otherPaise),
    overallRecordedTotal: fromPaise(cashPaise + digitalPaise + otherPaise + creditReceivablesPaise),
    pendingBankSettlementTotal: fromPaise(pendingBankSettlementPaise),
    submittedBankSettlementTotal: fromPaise(submittedBankSettlementPaise),
    settledBankTotal: fromPaise(settledBankPaise),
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
    // STRICT STATUS CHECK (Defect 9): Only explicitly 'posted' ledger entries affect balances.
    // Reversed, draft, or arbitrary invalid status strings are strictly ignored.
    if (entry.status !== 'posted') continue;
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

    const amtPaise = toPaise(Number.isFinite(entry.amount) ? entry.amount : 0);
    if (entry.entryType === 'credit_sale') {
      summary.totalCreditSales = fromPaise(toPaise(summary.totalCreditSales) + amtPaise);
      summary.outstandingBalance = fromPaise(toPaise(summary.outstandingBalance) + amtPaise);
    } else if (entry.entryType === 'credit_collection') {
      summary.totalCreditCollections = fromPaise(toPaise(summary.totalCreditCollections) + amtPaise);
      summary.outstandingBalance = fromPaise(toPaise(summary.outstandingBalance) - amtPaise);
    } else if (entry.entryType === 'adjustment') {
      summary.totalAdjustments = fromPaise(toPaise(summary.totalAdjustments) + amtPaise);
      summary.outstandingBalance = fromPaise(toPaise(summary.outstandingBalance) + amtPaise);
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
  notesAndCoinsSubtotal: number;
  looseCoinsAmount: number;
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
  pettyCashFloat = DEFAULT_PETTY_CASH_FLOAT,
  explicitLooseCoinsAmount?: number
): DenominationSummary {
  let notesPaise = 0;
  let totalNotesAndCoins = 0;

  const lines: DenominationLineResult[] = DENOMINATION_SPEC.map((spec) => {
    const rawQty = Number(counts[spec.key] ?? 0);
    const quantity = Number.isFinite(rawQty) && rawQty > 0 ? Math.floor(rawQty) : 0;
    const linePaise = quantity * spec.value * 100;
    notesPaise += linePaise;
    totalNotesAndCoins += quantity;
    return {
      key: spec.key,
      label: spec.label,
      value: spec.value,
      quantity,
      total: fromPaise(linePaise),
    };
  });

  const rawLoose = Number(explicitLooseCoinsAmount ?? counts.looseCoinsAmount ?? 0);
  const looseCoinsPaise = Number.isFinite(rawLoose) && rawLoose > 0 ? toPaise(rawLoose) : 0;
  const physicalPaise = notesPaise + looseCoinsPaise;
  const expectedPaise = toPaise(Number.isFinite(expectedCash) ? expectedCash : 0);
  const diffPaise = physicalPaise - expectedPaise;

  const roundedPhysical = fromPaise(physicalPaise);
  const roundedExpected = fromPaise(expectedPaise);
  const difference = fromPaise(diffPaise);

  let statusLabel: 'Matched' | 'Excess Cash' | 'Short Cash' = 'Matched';
  let reconciliationDisplayLabel: DenominationSummary['reconciliationDisplayLabel'] = 'Matched';
  if (diffPaise > 0) {
    statusLabel = 'Excess Cash';
    reconciliationDisplayLabel = 'Cash Reconciliation Difference (Excess Cash)';
  } else if (diffPaise < 0) {
    statusLabel = 'Short Cash';
    reconciliationDisplayLabel = 'Cash Reconciliation Difference (Short Cash)';
  }

  return {
    lines,
    totalNotesAndCoins,
    notesAndCoinsSubtotal: fromPaise(notesPaise),
    looseCoinsAmount: fromPaise(looseCoinsPaise),
    physicalCashTotal: roundedPhysical,
    expectedCash: roundedExpected,
    pettyCashFloat: fromPaise(toPaise(Math.max(0, pettyCashFloat))),
    difference,
    statusLabel,
    reconciliationDisplayLabel,
  };
}

// ---------------------------------------------------------------------------
// 6. Expenses Aggregation with Custody Source & Advances Separation
// ---------------------------------------------------------------------------
export interface ExpensesBreakdown {
  totalExpenses: number;
  cashExpenses: number; // Cash Drawer deductions ONLY (excludes Petty Cash float & Advances!)
  advancesTotal: number; // Staff/party advances (Excel B32; separated so never double-subtracted)
  pettyCashExpenses: number;
  bankExpenses: number;
  digitalExpenses: number;
  creditExpenses: number;
  reversedCount: number;
  /** Unapproved (draft/submitted/pending) expenses strictly excluded from official totals */
  unapprovedCount: number;
  provisionalTotalExpenses: number;
  provisionalCashExpenses: number;
  provisionalAdvancesTotal: number;
  byCategory: Array<{ categoryName: string; amount: number; count: number }>;
}

export function isApprovedFinancialExpense(e: Pick<ExpenseEntry, 'status' | 'locked'>): boolean {
  if (e.status === 'reversed' || e.status === 'cancelled') return false;
  return e.status === 'approved' || e.status === 'locked' || e.locked === true;
}

export function isApprovedFinancialReading(r: Pick<RetailNozzleReading, 'status' | 'locked'>): boolean {
  return r.status === 'approved' || r.locked === true;
}

export function aggregateExpenses(
  expenses: ExpenseEntry[],
  opts?: { includeUnapproved?: boolean }
): ExpensesBreakdown {
  const includeUnapproved = opts?.includeUnapproved === true;
  let totalExpensesPaise = 0;
  let cashExpensesPaise = 0;
  let advancesPaise = 0;
  let pettyCashExpensesPaise = 0;
  let bankExpensesPaise = 0;
  let digitalExpensesPaise = 0;
  let creditExpensesPaise = 0;
  let reversedCount = 0;
  let unapprovedCount = 0;
  let provisionalTotalExpensesPaise = 0;
  let provisionalCashExpensesPaise = 0;
  let provisionalAdvancesPaise = 0;
  const catMap = new Map<string, { categoryName: string; amountPaise: number; count: number }>();

  for (const e of expenses) {
    if (e.status === 'reversed' || e.status === 'cancelled') {
      reversedCount += 1;
      continue;
    }

    const amtPaise = toPaise(Number.isFinite(e.amount) ? e.amount : 0);
    const isAdv =
      e.isAdvance === true ||
      (e.categoryName || '').trim().toLowerCase() === 'advance' ||
      (e.categoryName || '').trim().toLowerCase() === 'advances' ||
      (e.categoryName || '').trim().toLowerCase() === 'staff advance';
    const isCashDrawer =
      e.custodySource === 'cash_drawer' || (!e.custodySource && e.modeCategory === 'cash');

    const approved = isApprovedFinancialExpense(e);
    if (!approved) {
      unapprovedCount += 1;
      if (isAdv) {
        provisionalAdvancesPaise += amtPaise;
      } else {
        provisionalTotalExpensesPaise += amtPaise;
        if (isCashDrawer) provisionalCashExpensesPaise += amtPaise;
      }
      if (!includeUnapproved) {
        continue;
      }
    }

    if (isAdv) {
      advancesPaise += amtPaise;
    } else {
      totalExpensesPaise += amtPaise;
      if (e.custodySource === 'petty_cash') {
        pettyCashExpensesPaise += amtPaise;
      } else if (e.custodySource === 'bank') {
        bankExpensesPaise += amtPaise;
      } else if (e.custodySource === 'digital') {
        digitalExpensesPaise += amtPaise;
      } else if (e.custodySource === 'cash_drawer') {
        cashExpensesPaise += amtPaise;
      } else {
        if (e.modeCategory === 'cash') cashExpensesPaise += amtPaise;
        else if (e.modeCategory === 'digital') digitalExpensesPaise += amtPaise;
        else creditExpensesPaise += amtPaise;
      }
    }

    const existing = catMap.get(e.categoryName) ?? { categoryName: e.categoryName, amountPaise: 0, count: 0 };
    existing.amountPaise += amtPaise;
    existing.count += 1;
    catMap.set(e.categoryName, existing);
  }

  return {
    totalExpenses: fromPaise(totalExpensesPaise),
    cashExpenses: fromPaise(cashExpensesPaise),
    advancesTotal: fromPaise(advancesPaise),
    pettyCashExpenses: fromPaise(pettyCashExpensesPaise),
    bankExpenses: fromPaise(bankExpensesPaise),
    digitalExpenses: fromPaise(digitalExpensesPaise),
    creditExpenses: fromPaise(creditExpensesPaise),
    reversedCount,
    unapprovedCount,
    provisionalTotalExpenses: fromPaise(provisionalTotalExpensesPaise),
    provisionalCashExpenses: fromPaise(provisionalCashExpensesPaise),
    provisionalAdvancesTotal: fromPaise(provisionalAdvancesPaise),
    byCategory: Array.from(catMap.values())
      .map((c) => ({ categoryName: c.categoryName, amount: fromPaise(c.amountPaise), count: c.count }))
      .sort((a, b) => b.amount - a.amount),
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
  draftQtyExcluded: number;
  closingStock: number;
  salesAmount: number;
  cashSalesAmount: number;
  nonCashSalesAmount: number;
}

export interface LubricantsDaySummary {
  startDate?: string;
  endDate?: string;
  totalSalesAmount: number;
  draftSalesAmountExcluded: number;
  lubesCashAmount: number; // Strictly separated from Retail cash custody
  lubesDigitalAmount: number;
  lubesCreditAmount: number;
  twoTMachineSalesAmount: number;
  twoTMachineCashAmount: number;
  skuLedgers: LubricantSkuLedger[];
}

/**
 * Authoritative Lubricants Formula (Corrections 11, 14 & Defect 15):
 * - Supports single businessDate OR explicit [startDate, endDate] period + optional stationId filtering.
 * - Period Opening Stock = Base Opening Stock + Approved Prior Movements (< periodStart).
 * - Period Closing Stock = Period Opening Stock + Approved Purchases − Approved Sales − Approved Write-offs ± Approved Adjustments (within [periodStart, periodEnd]).
 * - Draft and unapproved records NEVER alter official closing stock or official lubricant revenue.
 */
export function calculateLubricantsSummary(params: {
  products: LubricantProduct[];
  transactions: LubricantTransaction[];
  twoTReadings: Lubricant2TMeterReading[];
  businessDate?: string;
  startDate?: string;
  endDate?: string;
  stationId?: string;
}): LubricantsDaySummary {
  const periodStart = params.startDate ?? params.businessDate;
  const periodEnd = params.endDate ?? params.businessDate;

  const stationTx = params.stationId
    ? params.transactions.filter((t) => t.stationId === params.stationId)
    : params.transactions;
  const station2T = params.stationId
    ? params.twoTReadings.filter((r) => r.stationId === params.stationId)
    : params.twoTReadings;
  const stationProducts = params.stationId
    ? params.products.filter((p) => p.stationId === params.stationId)
    : params.products;

  const inPeriod = (d: string) =>
    (!periodStart || d >= periodStart) && (!periodEnd || d <= periodEnd);
  const beforePeriod = (d: string) => Boolean(periodStart && d < periodStart);

  const periodTx = stationTx.filter((t) => inPeriod(t.businessDate));
  const priorTx = stationTx.filter((t) => beforePeriod(t.businessDate));
  const period2T = station2T.filter((r) => inPeriod(r.businessDate));

  const isApproved = (rec: { status?: string; locked?: boolean }) =>
    rec.status === 'approved' || rec.locked === true;

  const skuLedgers: LubricantSkuLedger[] = stationProducts.map((prod) => {
    const pPriorTx = priorTx.filter((t) => t.productId === prod.id);
    const pPeriodTx = periodTx.filter((t) => t.productId === prod.id);

    let priorNet = 0;
    for (const tx of pPriorTx) {
      if (!isApproved(tx)) continue;
      const q = Number.isFinite(tx.quantity) ? tx.quantity : 0;
      if (tx.entryType === 'purchase') priorNet += q;
      else if (tx.entryType === 'sale') priorNet -= q;
      else if (tx.entryType === 'write_off') priorNet -= q;
      else if (tx.entryType === 'adjustment') priorNet += q;
    }
    const periodOpeningStock = roundTo(prod.openingStock + priorNet, 3);

    let purchasesQty = 0;
    let salesQty = 0;
    let approvedWriteOffsQty = 0;
    let approvedAdjustmentsQty = 0;
    let draftQtyExcluded = 0;
    let salesPaise = 0;
    let cashSalesPaise = 0;
    let nonCashSalesPaise = 0;

    for (const tx of pPeriodTx) {
      const q = Number.isFinite(tx.quantity) ? tx.quantity : 0;
      if (!isApproved(tx)) {
        draftQtyExcluded += q;
        continue;
      }
      if (tx.entryType === 'purchase') purchasesQty += q;
      else if (tx.entryType === 'sale') {
        salesQty += q;
        const p = toPaise(tx.totalAmount);
        salesPaise += p;
        if (tx.paymentChannel === 'cash') cashSalesPaise += p;
        else nonCashSalesPaise += p;
      } else if (tx.entryType === 'write_off') approvedWriteOffsQty += q;
      else if (tx.entryType === 'adjustment') approvedAdjustmentsQty += q;
    }

    const closingStock = roundTo(
      periodOpeningStock + purchasesQty - salesQty - approvedWriteOffsQty + approvedAdjustmentsQty,
      3
    );

    return {
      productId: prod.id,
      skuCode: prod.skuCode,
      productName: prod.name,
      packSize: prod.packSize,
      mrp: prod.mrp,
      openingStock: periodOpeningStock,
      purchasesQty: roundTo(purchasesQty, 3),
      salesQty: roundTo(salesQty, 3),
      approvedWriteOffsQty: roundTo(approvedWriteOffsQty, 3),
      approvedAdjustmentsQty: roundTo(approvedAdjustmentsQty, 3),
      draftQtyExcluded: roundTo(draftQtyExcluded, 3),
      closingStock,
      salesAmount: fromPaise(salesPaise),
      cashSalesAmount: fromPaise(cashSalesPaise),
      nonCashSalesAmount: fromPaise(nonCashSalesPaise),
    };
  });

  let lubesCashPaise = 0;
  let lubesDigitalPaise = 0;
  let lubesCreditPaise = 0;
  let draftSalesPaise = 0;
  for (const tx of periodTx) {
    if (tx.entryType !== 'sale') continue;
    const p = toPaise(tx.totalAmount);
    if (!isApproved(tx)) {
      draftSalesPaise += p;
      continue;
    }
    if (tx.paymentChannel === 'cash') lubesCashPaise += p;
    else if (tx.paymentChannel === 'credit') lubesCreditPaise += p;
    else if (tx.paymentChannel === 'upi' || tx.paymentChannel === 'card_pos') lubesDigitalPaise += p;
  }

  let twoTSalesPaise = 0;
  let twoTCashPaise = 0;
  for (const r of period2T) {
    const p = toPaise(r.salesAmount);
    if (!isApproved(r)) {
      draftSalesPaise += p;
      continue;
    }
    twoTSalesPaise += p;
    if (r.paymentChannel === 'cash') twoTCashPaise += p;
    else if (r.paymentChannel === 'credit') lubesCreditPaise += p;
    else lubesDigitalPaise += p;
  }

  const totalLubesCashPaise = lubesCashPaise + twoTCashPaise;
  const totalSalesPaise = totalLubesCashPaise + lubesDigitalPaise + lubesCreditPaise;

  return {
    startDate: periodStart,
    endDate: periodEnd,
    totalSalesAmount: fromPaise(totalSalesPaise),
    draftSalesAmountExcluded: fromPaise(draftSalesPaise),
    lubesCashAmount: fromPaise(totalLubesCashPaise),
    lubesDigitalAmount: fromPaise(lubesDigitalPaise),
    lubesCreditAmount: fromPaise(lubesCreditPaise),
    twoTMachineSalesAmount: fromPaise(twoTSalesPaise),
    twoTMachineCashAmount: fromPaise(twoTCashPaise),
    skuLedgers,
  };
}

// ---------------------------------------------------------------------------
// 7B. Petty Cash Movement & Replenishment Ledger (Correction 15)
// ---------------------------------------------------------------------------
export interface PettyCashLedgerSummary {
  openingFloat: number;
  approvedReplenishments: number;
  pettyCashExpenses: number;
  approvedReturnsToDrawer: number;
  approvedAdjustments: number;
  closingBalance: number;
}

/**
 * Closing Petty Cash = Opening Float + Approved Replenishments − Petty Cash Expenses − Approved Returns ± Approved Adjustments
 */
export function calculatePettyCashLedger(params: {
  openingFloat: number;
  pettyCashExpenses: number;
  movements?: PettyCashMovement[];
  businessDate?: string;
}): PettyCashLedgerSummary {
  const openPaise = toPaise(Math.max(0, params.openingFloat));
  const expPaise = toPaise(Math.max(0, params.pettyCashExpenses));
  let replPaise = 0;
  let returnPaise = 0;
  let adjPaise = 0;

  for (const m of params.movements || []) {
    if (m.status !== 'approved') continue;
    if (params.businessDate && m.businessDate > params.businessDate) continue;
    const p = toPaise(Math.abs(Number.isFinite(m.amount) ? m.amount : 0));
    if (m.movementType === 'replenishment') replPaise += p;
    else if (m.movementType === 'return_to_drawer') returnPaise += p;
    else if (m.movementType === 'adjustment') adjPaise += toPaise(m.amount);
  }

  const closingPaise = openPaise + replPaise - expPaise - returnPaise + adjPaise;
  return {
    openingFloat: fromPaise(openPaise),
    approvedReplenishments: fromPaise(replPaise),
    pettyCashExpenses: fromPaise(expPaise),
    approvedReturnsToDrawer: fromPaise(returnPaise),
    approvedAdjustments: fromPaise(adjPaise),
    closingBalance: fromPaise(closingPaise),
  };
}

// ---------------------------------------------------------------------------
// 8. Authoritative Daily Financial Reconciliation Service (Excel E42 Aligned)
// ---------------------------------------------------------------------------
export interface CustodyBalances {
  cashDrawerExpected: number;
  pettyCashFloatOpening: number;
  pettyCashReplenishments: number;
  pettyCashReturnsToDrawer: number;
  pettyCashExpenses: number;
  pettyCashFloatRemaining: number;
  lubricantsCashSeparate: number; // Strictly separate from Retail cash drawer
  digitalUpiCollections: number;
  cardPosCollections: number;
  creditSalesIssued: number;
  creditCollectionsReceived: number;
  receiptsTotal: number;
  advancesTotal: number;
}

export interface ProvisionalDayTotals {
  hasProvisionalRecords: boolean;
  unapprovedReadingCount: number;
  unapprovedExpenseCount: number;
  retail: RetailTotals;
  expenses: ExpensesBreakdown;
  expectedCashInHand: number;
}

export function getStationTodayISO(timeZone = 'Asia/Kolkata', now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    // Fallback to IST (UTC+05:30)
    const istMs = now.getTime() + 330 * 60 * 1000;
    return new Date(istMs).toISOString().slice(0, 10);
  }
}

export interface ConsolidatedDailySummary {
  businessDate: string;
  /** Authoritative APPROVED-ONLY retail totals (draft/submitted excluded) */
  retail: RetailTotals;
  collections: CollectionsBreakdown;
  /** Authoritative APPROVED-ONLY expense totals (draft/submitted excluded) */
  expenses: ExpensesBreakdown;
  /** Separate provisional figures including draft/submitted records for live operator visibility */
  provisional: ProvisionalDayTotals;
  pettyCashLedger: PettyCashLedgerSummary;
  lubricantsCash: number;
  lubricantsSales: number;
  creditCollectionsReceived: number;
  receiptsTotal: number;
  advancesTotal: number;
  custody: CustodyBalances;
  /**
   * Authoritative Workbook E42 Expected Cash (APPROVED-ONLY sources):
   * Expected Cash = Fuel Sales + Receipts − Digital Collections (UPI + Card/POS) − Advances − Credit Sales − Cash Drawer Expenses
   * (Falls back to Cash Collections − Cash Drawer Expenses only when Fuel Sales = 0 on a cash-only day.)
   */
  expectedCashInHand: number;
  expectedCashFormulaBreakdown: {
    fuelSales: number;
    receipts: number;
    digitalCollections: number;
    advances: number;
    creditSales: number;
    cashExpenses: number;
    manualCashCollectionsRecorded: number;
    formulaUsed: 'workbook_e42' | 'cash_collections_fallback';
  };
  actualPhysicalCash: number;
  hasDenominationRecord: boolean;
  denominationApproved: boolean;
  cashDifference: number; // actualPhysicalCash - expectedCashInHand (Excel E43 = F38 - E42)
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
  approvedExceptionNote?: string;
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
  pettyCashMovements?: PettyCashMovement[];
  pettyCashFloat?: number;
  approvedHistoricalExceptions?: HistoricalExceptionRecord[];
}): ConsolidatedDailySummary {
  // DEFECT 1 FIX: Official financial totals MUST use APPROVED records ONLY.
  // Draft/submitted records are aggregated separately in `provisional` so they never contaminate official totals.
  const approvedReadings = params.readings.filter((r) => isApprovedFinancialReading(r));
  const unapprovedReadings = params.readings.filter((r) => !isApprovedFinancialReading(r));

  const retail = aggregateRetailReadings(approvedReadings);
  const provisionalRetail = aggregateRetailReadings(params.readings);
  const collections = aggregateCollections(params.collections);
  const expenses = aggregateExpenses(params.expenses, { includeUnapproved: false });
  const provisionalExpenses = aggregateExpenses(params.expenses, { includeUnapproved: true });

  const pettyCashLedger = calculatePettyCashLedger({
    openingFloat: params.pettyCashFloat ?? DEFAULT_PETTY_CASH_FLOAT,
    pettyCashExpenses: expenses.pettyCashExpenses,
    movements: params.pettyCashMovements,
    businessDate: params.businessDate,
  });

  // Separate Lubricants cash calculation (never merged silently into Retail cash custody)
  const lubesSummary = calculateLubricantsSummary({
    products: [],
    transactions: params.lubricantTransactions || [],
    twoTReadings: params.lubricant2TReadings || [],
    businessDate: params.businessDate,
  });

  // STRICT STATUS CHECK (Defect 9): Only explicitly 'posted' credit ledger entries affect official balances
  const dayCreditLedger = (params.creditLedger || []).filter(
    (e) => e.businessDate === params.businessDate && e.status === 'posted'
  );
  const creditCollectionsPaise = dayCreditLedger
    .filter((e) => e.entryType === 'credit_collection')
    .reduce((acc, e) => acc + toPaise(e.amount), 0);
  const creditCollectionsReceived = fromPaise(creditCollectionsPaise);

  const creditLedgerSalesPaise = dayCreditLedger
    .filter((e) => e.entryType === 'credit_sale')
    .reduce((acc, e) => acc + toPaise(e.amount), 0);

  // Authoritative credit sales: use creditLedger sales if posted for the day, else credit collection entries (no double subtraction)
  const creditSalesPaise =
    creditLedgerSalesPaise > 0
      ? creditLedgerSalesPaise
      : toPaise(collections.creditReceivablesTotal);
  const creditSalesEffective = fromPaise(creditSalesPaise);

  // Receipts (Excel E41 / B40): credit recoveries + explicit cash receipts (avoiding double counting)
  const receiptsPaise =
    creditCollectionsPaise > 0
      ? creditCollectionsPaise
      : toPaise(collections.explicitReceiptsTotal);
  const receiptsTotal = fromPaise(receiptsPaise);

  const advancesPaise = toPaise(expenses.advancesTotal);
  const advancesTotal = fromPaise(advancesPaise);
  const digitalPaise = toPaise(collections.digitalTotal);
  const cashExpensesPaise = toPaise(expenses.cashExpenses);
  const fuelSalesPaise = toPaise(retail.totalAmount);

  // Authoritative Workbook E42 Formula (APPROVED-ONLY sources):
  // Expected Cash = Fuel Sales + Receipts − Digital Collections − Advances − Credit Sales − Cash Expenses
  // (Only fall back to Cash Collections − Cash Expenses when no approved fuel nozzle sales exist on the day.)
  const useWorkbookFormula = fuelSalesPaise > 0;
  const expectedCashPaise = useWorkbookFormula
    ? fuelSalesPaise + receiptsPaise - digitalPaise - advancesPaise - creditSalesPaise - cashExpensesPaise
    : toPaise(collections.cashTotal) - cashExpensesPaise;
  const expectedCashInHand = fromPaise(expectedCashPaise);

  // Separate provisional expected cash (including pending drafts/submissions) for operator live preview only
  const provFuelPaise = toPaise(provisionalRetail.totalAmount);
  const provAdvPaise = toPaise(provisionalExpenses.advancesTotal);
  const provCashExpPaise = toPaise(provisionalExpenses.cashExpenses);
  const provisionalExpectedCashPaise =
    provFuelPaise > 0
      ? provFuelPaise + receiptsPaise - digitalPaise - provAdvPaise - creditSalesPaise - provCashExpPaise
      : toPaise(collections.cashTotal) - provCashExpPaise;

  const hasDenominationRecord = params.denomination !== null;
  const denominationApproved = Boolean(
    params.denomination && (params.denomination.status === 'approved' || params.denomination.locked === true)
  );
  const actualPhysicalPaise = params.denomination ? toPaise(params.denomination.physicalCashTotal) : 0;
  const actualPhysicalCash = fromPaise(actualPhysicalPaise);
  const cashDiffPaise = hasDenominationRecord ? actualPhysicalPaise - expectedCashPaise : 0;
  const cashDifference = fromPaise(cashDiffPaise);
  const salesVsAccountedDifference = fromPaise(
    fuelSalesPaise - toPaise(collections.overallRecordedTotal)
  );

  let cashDifferenceLabel: ConsolidatedDailySummary['cashDifferenceLabel'] = 'Pending Cash Count';
  if (hasDenominationRecord) {
    if (cashDiffPaise < 0) {
      cashDifferenceLabel = 'Cash Reconciliation Difference (Short Cash)';
    } else if (cashDiffPaise > 0) {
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
    } else if (Math.abs(cashDiffPaise) === 0) {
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

  const matchedException = (params.approvedHistoricalExceptions || []).find(
    (ex) => ex.businessDate === params.businessDate && ex.category === 'cash_diff'
  );

  return {
    businessDate: params.businessDate,
    retail,
    collections,
    expenses,
    provisional: {
      hasProvisionalRecords: unapprovedReadings.length > 0 || expenses.unapprovedCount > 0,
      unapprovedReadingCount: unapprovedReadings.length,
      unapprovedExpenseCount: expenses.unapprovedCount,
      retail: provisionalRetail,
      expenses: provisionalExpenses,
      expectedCashInHand: fromPaise(provisionalExpectedCashPaise),
    },
    pettyCashLedger,
    lubricantsCash: lubesSummary.lubesCashAmount,
    lubricantsSales: lubesSummary.totalSalesAmount,
    creditCollectionsReceived,
    receiptsTotal,
    advancesTotal,
    custody: {
      cashDrawerExpected: expectedCashInHand,
      pettyCashFloatOpening: pettyCashLedger.openingFloat,
      pettyCashReplenishments: pettyCashLedger.approvedReplenishments,
      pettyCashReturnsToDrawer: pettyCashLedger.approvedReturnsToDrawer,
      pettyCashExpenses: pettyCashLedger.pettyCashExpenses,
      pettyCashFloatRemaining: pettyCashLedger.closingBalance,
      lubricantsCashSeparate: lubesSummary.lubesCashAmount,
      digitalUpiCollections: collections.paytmUpiTotal,
      cardPosCollections: collections.cardTotal,
      creditSalesIssued: creditSalesEffective,
      creditCollectionsReceived,
      receiptsTotal,
      advancesTotal,
    },
    expectedCashInHand,
    expectedCashFormulaBreakdown: {
      fuelSales: retail.totalAmount,
      receipts: receiptsTotal,
      digitalCollections: collections.digitalTotal,
      advances: advancesTotal,
      creditSales: creditSalesEffective,
      cashExpenses: expenses.cashExpenses,
      manualCashCollectionsRecorded: collections.cashTotal,
      formulaUsed: useWorkbookFormula ? 'workbook_e42' : 'cash_collections_fallback',
    },
    actualPhysicalCash,
    hasDenominationRecord,
    denominationApproved,
    cashDifference,
    cashDifferenceLabel,
    salesVsAccountedDifference,
    reconciliationLabel,
    closingStatus: params.closing?.status ?? 'open',
    shiftCount: params.transactions.length,
    unapprovedShiftCount,
    unsettledDigitalCount,
    approvedExceptionNote: matchedException?.note,
    isHistoricalAnomalyDate: Boolean(matchedException),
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
  completeness: 'complete' | 'incomplete' | 'missing' | 'non_operating';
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
  nonOperatingDays: number;
  nonOperatingDates: string[];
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
  creditLedger?: CreditLedgerEntry[];
  tankDips?: TankDip[];
  lubricantTransactions?: LubricantTransaction[];
  lubricant2TReadings?: Lubricant2TMeterReading[];
  pettyCashMovements?: PettyCashMovement[];
  nonOperatingDates?: string[];
  approvedHistoricalExceptions?: HistoricalExceptionRecord[];
}): PeriodAuditReport {
  const allDates = enumerateDatesInRange(params.startDate, params.endDate);
  const nonOperatingSet = new Set(params.nonOperatingDates || []);
  const dayRows: DayWiseReportRow[] = [];
  const missingDates: string[] = [];
  const nonOperatingDatesFound: string[] = [];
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
  let nonOperatingDays = 0;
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
      creditLedger: params.creditLedger,
      lubricantTransactions: params.lubricantTransactions,
      lubricant2TReadings: params.lubricant2TReadings,
      pettyCashMovements: params.pettyCashMovements,
      approvedHistoricalExceptions: params.approvedHistoricalExceptions,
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
    let completeness: 'complete' | 'incomplete' | 'missing' | 'non_operating' = 'complete';

    if (!hasAnyActivity) {
      if (nonOperatingSet.has(date)) {
        completeness = 'non_operating';
        nonOperatingDays += 1;
        nonOperatingDatesFound.push(date);
        missingNotes.push('Configured non-operating day (holiday / planned closure)');
      } else {
        completeness = 'missing';
        missingDates.push(date);
        missingNotes.push('Missing business records (no operational data saved)');
      }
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

      // Highlight actual Cash Diff variances (and annotate any date in the station's approved historical exception register)
      if (
        (summary.hasDenominationRecord && Math.abs(summary.cashDifference) >= 0.01) ||
        (dayClosing && Math.abs(dayClosing.cashDifference) >= 0.01)
      ) {
        const diffVal = summary.hasDenominationRecord
          ? summary.cashDifference
          : (dayClosing?.cashDifference ?? 0);
        const actualVal = summary.hasDenominationRecord
          ? summary.actualPhysicalCash
          : (dayClosing?.actualCash ?? 0);
        const fb = summary.expectedCashFormulaBreakdown;
        cashDiffAnomalies.push({
          businessDate: date,
          expectedCash: summary.expectedCashInHand,
          actualCash: actualVal,
          cashDifference: diffVal,
          differenceType: diffVal < 0 ? 'Short Cash' : 'Excess Cash',
          classification: summary.isHistoricalAnomalyDate ? 'historical_flagged' : 'new_operational',
          cashCollections: summary.collections.cashTotal,
          cashExpenses: summary.expenses.cashExpenses,
          sourceDetails:
            fb.formulaUsed === 'workbook_e42'
              ? `Fuel Sales ${fb.fuelSales.toFixed(2)} + Receipts ${fb.receipts.toFixed(2)} − Digital ${fb.digitalCollections.toFixed(2)} − Advances ${fb.advances.toFixed(2)} − Credit ${fb.creditSales.toFixed(2)} − Expenses ${fb.cashExpenses.toFixed(2)} = Expected ${summary.expectedCashInHand.toFixed(2)}; Physical ${actualVal.toFixed(2)}${summary.approvedExceptionNote ? ` · Approved Exception: ${summary.approvedExceptionNote}` : ''}`
              : `Cash Collections ${fb.manualCashCollectionsRecorded.toFixed(2)} − Cash Expenses ${fb.cashExpenses.toFixed(2)} = Expected ${summary.expectedCashInHand.toFixed(2)}; Physical ${actualVal.toFixed(2)}`,
        });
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
      creditSales: summary.expectedCashFormulaBreakdown.creditSales,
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
    nonOperatingDays,
    nonOperatingDates: nonOperatingDatesFound,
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
  | 'config.cloudFunctions' // SUPER ADMIN ONLY — Admin strictly excluded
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
  'system.errorLog',
  'staff.manage',
  'referenceLoader.access',
  'referenceLoader.execute',
  'edit.sellingRateOverride',
  'edit.protectedMasterFields',
  'edit.lockedRecordOverride',
  'edit.approvedExpenses',
  'delete.approvedRecords',
  // STRICT EXCLUSIONS for Admin:
  // - NO config.modules (H. Modules is strictly Super Admin-only)
  // - NO config.reportConfiguration (Report Configuration is strictly Super Admin-only)
  // - NO screen.superAdmin (Admin uses Admin Console)
  // - NO staff.assignSuperAdmin (separate highest-privilege identity security safeguard)
];

const SUPER_ADMIN_PERMISSIONS: PermissionKey[] = [
  ...ADMIN_PERMISSIONS,
  'screen.superAdmin',
  'config.modules',
  'config.cloudFunctions',
  'config.reportConfiguration',
  'staff.assignSuperAdmin',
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
  if (profile && profile.active !== true) return 'shift_operator';
  if (fbUser.email?.trim().toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase()) {
    return 'super_admin';
  }
  if (!profile) return 'shift_operator';
  return normalizeRole(profile.role);
}

export function hasPermission(role: UserRole, permission: PermissionKey): boolean {
  return ROLE_PERMISSION_MATRIX[role]?.has(permission) ?? false;
}

export const SUPER_ADMIN_ONLY_TABS: readonly AdminTabId[] = ['modules', 'reportConfig', 'cloudFunctions'] as const;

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
  { id: 'general', label: 'I. General Settings', description: 'Currency, date format, petty cash float, non-operating days, disclaimers' },
  { id: 'staffAudit', label: 'Staff & Audit Log', description: 'Shared staff directory, role assignments (up to Admin), audit logs' },
  { id: 'rolesPermissions', label: 'Roles & Responsibilities', description: 'Role matrix and responsibility reference' },
  { id: 'errorLog', label: 'System Error Log', description: 'Diagnostic error telemetry, root-cause explanations & recommended fixes' },
  { id: 'productGuide', label: 'Product Guide & Formulas', description: 'Interactive formulas, worked examples, and calculator' },
  { id: 'screenFlow', label: 'Screen Flow & Usage Guide', description: 'Interactive clickable workflow diagram and screen walkthroughs' },
  { id: 'referenceLoader', label: 'Reference Data & Baseline Importer', description: '17.12.2026.xlsx real workbook baseline importer & reconciliation controls' },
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
    description: 'Physical tank dips, station-configured tanker receipts, book vs physical stock variance',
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
    description: 'Physical ₹500–₹1 note counts + loose coins/paise amount separate from Petty Cash float',
    category: 'operational',
    screenId: 'cashDenominations',
  },
  {
    key: 'screen:expenses',
    label: 'Expenses',
    description: 'Station vouchers & advances with Cash Drawer vs Petty Cash vs Bank custody tracking',
    category: 'operational',
    screenId: 'expenses',
  },
  {
    key: 'screen:dailySummary',
    label: 'Daily Summary & Closing',
    description: 'Authoritative Excel E42 cash reconciliation & OPEN → SUBMITTED → CLOSED → VERIFIED closure',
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

  // Admin Console Modules (All 16 non-exclusive modules accessible to Admin & Super Admin)
  ...ADMIN_TOGGLEABLE_TABS.map(
    (tab): ModuleRoleMatrixRow => ({
      key: `adminTab:${tab.id}`,
      label: tab.label,
      description: tab.description,
      category: 'admin_console',
      adminTabId: tab.id,
    })
  ),

  // Super Admin Exclusive Modules (H. Modules and Report Configuration are strictly Super Admin-only)
  {
    key: 'adminTab:modules',
    label: 'H. Modules (Global Station Switches)',
    description: 'Enable/disable operational modules globally for the entire station (Super Admin exclusive)',
    category: 'super_admin_only',
    adminTabId: 'modules',
  },
  {
    key: 'adminTab:reportConfig',
    label: 'Report Configuration (16 Reports)',
    description: 'Configure report roles, export formats, approval gates & DRAFT watermarks (Super Admin exclusive)',
    category: 'super_admin_only',
    adminTabId: 'reportConfig',
  },
  {
    key: 'adminTab:cloudFunctions',
    label: 'Cloud Functions',
    description: 'Enable or disable Firebase Cloud Functions backend mode vs Firestore Security Rules (Super Admin exclusive)',
    category: 'super_admin_only',
    adminTabId: 'cloudFunctions',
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
  'adminTab:cloudFunctions',
]);

/**
 * Resolves whether Firebase Cloud Functions execution mode is enabled for a station.
 * - Explicit boolean in stationConfig always wins.
 * - When unset: defaults to `false` (Option A — Firestore Security Rules mode) in live/published
 *   environments so Google AI Studio Spark projects work immediately with zero billing setup,
 *   and `true` inside local Firebase Emulators where Cloud Functions are running.
 */
export function resolveCloudFunctionsEnabled(
  config?: { cloudFunctionsEnabled?: boolean } | null,
  isEmulator = false
): boolean {
  if (typeof config?.cloudFunctionsEnabled === 'boolean') {
    return config.cloudFunctionsEnabled;
  }
  return Boolean(isEmulator);
}

export const ALL_STATION_MODULE_KEYS: readonly (keyof ModuleConfig)[] = [
  'dashboard',
  'retail',
  'tankStock',
  'collections',
  'creditLedger',
  'cashDenominations',
  'expenses',
  'dailySummary',
  'reports',
  'lubricants',
] as const;

export const FAIL_CLOSED_MODULE_CONFIG: ModuleConfig = {
  dashboard: false,
  retail: false,
  tankStock: false,
  collections: false,
  creditLedger: false,
  cashDenominations: false,
  expenses: false,
  dailySummary: false,
  reports: false,
  lubricants: false,
};

/**
 * Fail-closed station module hydration:
 * Every module flag MUST be explicitly `=== true` to be considered enabled.
 * Missing, undefined, null, or false flags ALWAYS resolve to `false`.
 */
export function resolveStationModulesFailClosed(
  rawModules?: Partial<ModuleConfig> | null
): ModuleConfig {
  if (!rawModules || typeof rawModules !== 'object') {
    return { ...FAIL_CLOSED_MODULE_CONFIG };
  }
  return {
    dashboard: rawModules.dashboard === true,
    retail: rawModules.retail === true,
    tankStock: rawModules.tankStock === true,
    collections: rawModules.collections === true,
    creditLedger: rawModules.creditLedger === true,
    cashDenominations: rawModules.cashDenominations === true,
    expenses: rawModules.expenses === true,
    dailySummary: rawModules.dailySummary === true,
    reports: rawModules.reports === true,
    lubricants: rawModules.lubricants === true,
  };
}

/**
 * Fail-closed check for a single station module toggle.
 */
export function isStationModuleEnabled(
  modules: Partial<ModuleConfig> | null | undefined,
  moduleKey: keyof ModuleConfig
): boolean {
  return Boolean(modules && modules[moduleKey] === true);
}

/**
 * Maps operational reports to their backing station module so disabled modules
 * fail-closed hide corresponding reports in ReportsScreen.
 */
export const REPORT_TO_STATION_MODULE_MAP: Partial<Record<ReportTypeId, keyof ModuleConfig>> = {
  daily_sales: 'retail',
  monthly_ms: 'retail',
  monthly_hsd: 'retail',
  combined_fuel: 'retail',
  day_wise_register: 'retail',
  nozzle_wise_register: 'retail',
  payment_mode_collections: 'collections',
  cash_denomination: 'cashDenominations',
  expense_register: 'expenses',
  daily_closing_reconciliation: 'dailySummary',
  tank_stock_dip_reconciliation: 'tankStock',
  tanker_receipt_register: 'tankStock',
  credit_ledger_statement: 'creditLedger',
  lubricants_stock_sales: 'lubricants',
};

export function isReportAllowedByStationModules(
  reportId: ReportTypeId,
  modules: Partial<ModuleConfig> | null | undefined
): boolean {
  if (!isStationModuleEnabled(modules, 'reports')) return false;
  const requiredModule = REPORT_TO_STATION_MODULE_MAP[reportId];
  if (!requiredModule) return true;
  return isStationModuleEnabled(modules, requiredModule);
}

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
 * - Super Admin & Admin: full parity across all non-exclusive modules for Shift Operator,
 *   Supervisor/Manager, Owner, and Admin — NEVER `super_admin` column and NEVER Super Admin-exclusive
 *   modules (`adminTab:modules`, `adminTab:reportConfig`).
 * - Other roles: read-only / no access.
 */
export function canActorEditModuleForRole(
  actorRole: UserRole,
  targetRole: UserRole,
  moduleKey: ConfigurableModuleKey,
  _roleModuleAccess?: RoleModuleAccessMap,
  _adminTabVisibility?: AdminTabVisibilityMap
): boolean {
  if (targetRole === 'super_admin') return false;
  if (SUPER_ADMIN_ONLY_MODULE_KEYS.has(moduleKey)) return false;
  if (actorRole === 'super_admin' || actorRole === 'admin') return true;
  return false;
}

export function extractAdminTabVisibilityFromRoleMatrix(
  roleModuleAccess?: RoleModuleAccessMap,
  fallback?: AdminTabVisibilityMap
): AdminTabVisibilityMap {
  const result: AdminTabVisibilityMap = {};
  for (const tab of ADMIN_TOGGLEABLE_TABS) {
    const key: ConfigurableModuleKey = `adminTab:${tab.id}`;
    const explicit = roleModuleAccess?.admin?.[key];
    if (typeof explicit === 'boolean') {
      result[tab.id] = explicit;
    } else if (fallback && typeof fallback[tab.id] === 'boolean') {
      result[tab.id] = fallback[tab.id] as boolean;
    } else {
      result[tab.id] = true;
    }
  }
  return result;
}

export function canAccessScreen(
  role: UserRole,
  screenId: AppScreenId,
  roleModuleAccess?: RoleModuleAccessMap,
  adminTabVisibility?: AdminTabVisibilityMap,
  stationModules?: Partial<ModuleConfig> | null
): boolean {
  if (screenId === 'superAdmin') return role === 'super_admin';
  if (screenId === 'admin') {
    if (role === 'super_admin') return true;
    // Admin or any role granted at least one Admin Console tab in the Modules x Roles Matrix
    return ADMIN_TOGGLEABLE_TABS.some((tab) =>
      isModuleEnabledForRole(role, `adminTab:${tab.id}`, roleModuleAccess, adminTabVisibility)
    );
  }

  // Fail-closed global station module enforcement: when stationModules is provided,
  // a disabled or missing module flag hides the screen completely.
  if (stationModules !== undefined) {
    if (!isStationModuleEnabled(stationModules, screenId)) {
      return false;
    }
  }

  if (role === 'super_admin') return true;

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
  // H. Modules and Report Configuration are strictly Super Admin-only
  if (SUPER_ADMIN_ONLY_TABS.includes(tabId)) return false;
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
    scopeSummary: 'Full Super Admin functional parity — including Master Data, Report Configuration (16 Reports), Error Log, Reference Data Loader, Roles & Permissions, and Shared Staff — excluding ONLY H. Modules and Super Admin identity creation/promotion.',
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
      'Count physical ₹500–₹1 notes & coins (including paise loose coins) and log daily station vouchers/expenses.',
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
      'Reconcile Expected vs Actual Drawer Cash on Daily Summary and close submitted business days.',
    ],
    cannotDo: [
      'Cannot approve their own submitted shifts (separation of duties).',
      'Cannot reopen CLOSED/VERIFIED days or delete approved records.',
      'Cannot access Admin/Super Admin configuration, H. Modules, or Reference Loaders.',
    ],
    realWorldExample: 'Suresh checks Ramesh’s submitted shift, verifies the Paytm UTR on the bank portal, marks it SETTLED, approves the cash count, and closes the submitted business day.',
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
      'Cannot toggle H. Modules or execute Reference Data Loaders.',
      'Cannot modify Admin/Super Admin configuration catalogs or escalate roles.',
    ],
    realWorldExample: 'Owner reviews the period audit notice, checks an approved exception variance, and marks the closed business day VERIFIED.',
  },
  {
    role: 'admin',
    label: 'Admin',
    tagline: 'Full station administrator (identical to Super Admin except H. Modules)',
    canSeeScreens: ['All Operational Screens', 'Full Admin Console (All Administrative Tabs except H. Modules)'],
    keyResponsibilities: [
      'Full add/edit/enable/disable/delete control over Station Details, Fuel Products, Lubricants Catalog, Dispensers, Nozzles, Tanks, Fuel Rates, Shifts, Payment Modes, Expense Categories, and General Settings.',
      'Manage Report Configuration (16 Reports), System Error Log, Reference Data Loader, Roles & Permissions Matrix, and Shared Staff Directory (roles up to Admin).',
      'Perform full operational entries, approvals, settlements, daily closings, verifications, unlocks, and reversals.',
    ],
    cannotDo: [
      'Strictly excluded from H. Modules (Super Admin exclusive feature-flag control).',
      'Cannot create, promote, modify, or impersonate a Super Admin identity (separate Super Admin identity safeguard).',
    ],
    realWorldExample: 'Karthik updates MS fuel rates, configures Report #10 approval requirements, inspects Error Log, and manages staff roles up to Admin — while H. Modules and Super Admin accounts remain exclusively protected.',
  },
  {
    role: 'super_admin',
    label: 'Super Admin',
    tagline: 'Full system governor, H. Modules owner & identity bootstrap authority',
    canSeeScreens: ['Every Operational Screen', 'Full Super Admin Console (All Tabs including H. Modules)'],
    keyResponsibilities: [
      'All Admin capabilities plus exclusive control over H. Modules (global module feature flags).',
      'Exclusive authority to create, promote, or revoke Super Admin identities.',
      'Audited emergency single-operator override (requires explicit emergency reason >= 10 characters).',
    ],
    cannotDo: [
      'Audit Logs and historical 17-12-2026 baseline records remain append-only and cannot be silently erased.',
    ],
    realWorldExample: 'Selva Kumar enables or disables the Lubricants module in H. Modules, manages Super Admin identities, and audits system-wide logs.',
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
 * Separation of duties (Correction 12 — Consistent Across UI, Firestore Rules, and Cloud Functions):
 * - Shift Operator can NEVER approve records.
 * - Self-approval is prohibited consistently across ALL roles (Supervisor/Manager, Owner, Admin, AND Super Admin by default).
 * - Super Admin emergency self-approval is permitted ONLY with explicit `allowEmergencySuperAdminSelfApproval = true`
 *   AND (when reason is checked) a mandatory `emergencyReason` >= 10 characters recorded in the audit trail.
 */
export function canApproveSubmittedRecord(
  actorRole: UserRole,
  actorUid: string,
  submittedByUid?: string,
  permission: PermissionKey = 'approve.retailShift',
  allowEmergencySuperAdminSelfApproval = false,
  emergencyReason?: string
): boolean {
  if (!hasPermission(actorRole, permission)) return false;
  if (actorRole === 'shift_operator') return false;
  if (submittedByUid && submittedByUid === actorUid) {
    if (actorRole !== 'super_admin' || !allowEmergencySuperAdminSelfApproval) {
      return false;
    }
    if (emergencyReason !== undefined && emergencyReason.trim().length < 10) {
      return false;
    }
    return true;
  }
  return true;
}

/**
 * Protected field editability:
 * - 'module_toggles' (H. Modules) and 'report_config_fields' (Report Configuration) are strictly Super Admin-only.
 * - All other administrative/master/rate fields are editable by both Super Admin and Admin.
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

export function canEditProtectedField(role: UserRole, field: SuperAdminProtectedField): boolean {
  if (field === 'module_toggles' || field === 'report_config_fields') {
    return role === 'super_admin';
  }
  return role === 'super_admin' || role === 'admin';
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

export class AuthenticationRequiredError extends Error {
  readonly code = 'UNAUTHENTICATED';
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationRequiredError';
  }
}

export class InvalidConfigurationError extends Error {
  readonly code = 'INVALID_ARGUMENT';
  constructor(message: string) {
    super(message);
    this.name = 'InvalidConfigurationError';
  }
}

export class BackendFunctionError extends Error {
  readonly code: string;
  readonly functionName: string;
  readonly originalCode: string;
  constructor(functionName: string, originalCode: string, message: string) {
    super(message);
    this.name = 'BackendFunctionError';
    this.functionName = functionName;
    this.originalCode = originalCode;
    this.code = originalCode || 'functions/internal';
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
        throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to reopen a closed or verified business day.');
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
    // Strictly prohibited: OPEN -> CLOSED or OPEN -> VERIFIED (no lifecycle skipping!)
    throw new StateTransitionError(
      `Invalid business day closing transition: OPEN cannot skip directly to ${target.toUpperCase()}. Submit the business day first (OPEN → SUBMITTED → CLOSED → VERIFIED).`
    );
  }

  if (cur === 'submitted') {
    if (target === 'closed') {
      if (!hasPermission(params.actorRole, 'approve.dailyClose')) {
        throw new AuthorizationError('Not authorized to close business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'open') {
      if (!hasPermission(params.actorRole, 'return.forCorrection') || !params.reason?.trim()) {
        throw new StateTransitionError('Returning a submitted closing requires supervisor role and a reason.');
      }
      return { nextLocked: false };
    }
    // Strictly prohibited: SUBMITTED -> VERIFIED (must be CLOSED first!)
    throw new StateTransitionError(
      `Invalid business day closing transition: SUBMITTED cannot skip directly to ${target.toUpperCase()}. Close the business day first (SUBMITTED → CLOSED → VERIFIED).`
    );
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
