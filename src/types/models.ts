export type FuelProductCode = 'MS' | 'HSD';
export type UserRole = 'super_admin' | 'operator';
export type PaymentModeCategory = 'cash' | 'digital' | 'credit';
export type SettlementStatus = 'na' | 'pending' | 'settled';
export type RetailStatus = 'draft' | 'submitted' | 'approved';
export type RecordLockStatus = 'active' | 'locked';
export type DenominationStatus = 'draft' | 'submitted';
export type DailyClosingStatus = 'open' | 'closed' | 'verified';

export type AppScreenId =
  | 'dashboard'
  | 'retail'
  | 'collections'
  | 'cashDenominations'
  | 'expenses'
  | 'dailySummary'
  | 'reports'
  | 'superAdmin';

export interface ModuleConfig {
  dashboard: boolean;
  retail: boolean;
  collections: boolean;
  cashDenominations: boolean;
  expenses: boolean;
  dailySummary: boolean;
  reports: boolean;
  lubricants: boolean;
}

export interface Station {
  id?: string;
  stationId: string;
  name: string;
  address: string;
  phone: string;
  email: string;
  businessDetails: string;
  oilCompany: string;
  dealerCode: string;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface UserProfile {
  uid: string;
  stationId: string;
  displayName: string;
  email: string;
  role: UserRole;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StationConfig {
  id?: string;
  stationId: string;
  modules: ModuleConfig;
  currency: string;
  currencySymbol: string;
  dateFormat: string;
  reportFooterNote: string;
  allowOperatorEditDrafts: boolean;
  requireClosingRemarks: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface FuelProduct {
  id: string;
  stationId: string;
  code: FuelProductCode;
  name: string;
  unit: string;
  currentRate: number;
  active: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface FuelRateHistory {
  id: string;
  stationId: string;
  productId: string;
  productCode: FuelProductCode;
  rate: number;
  effectiveDate: string; // YYYY-MM-DD
  remarks?: string;
  createdAt?: unknown;
  createdBy?: string;
}

export interface Dispenser {
  id: string;
  stationId: string;
  code: string;
  name: string;
  active: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface Nozzle {
  id: string;
  stationId: string;
  dispenserId: string;
  dispenserName: string;
  nozzleNumber: string;
  productCode: FuelProductCode;
  active: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface Shift {
  id: string;
  stationId: string;
  name: string;
  startTime: string;
  endTime: string;
  active: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface PaymentMode {
  id: string;
  stationId: string;
  name: string;
  category: PaymentModeCategory;
  requiresReference: boolean;
  trackBankSettlement: boolean;
  active: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface ExpenseCategory {
  id: string;
  stationId: string;
  name: string;
  description?: string;
  active: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface RetailTransaction {
  id: string;
  stationId: string;
  businessDate: string; // YYYY-MM-DD
  shiftId: string;
  shiftName: string;
  operatorName: string;
  status: RetailStatus;
  totalMsLitres: number;
  totalMsAmount: number;
  totalHsdLitres: number;
  totalHsdAmount: number;
  totalLitres: number;
  totalAmount: number;
  readingCount: number;
  remarks?: string;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface RetailNozzleReading {
  id: string;
  stationId: string;
  transactionId: string;
  businessDate: string;
  shiftId: string;
  dispenserId: string;
  dispenserName: string;
  nozzleId: string;
  nozzleNumber: string;
  productCode: FuelProductCode;
  openingReading: number;
  closingReading: number;
  testingQty: number;
  netLitres: number;
  sellingRate: number;
  salesAmount: number;
  status: RetailStatus;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface CollectionEntry {
  id: string;
  stationId: string;
  businessDate: string;
  paymentModeId: string;
  paymentModeName: string;
  modeCategory: PaymentModeCategory;
  amount: number;
  referenceNumber?: string;
  settlementStatus: SettlementStatus;
  bankSettlementRef?: string;
  remarks?: string;
  status: RecordLockStatus;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface DenominationCounts {
  d500: number;
  d200: number;
  d100: number;
  d50: number;
  d20: number;
  d10: number;
  d5: number;
  d2: number;
  d1: number;
}

export interface CashDenomination {
  id: string;
  stationId: string;
  businessDate: string;
  counts: DenominationCounts;
  physicalCashTotal: number;
  expectedCashSnapshot: number;
  differenceSnapshot: number;
  remarks?: string;
  status: DenominationStatus;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface ExpenseEntry {
  id: string;
  stationId: string;
  businessDate: string;
  categoryId: string;
  categoryName: string;
  description: string;
  amount: number;
  paymentModeId: string;
  paymentModeName: string;
  modeCategory: PaymentModeCategory;
  vendorName?: string;
  billNumber?: string;
  remarks?: string;
  status: RecordLockStatus;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface DailyClosing {
  id: string;
  stationId: string;
  businessDate: string;
  status: DailyClosingStatus;
  msLitres: number;
  msAmount: number;
  hsdLitres: number;
  hsdAmount: number;
  totalFuelSales: number;
  cashCollections: number;
  digitalCollections: number;
  creditSales: number;
  totalCollections: number;
  totalExpenses: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  remarks?: string;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface AuditLog {
  id: string;
  stationId: string;
  action: string;
  entityType: string;
  entityId: string;
  businessDate?: string;
  summary: string;
  actorUid: string;
  actorName: string;
  createdAt?: unknown;
}

export interface MasterDataBundle {
  station: Station | null;
  config: StationConfig | null;
  fuelProducts: FuelProduct[];
  rateHistory: FuelRateHistory[];
  dispensers: Dispenser[];
  nozzles: Nozzle[];
  shifts: Shift[];
  paymentModes: PaymentMode[];
  expenseCategories: ExpenseCategory[];
}
