export type FuelProductCode = 'MS' | 'HSD';

export type UserRole =
  | 'shift_operator'
  | 'supervisor_manager'
  | 'owner'
  | 'admin'
  | 'super_admin';

/** Legacy role alias kept for non-destructive backward compatibility with existing Firestore documents */
export type StoredUserRole = UserRole | 'operator';

export type PaymentModeCategory = 'cash' | 'digital' | 'credit';
export type CustodyPaymentChannel = 'cash' | 'upi' | 'card_pos' | 'credit' | 'other';
export type ExpenseCustodySource = 'cash_drawer' | 'petty_cash' | 'bank' | 'digital';

export type SettlementStatus = 'na' | 'pending' | 'submitted' | 'settled' | 'rejected' | 'reversed';
export type RetailStatus = 'draft' | 'submitted' | 'approved';
export type TankDipStatus = 'draft' | 'submitted' | 'approved';
export type DenominationStatus = 'draft' | 'submitted' | 'approved';
export type ExpenseStatus = 'draft' | 'submitted' | 'approved' | 'reversed' | 'cancelled' | 'active' | 'locked';
export type RecordLockStatus = 'active' | 'locked' | 'reversed';
export type DailyClosingStatus = 'open' | 'submitted' | 'closed' | 'verified';
export type LubricantEntryStatus = 'draft' | 'submitted' | 'approved';

export type AppScreenId =
  | 'dashboard'
  | 'retail'
  | 'tankStock'
  | 'collections'
  | 'creditLedger'
  | 'cashDenominations'
  | 'expenses'
  | 'dailySummary'
  | 'lubricants'
  | 'reports'
  | 'admin'
  | 'superAdmin';

export type AdminTabId =
  | 'station'
  | 'products'
  | 'lubricantsCatalog'
  | 'dispensers'
  | 'tanks'
  | 'rates'
  | 'shifts'
  | 'paymentModes'
  | 'expenseCategories'
  | 'modules'
  | 'cloudFunctions'
  | 'general'
  | 'staffAudit'
  | 'rolesPermissions'
  | 'reportConfig'
  | 'errorLog'
  | 'productGuide'
  | 'screenFlow'
  | 'referenceLoader';

export type AdminTabVisibilityMap = Partial<Record<AdminTabId, boolean>>;

export type OperationalScreenModuleKey =
  | 'screen:dashboard'
  | 'screen:retail'
  | 'screen:tankStock'
  | 'screen:collections'
  | 'screen:creditLedger'
  | 'screen:cashDenominations'
  | 'screen:expenses'
  | 'screen:dailySummary'
  | 'screen:lubricants'
  | 'screen:reports';

export type AdminTabModuleKey = `adminTab:${AdminTabId}`;

export type ConfigurableModuleKey = OperationalScreenModuleKey | AdminTabModuleKey;

export type ConfigurableRole = Exclude<UserRole, 'super_admin'>;

export type RoleModuleAccessMap = Partial<
  Record<ConfigurableRole, Partial<Record<ConfigurableModuleKey, boolean>>>
>;

export interface SystemErrorLog {
  id: string;
  stationId: string;
  severity: 'critical' | 'error' | 'warning';
  screen: string;
  operation: string;
  path?: string;
  errorCode?: string;
  message: string;
  explanation: string;
  recommendedAction: string;
  actorUid?: string;
  actorName?: string;
  actorRole?: UserRole;
  createdAt?: unknown;
  clientTimestamp: string;
  source: 'firestore' | 'local';
}

export interface ModuleConfig {
  dashboard: boolean;
  retail: boolean;
  tankStock?: boolean;
  collections: boolean;
  creditLedger?: boolean;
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
  pettyCashFloatDefault?: number;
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
  staffId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StaffHistoryEntry {
  action: 'created' | 'updated' | 'activated' | 'deactivated' | 'role_changed';
  changedByUid: string;
  changedByName: string;
  changedByRole: UserRole;
  timestamp: string;
  reason?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

export interface StaffMember {
  staffId: string;
  stationId: string;
  staffName: string;
  normalizedStaffName: string;
  role: UserRole;
  phone: string;
  staffCode: string;
  normalizedStaffCode?: string;
  isActive: boolean;
  linkedUserUid?: string;
  recordVersion: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
  deactivatedAt?: unknown;
  deactivatedBy?: string;
  history?: StaffHistoryEntry[];
}

export interface HistoricalExceptionRecord {
  businessDate: string; // YYYY-MM-DD
  category: 'cash_diff' | 'stock_variance' | 'rate_missing' | 'lubricant_stock';
  note: string;
  approvedByUid: string;
  approvedByName: string;
  approvedAt: string;
  acknowledgedAmount?: number;
}

export interface StationConfig {
  id?: string;
  stationId: string;
  modules: ModuleConfig;
  cloudFunctionsEnabled?: boolean;
  adminTabVisibility?: AdminTabVisibilityMap;
  roleModuleAccess?: RoleModuleAccessMap;
  currency: string;
  currencySymbol: string;
  dateFormat: string;
  timeZone?: string; // Default: 'Asia/Kolkata'
  allowFutureDates?: boolean; // Default: false
  nonOperatingDates?: string[]; // Explicit holidays / station closure dates (YYYY-MM-DD)
  approvedHistoricalExceptions?: HistoricalExceptionRecord[];
  reportFooterNote: string;
  allowOperatorEditDrafts: boolean;
  requireClosingRemarks: boolean;
  pettyCashFloatAmount?: number;
  defaultMeterCapacity?: number;
  configVersion?: number;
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
  meterCapacity?: number;
  tankId?: string;
  active: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface FuelTank {
  id: string;
  stationId: string;
  tankCode: string;
  name: string;
  productCode: FuelProductCode;
  capacityLitres: number;
  openingBookStock: number;
  minSafeLevelLitres?: number;
  maxReceiptToleranceLitres?: number;
  active: boolean;
  recordVersion?: number;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface TankerReceipt {
  id: string;
  stationId: string;
  businessDate: string;
  tankId: string;
  tankName: string;
  productCode: FuelProductCode;
  invoiceNumber: string;
  normalizedInvoiceNumber: string;
  tankerNumber?: string;
  supplierName?: string;
  quantityLitres: number;
  tankCapacitySnapshot: number;
  existingStockSnapshot: number;
  expectedStockAfter: number;
  capacityExceeded: boolean;
  exceptionApproved?: boolean;
  exceptionReason?: string;
  exceptionApprovedBy?: string;
  status: 'draft' | 'submitted' | 'approved' | 'pending_exception_review' | 'rejected';
  locked?: boolean;
  remarks?: string;
  idempotencyKey?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
  approvedAt?: unknown;
  approvedBy?: string;
}

export interface TankDip {
  id: string;
  stationId: string;
  businessDate: string;
  tankId: string;
  tankName: string;
  productCode: FuelProductCode;
  dipMm?: number;
  waterDipMm?: number;
  openingBookStock: number;
  tankerReceiptsLitres: number;
  meterSalesLitres: number;
  approvedAdjustmentsLitres: number;
  closingBookStock: number;
  physicalDipLitres: number;
  stockVarianceLitres: number; // physicalDipLitres - closingBookStock
  tankCapacitySnapshot: number;
  abnormalVarianceFlag?: boolean;
  varianceConfirmationReason?: string;
  status: TankDipStatus;
  locked?: boolean;
  staffId?: string;
  recordedByName?: string;
  remarks?: string;
  rejectedReason?: string;
  idempotencyKey?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
  approvedAt?: unknown;
  approvedBy?: string;
}

export interface StockAdjustment {
  id: string;
  stationId: string;
  businessDate: string;
  tankId: string;
  tankName: string;
  productCode: FuelProductCode;
  adjustmentLitres: number; // positive or negative
  reason: string;
  referenceDipId?: string;
  status: 'pending' | 'approved' | 'rejected';
  locked?: boolean;
  idempotencyKey?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
  approvedAt?: unknown;
  approvedBy?: string;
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
  channel?: CustodyPaymentChannel;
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

export interface UnlockAuditRecord {
  unlockReference: string;
  reason: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  timestamp: string;
  originalApprovalReference?: string;
  beforeValues?: Record<string, unknown>;
}

export interface RetailTransaction {
  id: string;
  stationId: string;
  businessDate: string; // YYYY-MM-DD
  shiftId: string;
  shiftName: string;
  staffId?: string;
  operatorName: string;
  status: RetailStatus;
  locked?: boolean;
  totalMsLitres: number;
  totalMsAmount: number;
  totalHsdLitres: number;
  totalHsdAmount: number;
  totalLitres: number;
  totalAmount: number;
  readingCount: number;
  remarks?: string;
  approvalReference?: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedByRole?: UserRole;
  approvedAt?: unknown;
  rejectedReason?: string;
  returnedBy?: string;
  returnedAt?: unknown;
  unlockHistory?: UnlockAuditRecord[];
  reapprovalRequired?: boolean;
  revisionNumber?: number;
  recordVersion?: number;
  idempotencyKey?: string;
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
  tankId?: string; // Explicit tank-to-nozzle mapping (never equal-split across tanks)
  productCode: FuelProductCode;
  openingReading: number;
  closingReading: number;
  grossDispensedLitres?: number; // Closing - Opening (or rollover-adjusted physical fuel dispensed from tank)
  testingQty: number;
  testingReturnedToTank?: boolean; // Default false: tank stock reduces by grossDispensedLitres unless testing was explicitly returned to tank
  netLitres: number; // Saleable fuel billed to customers = grossDispensedLitres - testingQty
  sellingRate: number;
  rateSource?: 'transaction_snapshot' | 'rate_history' | 'active_product_rate' | 'missing_historical_rate';
  rateMissingFlag?: boolean;
  salesAmount: number;
  status: RetailStatus;
  locked?: boolean;
  carryoverSourceShiftId?: string;
  suggestedOpeningReading?: number;
  openingOverrideReason?: string;
  isRollover?: boolean;
  meterCapacity?: number;
  rolloverReference?: string;
  rolloverReason?: string;
  rolloverAuthorizedBy?: string;
  recordVersion?: number;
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
  paymentChannel?: CustodyPaymentChannel;
  collectionPurpose?: 'retail_sale' | 'receipt' | 'credit_recovery' | 'advance_return' | 'other';
  amount: number;
  referenceNumber?: string;
  normalizedReference?: string;
  settlementStatus: SettlementStatus;
  bankSettlementRef?: string;
  normalizedUtr?: string;
  settledBy?: string;
  settledByRole?: UserRole;
  settledAt?: unknown;
  settlementDate?: string;
  customerId?: string;
  customerName?: string;
  staffId?: string;
  recordedByName?: string;
  remarks?: string;
  status: RecordLockStatus;
  locked?: boolean;
  reversalOfId?: string;
  reversedById?: string;
  reversalReason?: string;
  idempotencyKey?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface CreditCustomer {
  customerId: string;
  stationId: string;
  displayName: string;
  normalizedName: string;
  phone?: string;
  vehicleNumbers?: string;
  creditLimit?: number;
  isActive: boolean;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface CreditLedgerEntry {
  id: string;
  stationId: string;
  customerId: string;
  customerName: string;
  businessDate: string;
  settlementDate?: string;
  entryType: 'credit_sale' | 'credit_collection' | 'reversal' | 'adjustment';
  receiptReference: string;
  normalizedReceiptRef: string;
  utrNumber?: string;
  normalizedUtr?: string;
  paymentModeName?: string;
  amount: number; // Always positive; direction is determined by entryType
  status: 'posted' | 'reversed';
  locked?: boolean;
  reversalOfId?: string;
  reversedById?: string;
  reason?: string;
  remarks?: string;
  allowOverCollection?: boolean;
  overCollectionAuthorizedBy?: string;
  idempotencyKey: string;
  recordVersion?: number;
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
  /** Direct loose coins / paise cash amount (e.g., ₹16,253.12 in 17.12.2026.xlsx) */
  looseCoinsAmount?: number;
}

export interface CashDenomination {
  id: string;
  stationId: string;
  businessDate: string;
  counts: DenominationCounts;
  looseCoinsAmount?: number;
  physicalCashTotal: number;
  expectedCashSnapshot: number;
  differenceSnapshot: number;
  pettyCashFloatSnapshot?: number;
  remarks?: string;
  status: DenominationStatus;
  locked?: boolean;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: unknown;
  revisionReason?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface PettyCashMovement {
  id: string;
  stationId: string;
  businessDate: string;
  movementType: 'opening_float' | 'replenishment' | 'expense_deduction' | 'return_to_drawer' | 'adjustment';
  amount: number; // Always positive; direction is determined by movementType
  reason: string;
  referenceNumber?: string;
  status: 'draft' | 'submitted' | 'approved' | 'reversed';
  locked?: boolean;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: unknown;
  idempotencyKey?: string;
  recordVersion?: number;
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
  custodySource?: ExpenseCustodySource;
  /** True when the entry is a staff/party advance (mapped to Excel B32 Advances in E42 cash reconciliation) */
  isAdvance?: boolean;
  vendorName?: string;
  billNumber?: string;
  normalizedBillNumber?: string;
  remarks?: string;
  status: ExpenseStatus;
  locked?: boolean;
  staffId?: string;
  enteredByName?: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: unknown;
  editReason?: string;
  reversalOfId?: string;
  reversedById?: string;
  reversalReason?: string;
  idempotencyKey?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface VerifiedClosingSnapshot {
  verifiedAt: string;
  verifiedBy: string;
  verifiedByName?: string;
  recordVersion: number;
  totalFuelSales: number;
  receiptsTotal: number;
  digitalCollections: number;
  advancesTotal: number;
  creditSales: number;
  totalExpenses: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
}

export interface DailyClosing {
  id: string;
  stationId: string;
  businessDate: string;
  status: DailyClosingStatus;
  locked?: boolean;
  msLitres: number;
  msAmount: number;
  hsdLitres: number;
  hsdAmount: number;
  totalFuelSales: number;
  receiptsTotal?: number;
  advancesTotal?: number;
  cashCollections: number;
  digitalCollections: number;
  upiCollections?: number;
  cardPosCollections?: number;
  creditSales: number;
  creditCollections?: number;
  lubricantsCash?: number;
  lubricantsSales?: number;
  totalCollections: number;
  totalExpenses: number;
  cashDrawerExpenses?: number;
  pettyCashExpenses?: number;
  bankDigitalExpenses?: number;
  pettyCashFloat?: number;
  pettyCashClosing?: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  remarks?: string;
  submittedBy?: string;
  submittedAt?: unknown;
  closedBy?: string;
  closedAt?: unknown;
  verifiedBy?: string;
  verifiedAt?: unknown;
  verifiedSnapshot?: VerifiedClosingSnapshot;
  verifiedSnapshotHistory?: VerifiedClosingSnapshot[];
  reopenHistory?: UnlockAuditRecord[];
  reopenApproved?: boolean; // Explicit authorized historical correction window
  reopenReason?: string;
  computedByServer?: boolean;
  sourceRecordDigest?: string;
  sourceVersion?: number;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface LubricantProduct {
  id: string;
  stationId: string;
  skuCode: string;
  name: string;
  packSize: string;
  unit: string;
  mrp: number;
  openingStock: number;
  baselineDate?: string;
  isBaselineRecord?: boolean;
  active: boolean;
  recordVersion?: number;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface LubricantTransaction {
  id: string;
  stationId: string;
  businessDate: string;
  productId: string;
  productName: string;
  skuCode: string;
  entryType: 'sale' | 'purchase' | 'write_off' | 'adjustment';
  quantity: number;
  unitRate: number;
  totalAmount: number;
  paymentChannel: 'cash' | 'upi' | 'card_pos' | 'credit' | 'na';
  invoiceOrReceiptRef?: string;
  normalizedRef?: string;
  staffId?: string;
  staffName?: string;
  status: LubricantEntryStatus;
  locked?: boolean;
  remarks?: string;
  reason?: string;
  approvedBy?: string;
  approvedAt?: unknown;
  idempotencyKey?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export interface Lubricant2TMeterReading {
  id: string;
  stationId: string;
  businessDate: string;
  machineName: string; // e.g., '2T Machine 1'
  openingMeter: number;
  closingMeter: number;
  testingQty: number;
  netLitres: number;
  ratePerLitre: number;
  salesAmount: number;
  paymentChannel: 'cash' | 'upi' | 'card_pos' | 'credit';
  staffId?: string;
  staffName?: string;
  status: LubricantEntryStatus;
  locked?: boolean;
  remarks?: string;
  approvedBy?: string;
  approvedAt?: unknown;
  idempotencyKey?: string;
  recordVersion?: number;
  createdAt?: unknown;
  createdBy: string;
  updatedAt?: unknown;
  updatedBy: string;
}

export type ReportExportFormat = 'excel' | 'pdf' | 'csv' | 'print';
export type ReportApprovalRequirement =
  | 'none'
  | 'submitted_allowed'
  | 'approved_required'
  | 'closed_day_required'
  | 'verified_day_required';
export type ReportDateFilterDefault = 'date' | 'month' | 'year' | 'custom';
export type ReportBusinessDateScope = 'single_day' | 'period_range' | 'month_to_date' | 'all_operating_days';

export type ReportTypeId =
  | 'daily_sales'
  | 'monthly_ms'
  | 'monthly_hsd'
  | 'combined_fuel'
  | 'day_wise_register'
  | 'nozzle_wise_register'
  | 'payment_mode_collections'
  | 'cash_denomination'
  | 'expense_register'
  | 'daily_closing_reconciliation'
  | 'monthly_summary'
  | 'tank_stock_dip_reconciliation'
  | 'tanker_receipt_register'
  | 'credit_ledger_statement'
  | 'lubricants_stock_sales'
  | 'audit_trail_exceptions';

export interface ReportConfiguration {
  reportId: ReportTypeId;
  stationId: string;
  reportName: string;
  description: string;
  category: 'Fuel Sales' | 'Collections & Credit' | 'Cash & Expenses' | 'Stock & Tank Dip' | 'Lubricants' | 'Closing & Audit';
  enabled: boolean;
  visible: boolean;
  allowedRoles: UserRole[];
  defaultExportFormat: ReportExportFormat;
  availableExportFormats: ReportExportFormat[];
  requiredDataCompleteness: 'any' | 'operating_days_only' | 'complete_days_only';
  requiredApprovalState: ReportApprovalRequirement;
  watermarkEnabled: boolean;
  draftWatermarkText: string;
  headerText: string;
  footerText: string;
  showVarianceWarning: boolean;
  defaultDateFilter: ReportDateFilterDefault;
  businessDateScope: ReportBusinessDateScope;
  configVersion: number;
  updatedBy?: string;
  updatedByRole?: UserRole;
  updatedAt?: unknown;
  lastUpdateReason?: string;
}

export interface BaselineDiscrepancy {
  id: string;
  module: string;
  itemName: string;
  sourceWorksheet: string;
  sourceRowRef: string;
  workbookValue: string;
  firestoreValue: string;
  calculatedValue: string;
  difference: string;
  reason: string;
  resolutionStatus: 'unverified_workbook_not_attached' | 'open_discrepancy' | 'reviewed_acknowledged';
}

export interface BaselineReference {
  baselineId: string;
  stationId: string;
  baselineDate: string; // '2026-12-17'
  sourceWorkbookName: string;
  sourceVersion: string;
  importedAt?: unknown;
  importedBy: string;
  sheetInventory: string[];
  recordCounts: Record<string, number>;
  sourceChecksum: string;
  reconciliationStatus: 'unverified_external_workbook_absent' | 'verified' | 'discrepancies_flagged';
  discrepancies: BaselineDiscrepancy[];
  immutable: true;
}

export interface LoaderExecutionHistory {
  id: string;
  stationId: string;
  operation: string;
  version: number;
  previousVersion: number;
  newVersion: number;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  serverTimestamp?: unknown;
  reason: string;
  targetCollections: string[];
  affectedRecordCount: number;
  createdCount: number;
  skippedExistingCount: number;
  idempotencyKey: string;
}

export interface AuditLog {
  id: string;
  auditId?: string;
  stationId: string;
  action: string;
  operation?: string;
  entityType: string;
  entityId: string;
  businessDate?: string;
  summary: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
  serverTimestamp?: unknown;
  createdAt?: unknown;
  clientTimestamp?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string;
  statusBefore?: string;
  statusAfter?: string;
  sourceScreen?: string;
  requestId?: string;
  idempotencyKey?: string;
  recordVersion?: number;
  approvalReference?: string;
  relatedTransactionIds?: string[];
  auditSource?: 'server_function' | 'client_fallback' | 'client_telemetry';
}

export interface MasterDataBundle {
  station: Station | null;
  config: StationConfig | null;
  fuelProducts: FuelProduct[];
  rateHistory: FuelRateHistory[];
  dispensers: Dispenser[];
  nozzles: Nozzle[];
  tanks: FuelTank[];
  shifts: Shift[];
  paymentModes: PaymentMode[];
  expenseCategories: ExpenseCategory[];
  lubricantProducts: LubricantProduct[];
  staff: StaffMember[];
  creditCustomers: CreditCustomer[];
  reportConfigurations: ReportConfiguration[];
  baselineReference: BaselineReference | null;
  isIncomplete?: boolean;
  incompleteCollections?: string[];
  failedCollections?: string[];
  fetchErrors?: Record<string, string>;
}

export interface StationOperationalBundle {
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  tankerReceipts: TankerReceipt[];
  tankDips: TankDip[];
  stockAdjustments: StockAdjustment[];
  collections: CollectionEntry[];
  creditLedger: CreditLedgerEntry[];
  denominations: CashDenomination[];
  expenses: ExpenseEntry[];
  pettyCashMovements?: PettyCashMovement[];
  closings: DailyClosing[];
  lubricantTransactions: LubricantTransaction[];
  lubricant2TReadings: Lubricant2TMeterReading[];
  isIncomplete?: boolean;
  incompleteCollections?: string[];
  failedCollections?: string[];
  fetchErrors?: Record<string, string>;
}
