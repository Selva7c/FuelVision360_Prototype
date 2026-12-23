import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Banknote,
  BookOpen,
  Bug,
  Building2,
  Calculator,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Cloud,
  Copy,
  Database,
  Download,
  Droplets,
  Edit2,
  FileBarChart2,
  Filter,
  Fuel,
  Gauge,
  GitBranch,
  HardDriveDownload,
  History,
  IndianRupee,
  Info,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  Plus,
  Receipt,
  RefreshCw,
  Save,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  UserX,
  Wallet,
  X,
} from 'lucide-react';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import { CloudFunctionsPanel } from '../components/CloudFunctionsPanel';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { GuidedErrorAlert } from '../components/GuidedErrorAlert';
import { ScreenHeroBanner } from '../components/ScreenVisuals';
import { parseFriendlyError } from '../firebase';
import { resolveGuidedError, type GuidedError } from '../utils/errorCatalog';
import {
  ALL_ROLES,
  canAccessAdminTab,
  canActorEditModuleForRole,
  canAssignRole,
  canEditProtectedField,
  CONFIGURABLE_ROLES,
  DUMMY_TEST_ACCOUNTS,
  extractAdminTabVisibilityFromRoleMatrix,
  getPermissionMatrixRows,
  isModuleEnabledForRole,
  MODULE_ROLE_MATRIX_ROWS,
  resolveStationModulesFailClosed,
  ROLE_LABELS,
  ROLE_RESPONSIBILITY_GUIDE,
  SUPER_ADMIN_ONLY_TABS,
  type ModuleMatrixCategory,
} from '../utils/calculations';
import {
  clearLocalSystemErrorLogs,
  DEFAULT_MODULE_CONFIG,
  deleteMasterCatalogItem,
  fetchAuditLogs,
  fetchLoaderHistory,
  fetchStationUsers,
  fetchSystemErrorLogs,
  import17Dec2026WorkbookBaseline,
  initializeDefaultStationMasterData,
  isCloudFunctionsEnabled,
  parseAndValidate17Dec2026Workbook,
  recordBaselineMetadataSnapshot,
  recordSystemError,
  saveDispenser,
  saveExpenseCategory,
  saveFuelProduct,
  saveFuelTank,
  saveLubricantProduct,
  saveReportConfiguration,
  saveStaffMember,
  saveNozzle,
  savePaymentMode,
  saveShift,
  saveStationConfig,
  saveStationDetails,
  saveStationModules,
  subscribeToSystemErrorLogs,
  updateFuelRateWithHistory,
  updateUserRoleAndStatus,
  type DeletableMasterCollection,
  type Parsed17Dec2026Workbook,
} from '../services/firestoreService';
import type {
  AdminTabId,
  AdminTabVisibilityMap,
  AuditLog,
  ConfigurableModuleKey,
  ConfigurableRole,
  Dispenser,
  ExpenseCategory,
  FuelProduct,
  FuelProductCode,
  FuelTank,
  LoaderExecutionHistory,
  LubricantProduct,
  MasterDataBundle,
  ModuleConfig,
  Nozzle,
  PaymentMode,
  PaymentModeCategory,
  RoleModuleAccessMap,
  Shift,
  SystemErrorLog,
  UserProfile,
  ReportApprovalRequirement,
  ReportBusinessDateScope,
  ReportConfiguration,
  ReportDateFilterDefault,
  ReportExportFormat,
  StaffMember,
  UserRole,
} from '../types/models';
import { ALL_EXPORT_FORMATS, REPORT_APPROVAL_LABELS } from '../utils/exportReports';
import { DEFAULT_PETTY_CASH_FLOAT } from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR, formatTimestampIST, getTodayISO } from '../utils/formatting';

type AdminNavGroupId = 'master' | 'controls' | 'diagnostics';

const ADMIN_NAV_GROUPS: Array<{ id: AdminNavGroupId; label: string }> = [
  { id: 'master', label: 'Station Master' },
  { id: 'controls', label: 'Access & Controls' },
  { id: 'diagnostics', label: 'Diagnostics & Guides' },
];

const ALL_ADMIN_TABS: Array<{
  id: AdminTabId;
  label: string;
  group: AdminNavGroupId;
  icon: React.ComponentType<{ className?: string }>;
  iconBoxClass: string;
  activeIconBoxClass: string;
  activeRowClass: string;
  superAdminOnly?: boolean;
}> = [
  {
    id: 'station',
    label: 'A. Station Details',
    group: 'master',
    icon: Building2,
    iconBoxClass: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/80 dark:text-indigo-300',
    activeIconBoxClass: 'bg-indigo-500 text-white',
    activeRowClass: 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-950 dark:text-indigo-100 border-indigo-200 dark:border-indigo-800',
  },
  {
    id: 'products',
    label: 'B. Fuel Products',
    group: 'master',
    icon: Fuel,
    iconBoxClass: 'bg-amber-100 text-amber-700 dark:bg-amber-950/80 dark:text-amber-300',
    activeIconBoxClass: 'bg-amber-500 text-white',
    activeRowClass: 'bg-amber-50 dark:bg-amber-950/60 text-amber-950 dark:text-amber-100 border-amber-200 dark:border-amber-800',
  },
  {
    id: 'lubricantsCatalog',
    label: 'Lubricants Catalog',
    group: 'master',
    icon: Droplets,
    iconBoxClass: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-950/80 dark:text-cyan-300',
    activeIconBoxClass: 'bg-cyan-600 text-white',
    activeRowClass: 'bg-cyan-50 dark:bg-cyan-950/60 text-cyan-950 dark:text-cyan-100 border-cyan-200 dark:border-cyan-800',
  },
  {
    id: 'dispensers',
    label: 'C. Dispensers & Nozzles',
    group: 'master',
    icon: Gauge,
    iconBoxClass: 'bg-orange-100 text-orange-700 dark:bg-orange-950/80 dark:text-orange-300',
    activeIconBoxClass: 'bg-orange-500 text-white',
    activeRowClass: 'bg-orange-50 dark:bg-orange-950/60 text-orange-950 dark:text-orange-100 border-orange-200 dark:border-orange-800',
  },
  {
    id: 'tanks',
    label: 'Fuel Tanks',
    group: 'master',
    icon: Database,
    iconBoxClass: 'bg-blue-100 text-blue-700 dark:bg-blue-950/80 dark:text-blue-300',
    activeIconBoxClass: 'bg-blue-600 text-white',
    activeRowClass: 'bg-blue-50 dark:bg-blue-950/60 text-blue-950 dark:text-blue-100 border-blue-200 dark:border-blue-800',
  },
  {
    id: 'rates',
    label: 'D. Fuel Rates',
    group: 'master',
    icon: IndianRupee,
    iconBoxClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-300',
    activeIconBoxClass: 'bg-emerald-600 text-white',
    activeRowClass: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-100 border-emerald-200 dark:border-emerald-800',
  },
  {
    id: 'shifts',
    label: 'E. Shifts',
    group: 'master',
    icon: Clock,
    iconBoxClass: 'bg-sky-100 text-sky-700 dark:bg-sky-950/80 dark:text-sky-300',
    activeIconBoxClass: 'bg-sky-600 text-white',
    activeRowClass: 'bg-sky-50 dark:bg-sky-950/60 text-sky-950 dark:text-sky-100 border-sky-200 dark:border-sky-800',
  },
  {
    id: 'paymentModes',
    label: 'F. Payment Modes',
    group: 'master',
    icon: Wallet,
    iconBoxClass: 'bg-teal-100 text-teal-700 dark:bg-teal-950/80 dark:text-teal-300',
    activeIconBoxClass: 'bg-teal-600 text-white',
    activeRowClass: 'bg-teal-50 dark:bg-teal-950/60 text-teal-950 dark:text-teal-100 border-teal-200 dark:border-teal-800',
  },
  {
    id: 'expenseCategories',
    label: 'G. Expense Categories',
    group: 'master',
    icon: Receipt,
    iconBoxClass: 'bg-pink-100 text-pink-700 dark:bg-pink-950/80 dark:text-pink-300',
    activeIconBoxClass: 'bg-pink-600 text-white',
    activeRowClass: 'bg-pink-50 dark:bg-pink-950/60 text-pink-950 dark:text-pink-100 border-pink-200 dark:border-pink-800',
  },
  {
    id: 'modules',
    label: 'H. Modules',
    group: 'controls',
    icon: Sliders,
    iconBoxClass: 'bg-violet-100 text-violet-700 dark:bg-violet-950/80 dark:text-violet-300',
    activeIconBoxClass: 'bg-violet-600 text-white',
    activeRowClass: 'bg-violet-50 dark:bg-violet-950/60 text-violet-950 dark:text-violet-100 border-violet-200 dark:border-violet-800',
    superAdminOnly: true,
  },
  {
    id: 'cloudFunctions',
    label: 'Cloud Functions',
    group: 'controls',
    icon: Cloud,
    iconBoxClass: 'bg-sky-100 text-sky-700 dark:bg-sky-950/80 dark:text-sky-300',
    activeIconBoxClass: 'bg-sky-600 text-white',
    activeRowClass: 'bg-sky-50 dark:bg-sky-950/60 text-sky-950 dark:text-sky-100 border-sky-200 dark:border-sky-800',
    superAdminOnly: true,
  },
  {
    id: 'general',
    label: 'I. General Settings',
    group: 'controls',
    icon: Settings,
    iconBoxClass: 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    activeIconBoxClass: 'bg-slate-800 dark:bg-slate-600 text-white',
    activeRowClass: 'bg-slate-100 dark:bg-slate-800/80 text-slate-950 dark:text-slate-100 border-slate-300 dark:border-slate-700',
  },
  {
    id: 'staffAudit',
    label: 'Staff & Audit Log',
    group: 'controls',
    icon: Users,
    iconBoxClass: 'bg-purple-100 text-purple-700 dark:bg-purple-950/80 dark:text-purple-300',
    activeIconBoxClass: 'bg-purple-600 text-white',
    activeRowClass: 'bg-purple-50 dark:bg-purple-950/60 text-purple-950 dark:text-purple-100 border-purple-200 dark:border-purple-800',
  },
  {
    id: 'rolesPermissions',
    label: 'Roles & Responsibilities',
    group: 'controls',
    icon: ShieldCheck,
    iconBoxClass: 'bg-green-100 text-green-700 dark:bg-green-950/80 dark:text-green-300',
    activeIconBoxClass: 'bg-green-600 text-white',
    activeRowClass: 'bg-green-50 dark:bg-green-950/60 text-green-950 dark:text-green-100 border-green-200 dark:border-green-800',
  },
  {
    id: 'reportConfig',
    label: 'Report Configuration (16 Reports)',
    group: 'controls',
    icon: FileBarChart2,
    iconBoxClass: 'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950/80 dark:text-fuchsia-300',
    activeIconBoxClass: 'bg-fuchsia-600 text-white',
    activeRowClass: 'bg-fuchsia-50 dark:bg-fuchsia-950/60 text-fuchsia-950 dark:text-fuchsia-100 border-fuchsia-200 dark:border-fuchsia-800',
    superAdminOnly: true,
  },
  {
    id: 'errorLog',
    label: 'Error Log',
    group: 'diagnostics',
    icon: Bug,
    iconBoxClass: 'bg-rose-100 text-rose-700 dark:bg-rose-950/80 dark:text-rose-300',
    activeIconBoxClass: 'bg-rose-600 text-white',
    activeRowClass: 'bg-rose-50 dark:bg-rose-950/60 text-rose-950 dark:text-rose-100 border-rose-200 dark:border-rose-800',
  },
  {
    id: 'productGuide',
    label: 'Product Guide & Formulas',
    group: 'diagnostics',
    icon: Calculator,
    iconBoxClass: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950/80 dark:text-yellow-300',
    activeIconBoxClass: 'bg-amber-600 text-white',
    activeRowClass: 'bg-yellow-50 dark:bg-yellow-950/60 text-yellow-950 dark:text-yellow-100 border-yellow-200 dark:border-yellow-800',
  },
  {
    id: 'screenFlow',
    label: 'Screen Flow & Usage Guide',
    group: 'diagnostics',
    icon: GitBranch,
    iconBoxClass: 'bg-lime-100 text-lime-700 dark:bg-lime-950/80 dark:text-lime-300',
    activeIconBoxClass: 'bg-lime-600 text-white',
    activeRowClass: 'bg-lime-50 dark:bg-lime-950/60 text-lime-950 dark:text-lime-100 border-lime-200 dark:border-lime-800',
  },
  {
    id: 'referenceLoader',
    label: 'Reference Data Loader (17-12-2026)',
    group: 'diagnostics',
    icon: HardDriveDownload,
    iconBoxClass: 'bg-sky-100 text-sky-800 dark:bg-sky-950/80 dark:text-sky-300',
    activeIconBoxClass: 'bg-sky-700 text-white',
    activeRowClass: 'bg-sky-50 dark:bg-sky-950/60 text-sky-950 dark:text-sky-100 border-sky-200 dark:border-sky-800',
  },
];

const MODULE_META: Array<{ key: keyof ModuleConfig; label: string; description: string }> = [
  { key: 'dashboard', label: 'Dashboard', description: 'Daily KPIs, MS vs HSD charts, payment breakdown, and sales trend.' },
  { key: 'retail', label: 'Retail MS & HSD', description: 'Combined MS & HSD nozzle meter readings with DRAFT → SUBMITTED → APPROVED hard-lock.' },
  { key: 'tankStock', label: 'Fuel Stock, Tank Dip & Tanker Receipts', description: 'Authoritative tank book stock, capacity validation, and tank dip lifecycle.' },
  { key: 'collections', label: 'Collections', description: 'Separated Cash, UPI, Card/POS, and Credit collections with UTR settlement idempotency.' },
  {
    key: 'creditLedger',
    label: 'Credit Ledger (Disabled by Default)',
    description: 'Normalized customer identities and immutable credit sales/collections ledger. Toggling never deletes historical records.',
  },
  { key: 'cashDenominations', label: 'Cash Denominations', description: 'Physical ₹500–₹1 cash count sheet with ₹5,000 Petty Cash float separated.' },
  { key: 'expenses', label: 'Expenses', description: 'Custody-separated expenses with duplicate voucher protection and reversals.' },
  { key: 'dailySummary', label: 'Daily Summary', description: 'Authoritative daily closing (OPEN → SUBMITTED → CLOSED → VERIFIED) and cash reconciliation.' },
  { key: 'reports', label: 'Reports & Audit', description: 'All 16 configured reports with role, format, approval, and watermark enforcement.' },
  {
    key: 'lubricants',
    label: 'Lubricants (Disabled by Default)',
    description: 'Independent SKU stock ledger & 2T Machine 1 history. Toggling never modifies historical records.',
  },
];

interface SuperAdminScreenProps {
  panelMode: 'admin' | 'super_admin';
  stationId: string;
  masterData: MasterDataBundle;
  userProfile: UserProfile;
  effectiveRole: UserRole;
  requestedTab?: AdminTabId | null;
  onBlockedTabAccess?: (tabId: AdminTabId) => void;
  onDataChanged: () => Promise<void>;
}

export const SuperAdminScreen: React.FC<SuperAdminScreenProps> = ({
  panelMode,
  stationId,
  masterData,
  userProfile,
  effectiveRole,
  requestedTab = null,
  onBlockedTabAccess,
  onDataChanged,
}) => {
  const toastScope = panelMode === 'super_admin' ? 'superAdmin' : 'admin';
  const { toasts, notify, dismiss } = useScreenToast(toastScope);
  const isSuperAdmin = effectiveRole === 'super_admin';
  const isAdminOrAbove = effectiveRole === 'admin' || effectiveRole === 'super_admin';
  const canEditMasterFields = canEditProtectedField(effectiveRole, 'station_config_fields');
  const [workbookBuffer, setWorkbookBuffer] = useState<ArrayBuffer | null>(null);
  const [workbookFileName, setWorkbookFileName] = useState<string>('');
  const [workbookPreview, setWorkbookPreview] = useState<Parsed17Dec2026Workbook | null>(null);

  const [adminTabVisibility, setAdminTabVisibility] = useState<AdminTabVisibilityMap>(
    () => masterData.config?.adminTabVisibility || {}
  );
  const [roleModuleAccess, setRoleModuleAccess] = useState<RoleModuleAccessMap>(
    () => masterData.config?.roleModuleAccess || {}
  );

  // Grid filter states (Roles x Modules matrix, Permission Matrix, Audit Log)
  const [matrixSearch, setMatrixSearch] = useState('');
  const [matrixCategoryFilter, setMatrixCategoryFilter] = useState<'all' | ModuleMatrixCategory>('all');
  const [matrixRoleFilter, setMatrixRoleFilter] = useState<'all' | UserRole>('all');
  const [permSearch, setPermSearch] = useState('');
  const [permGroupFilter, setPermGroupFilter] = useState<string>('all');
  const [permRoleFilter, setPermRoleFilter] = useState<'all' | UserRole>('all');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('all');

  const visibleTabs = useMemo(
    () =>
      ALL_ADMIN_TABS.filter((t) =>
        canAccessAdminTab(effectiveRole, t.id, adminTabVisibility, roleModuleAccess)
      ),
    [effectiveRole, adminTabVisibility, roleModuleAccess]
  );

  const [activeTab, setActiveTab] = useState<AdminTabId>(() => visibleTabs[0]?.id || 'station');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [initStationName, setInitStationName] = useState('');
  const [savingModules, setSavingModules] = useState(false);
  const [moduleSaveSuccess, setModuleSaveSuccess] = useState<string | null>(null);
  const [moduleSaveError, setModuleSaveError] = useState<GuidedError | null>(null);
  const actionInFlightRef = useRef(false);
  const moduleSaveInFlightRef = useRef(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    collectionName: DeletableMasterCollection;
    id: string;
    label: string;
  } | null>(null);

  // System Error Log state (Super Admin only)
  const [errorLogs, setErrorLogs] = useState<SystemErrorLog[]>([]);
  const [errSeverityFilter, setErrSeverityFilter] = useState<'all' | 'critical' | 'error' | 'warning'>('all');
  const [errScreenFilter, setErrScreenFilter] = useState<string>('all');
  const [errSearch, setErrSearch] = useState('');

  // Roles & Dummy Accounts copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Interactive Product Guide Calculator state
  const [calcTab, setCalcTab] = useState<'retail' | 'tank' | 'cash'>('retail');
  const [calcOpen, setCalcOpen] = useState('10000');
  const [calcClose, setCalcClose] = useState('10505');
  const [calcTest, setCalcTest] = useState('5');
  const [calcRate, setCalcRate] = useState('102.63');
  const [calcRollover, setCalcRollover] = useState(false);
  const [calcMeterCap, setCalcMeterCap] = useState('999999.99');
  const [calcTankOpen, setCalcTankOpen] = useState('10000');
  const [calcTankReceipt, setCalcTankReceipt] = useState('6000');
  const [calcTankSales, setCalcTankSales] = useState('4200');
  const [calcTankAdj, setCalcTankAdj] = useState('0');
  const [calcTankDip, setCalcTankDip] = useState('11760');
  const [calcRetailCash, setCalcRetailCash] = useState('85000');
  const [calcDrawerExp, setCalcDrawerExp] = useState('1200');
  const [calcPettyExp, setCalcPettyExp] = useState('600');
  const [calcLubesCash, setCalcLubesCash] = useState('3450');
  const [calcPhysicalCash, setCalcPhysicalCash] = useState('83500');

  // Interactive Clickable Screen Flow state
  const [selectedFlowIdx, setSelectedFlowIdx] = useState<number>(0);
  const [showAllFlowCards, setShowAllFlowCards] = useState<boolean>(false);
  const flowDetailRef = useRef<HTMLDivElement | null>(null);

  // Honor deep-linked requestedTab when authorized; block and notify if unauthorized
  useEffect(() => {
    if (!requestedTab) return;
    if (canAccessAdminTab(effectiveRole, requestedTab, adminTabVisibility, roleModuleAccess)) {
      setActiveTab(requestedTab);
    } else {
      onBlockedTabAccess?.(requestedTab);
      const fallback = visibleTabs[0]?.id || 'station';
      setActiveTab(fallback);
    }
  }, [requestedTab, effectiveRole, adminTabVisibility, roleModuleAccess, visibleTabs, onBlockedTabAccess]);

  // Ensure Admin or other roles can never land on excluded or disabled tabs
  useEffect(() => {
    if (!canAccessAdminTab(effectiveRole, activeTab, adminTabVisibility, roleModuleAccess)) {
      const fallback = visibleTabs[0]?.id || 'station';
      if (fallback !== activeTab) setActiveTab(fallback);
    }
  }, [activeTab, effectiveRole, adminTabVisibility, roleModuleAccess, visibleTabs]);

  // Station Details
  const [stationName, setStationName] = useState('');
  const [stationAddress, setStationAddress] = useState('');
  const [stationPhone, setStationPhone] = useState('');
  const [stationEmail, setStationEmail] = useState('');
  const [oilCompany, setOilCompany] = useState('');
  const [dealerCode, setDealerCode] = useState('');
  const [businessDetails, setBusinessDetails] = useState('');

  // Fuel Product inline edit
  const [editingFuelProdId, setEditingFuelProdId] = useState<string | null>(null);
  const [fuelProdName, setFuelProdName] = useState('');
  const [fuelProdUnit, setFuelProdUnit] = useState('Litres');
  const [fuelProdRate, setFuelProdRate] = useState('');

  // Lubricants Catalog form (Add & Edit)
  const [editingLubeId, setEditingLubeId] = useState<string | null>(null);
  const [lubeSku, setLubeSku] = useState('');
  const [lubeName, setLubeName] = useState('');
  const [lubePack, setLubePack] = useState('1 L');
  const [lubeUnit, setLubeUnit] = useState('Units');
  const [lubeMrp, setLubeMrp] = useState('');
  const [lubeOpening, setLubeOpening] = useState('0');
  const [lubeActive, setLubeActive] = useState(true);

  // Dispensers & Nozzles (Add & Edit)
  const [editingDispId, setEditingDispId] = useState<string | null>(null);
  const [dispCode, setDispCode] = useState('');
  const [dispName, setDispName] = useState('');
  const [dispActive, setDispActive] = useState(true);

  const [editingNozId, setEditingNozId] = useState<string | null>(null);
  const [nozDispenserId, setNozDispenserId] = useState('');
  const [nozNumber, setNozNumber] = useState('');
  const [nozProduct, setNozProduct] = useState<FuelProductCode>('MS');
  const [nozTankId, setNozTankId] = useState('');
  const [nozMeterCap, setNozMeterCap] = useState('999999.99');
  const [nozActive, setNozActive] = useState(true);

  // Fuel Tanks (Add & Edit)
  const [editingTankId, setEditingTankId] = useState<string | null>(null);
  const [tankCode, setTankCode] = useState('');
  const [tankName, setTankName] = useState('');
  const [tankProduct, setTankProduct] = useState<FuelProductCode>('MS');
  const [tankCapacity, setTankCapacity] = useState('20000');
  const [tankOpening, setTankOpening] = useState('0');
  const [tankMinSafe, setTankMinSafe] = useState('2000');
  const [tankActive, setTankActive] = useState(true);

  // Fuel Rates
  const [rateProductId, setRateProductId] = useState('');
  const [rateValue, setRateValue] = useState('');
  const [rateDate, setRateDate] = useState(getTodayISO());
  const [rateRemarks, setRateRemarks] = useState('');

  // Shifts / Payment Modes / Expense Categories (Add & Edit)
  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [shiftName, setShiftName] = useState('');
  const [shiftStart, setShiftStart] = useState('06:00');
  const [shiftEnd, setShiftEnd] = useState('14:00');
  const [shiftActive, setShiftActive] = useState(true);

  const [editingPmId, setEditingPmId] = useState<string | null>(null);
  const [pmName, setPmName] = useState('');
  const [pmCategory, setPmCategory] = useState<PaymentModeCategory>('digital');
  const [pmReqRef, setPmReqRef] = useState(true);
  const [pmTrackBank, setPmTrackBank] = useState(true);
  const [pmActive, setPmActive] = useState(true);

  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catActive, setCatActive] = useState(true);

  // Modules & General Settings
  const [modules, setModules] = useState<ModuleConfig>({ ...DEFAULT_MODULE_CONFIG });
  const [currency, setCurrency] = useState('INR');
  const [currencySymbol, setCurrencySymbol] = useState('₹');
  const [dateFormat, setDateFormat] = useState('DD-MM-YYYY');
  const [reportFooterNote, setReportFooterNote] = useState('');
  const [allowOperatorEditDrafts, setAllowOperatorEditDrafts] = useState(true);
  const [requireClosingRemarks, setRequireClosingRemarks] = useState(false);
  const [pettyCashFloatAmount, setPettyCashFloatAmount] = useState(String(DEFAULT_PETTY_CASH_FLOAT));
  const [defaultMeterCapacity, setDefaultMeterCapacity] = useState('999999.99');

  // Staff Users, Audit Logs & Reference Loader History
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loaderHistory, setLoaderHistory] = useState<LoaderExecutionHistory[]>([]);
  const [loaderModalOpen, setLoaderModalOpen] = useState(false);
  const [loaderReason, setLoaderReason] = useState('');

  // Sync Station Details ONLY when masterData.station changes (never overwritten by live staff snapshots)
  useEffect(() => {
    if (!masterData.station) return;
    setStationName(masterData.station.name);
    setStationAddress(masterData.station.address || '');
    setStationPhone(masterData.station.phone || '');
    setStationEmail(masterData.station.email || '');
    setOilCompany(masterData.station.oilCompany || '');
    setDealerCode(masterData.station.dealerCode || '');
    setBusinessDetails(masterData.station.businessDetails || '');
  }, [masterData.station]);

  // Sync Station Config & H. Modules ONLY when masterData.config changes (preserves unsaved toggles on live staff updates)
  useEffect(() => {
    if (!masterData.config) return;
    setModules(resolveStationModulesFailClosed(masterData.config.modules));
    setAdminTabVisibility(masterData.config.adminTabVisibility || {});
    setRoleModuleAccess(masterData.config.roleModuleAccess || {});
    setCurrency(masterData.config.currency || 'INR');
    setCurrencySymbol(masterData.config.currencySymbol || '₹');
    setDateFormat(masterData.config.dateFormat || 'DD-MM-YYYY');
    setReportFooterNote(masterData.config.reportFooterNote || '');
    setAllowOperatorEditDrafts(Boolean(masterData.config.allowOperatorEditDrafts));
    setRequireClosingRemarks(Boolean(masterData.config.requireClosingRemarks));
    setPettyCashFloatAmount(String(masterData.config.pettyCashFloatAmount ?? DEFAULT_PETTY_CASH_FLOAT));
    setDefaultMeterCapacity(String(masterData.config.defaultMeterCapacity ?? 999999.99));
  }, [masterData.config]);

  useEffect(() => {
    if (!nozDispenserId && masterData.dispensers.length > 0) {
      setNozDispenserId(masterData.dispensers[0].id);
    }
  }, [masterData.dispensers, nozDispenserId]);

  useEffect(() => {
    if (!rateProductId && masterData.fuelProducts.length > 0) {
      setRateProductId(masterData.fuelProducts[0].id);
    }
  }, [masterData.fuelProducts, rateProductId]);

  // Live error log subscription for Admin & Super Admin (immediately shows any error thrown on any screen)
  useEffect(() => {
    if (!isAdminOrAbove) return;
    const refreshLogs = () => {
      void fetchSystemErrorLogs(stationId).then(setErrorLogs);
    };
    refreshLogs();
    return subscribeToSystemErrorLogs(refreshLogs);
  }, [isAdminOrAbove, stationId]);

  useEffect(() => {
    if (activeTab === 'staffAudit') {
      void Promise.all([fetchStationUsers(stationId), fetchAuditLogs(stationId)])
        .then(([u, logs]) => {
          setUsers(u);
          setAuditLogs(logs);
        })
        .catch((err) => notify('error', parseFriendlyError(err)));
    } else if (activeTab === 'referenceLoader' && isAdminOrAbove) {
      void fetchLoaderHistory(stationId)
        .then(setLoaderHistory)
        .catch((err) => notify('error', parseFriendlyError(err)));
    } else if (activeTab === 'errorLog' && isAdminOrAbove) {
      void fetchSystemErrorLogs(stationId)
        .then(setErrorLogs)
        .catch((err) => notify('error', parseFriendlyError(err)));
    }
  }, [activeTab, stationId, isAdminOrAbove, notify]);

  const runAction = async (fn: () => Promise<unknown>, successMessage: string) => {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setSaving(true);
    try {
      await fn();
      await onDataChanged();
      notify('success', successMessage);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      actionInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleSaveModuleSettings = async () => {
    if (!isSuperAdmin || moduleSaveInFlightRef.current || savingModules) return;
    moduleSaveInFlightRef.current = true;
    setSavingModules(true);
    setModuleSaveSuccess(null);
    setModuleSaveError(null);
    try {
      const attemptKey = `mod_${stationId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await saveStationModules(
        stationId,
        modules,
        effectiveRole,
        'Super Admin H. Modules toggle update',
        attemptKey,
        { uid: userProfile.uid, displayName: userProfile.displayName }
      );
      setModules(res.modules);
      await onDataChanged();
      const versionTag = typeof res.configVersion === 'number' ? ` (v${res.configVersion})` : '';
      const summaryMsg = res.unchanged
        ? `Module settings are already up to date${versionTag}. Lubricants: ${
            res.modules.lubricants ? 'ENABLED' : 'DISABLED'
          } · Credit Ledger: ${res.modules.creditLedger ? 'ENABLED' : 'DISABLED'}.`
        : `Module settings saved${versionTag}. Lubricants: ${
            res.modules.lubricants ? 'ENABLED' : 'DISABLED'
          } · Credit Ledger: ${res.modules.creditLedger ? 'ENABLED' : 'DISABLED'}.`;
      setModuleSaveSuccess(summaryMsg);
      notify('success', summaryMsg);
    } catch (err) {
      const guided = resolveGuidedError(err, {
        role: effectiveRole,
        screen: 'superAdmin',
        operation: 'updateStationModulesSuperAdminOnly',
        modules,
        roleModuleAccess,
        adminTabVisibility,
      });
      setModuleSaveError(guided);
      recordSystemError({
        stationId,
        screen: 'superAdmin',
        operation: 'updateStationModulesSuperAdminOnly',
        message: `[${guided.code} | ${guided.refId}] ${guided.title}: ${guided.diagnosticSummary}`,
        severity: guided.severity === 'critical' ? 'critical' : guided.severity === 'warning' ? 'warning' : 'error',
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
    } finally {
      moduleSaveInFlightRef.current = false;
      setSavingModules(false);
    }
  };

  const handleSaveStation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditMasterFields) {
      notify('error', 'Configuration fields require Admin or Super Admin access.');
      return;
    }
    void runAction(
      () =>
        saveStationDetails(
          {
            stationId,
            name: stationName,
            address: stationAddress,
            phone: stationPhone,
            email: stationEmail,
            businessDetails,
            oilCompany,
            dealerCode,
          },
          userProfile.uid,
          userProfile.displayName,
          effectiveRole
        ),
      'Station details saved in Firestore.'
    );
  };

  const handleWorkbookFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseAndValidate17Dec2026Workbook(buf, file.name);
      setWorkbookBuffer(buf);
      setWorkbookFileName(file.name);
      setWorkbookPreview(parsed);
      notify(
        parsed.reconciliation.matched ? 'success' : 'warning',
        `Parsed "${file.name}" (SHA-256 ${parsed.sha256Checksum.slice(0, 12)}…) · Expected Cash ₹${parsed.retail.workbookExpectedCash.toFixed(2)} · Physical ₹${parsed.retail.physicalCashTotal.toFixed(2)} · Lubes ₹${parsed.lubes.grandTotal.toFixed(2)}`
      );
    } catch (err) {
      setWorkbookBuffer(null);
      setWorkbookPreview(null);
      notify('error', parseFriendlyError(err));
    }
  };

  const handleImportWorkbookBaseline = async () => {
    if (!isAdminOrAbove || !workbookBuffer) return;
    setSaving(true);
    try {
      const res = await import17Dec2026WorkbookBaseline({
        stationId,
        fileBuffer: workbookBuffer,
        fileName: workbookFileName || '17.12.2026.xlsx',
        reason: loaderReason.trim() || 'Import verified 17.12.2026.xlsx workbook baseline',
        dryRun: false,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setLoaderHistory(await fetchLoaderHistory(stationId));
      setLoaderReason('');
      notify(
        'success',
        `Imported "${res.parsed.fileName}" (SHA-256 ${res.parsed.sha256Checksum.slice(0, 12)}): created ${res.wouldCreateCount}, preserved ${res.wouldSkipCount} existing docs.`
      );
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleExecuteReferenceLoader = async () => {
    if (!isAdminOrAbove) {
      notify('error', 'Admin or Super Admin access required to record baseline metadata snapshot.');
      return;
    }
    setSaving(true);
    try {
      const rec = await recordBaselineMetadataSnapshot({
        stationId,
        reason: loaderReason.trim(),
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setLoaderHistory(await fetchLoaderHistory(stationId));
      setLoaderModalOpen(false);
      setLoaderReason('');
      notify(
        'success',
        `Metadata-only snapshot recorded (v${rec.newVersion}): initialized ${rec.createdCount} missing config docs, preserved ${rec.skippedExistingCount} existing docs.`
      );
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Role Context Hero Banner */}
      <ScreenHeroBanner
        title={isSuperAdmin ? 'Super Admin Console — Full System Authority' : 'Admin Panel — Station Administration'}
        subtitle={
          isSuperAdmin
            ? 'Full access including H. Modules, Report Configuration (16 Reports), System Error Log, Roles & Responsibilities, 17-12-2026 Reference Loader, and full master CRUD.'
            : 'Station administration covering Station Master, System Error Log, 17-12-2026 Reference Loader, Roles & Responsibilities, and Shared Staff Management — H. Modules, Report Configuration (16 Reports), and Super Admin identity controls are reserved exclusively for Super Admin.'
        }
        icon={ShieldCheck}
        tone={isSuperAdmin ? 'indigo' : 'amber'}
        image="station"
        imageAlt="FuelVision 360 station administration console"
        actions={
          !canEditMasterFields ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-500/20 border border-amber-400/40 text-amber-100 rounded-lg text-xs font-semibold">
              <Lock className="w-3.5 h-3.5" /> Protected Config Fields: Super Admin Editable Only
            </span>
          ) : undefined
        }
      />

      {/* Super Admin First-Time Station Setup Card */}
      {!masterData.station && isSuperAdmin && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl p-5 space-y-4">
          <div className="space-y-1 max-w-2xl">
            <h2 className="font-display text-base font-bold text-amber-950 dark:text-amber-100">
              Initialize Station Master Data
            </h2>
            <p className="text-xs text-amber-900 dark:text-amber-200">
              Enter the fuel station name for this deployment. This creates MS/HSD products, 20,000 L tanks, dispensers, nozzles, shifts, payment modes, expense categories, and the 16-report registry (Lubricants &amp; Credit Ledger disabled by default).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={initStationName}
              onChange={(e) => setInitStationName(e.target.value)}
              placeholder="Enter station name (e.g., Highway Energy Fuels)"
              aria-label="Station Name for Initial Setup"
              className="flex-1 min-w-[240px] max-w-md px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-md text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                const chosenName = initStationName.trim() || 'My Fuel Station';
                void runAction(
                  () =>
                    initializeDefaultStationMasterData(
                      userProfile.uid,
                      userProfile.displayName,
                      stationId,
                      effectiveRole,
                      undefined,
                      chosenName
                    ),
                  `${chosenName} master data initialized.`
                );
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              <Database className="w-4 h-4" />
              {saving ? 'Initializing...' : 'Initialize Station Master Data'}
            </button>
          </div>
        </div>
      )}

      {/* Vertical Colourful Super Admin Console Layout (Sidebar Nav + Active Workspace) */}
      <div className="grid grid-cols-1 lg:grid-cols-[276px_minmax(0,1fr)] gap-5 items-start">
        {/* Mobile Collapsible Vertical Menu Trigger */}
        <div className="lg:hidden">
          {(() => {
            const currentTabMeta = visibleTabs.find((t) => t.id === activeTab) || visibleTabs[0];
            const ActiveIcon = currentTabMeta?.icon || Settings;
            return (
              <button
                type="button"
                onClick={() => setMobileNavOpen((prev) => !prev)}
                aria-expanded={mobileNavOpen}
                className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-left shadow-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${currentTabMeta?.activeIconBoxClass || 'bg-slate-900 text-white'}`}>
                    <ActiveIcon className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Console Section
                    </div>
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                      {currentTabMeta?.label || 'Station Details'}
                    </div>
                  </div>
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-slate-500 transition-transform shrink-0 ${mobileNavOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
            );
          })()}
        </div>

        {/* Vertical Left Sidebar Rail with Colourful Icons */}
        <nav
          aria-label="Super Admin Console Navigation"
          data-testid="super-admin-vertical-nav"
          className={`${
            mobileNavOpen ? 'block' : 'hidden'
          } lg:block lg:sticky lg:top-20 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-4 shadow-xs`}
        >
          {ADMIN_NAV_GROUPS.map((group) => {
            const groupTabs = visibleTabs.filter((t) => t.group === group.id);
            if (groupTabs.length === 0) return null;
            return (
              <div key={group.id} className="space-y-1">
                <div className="px-2.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {group.label}
                </div>
                <div className="space-y-1">
                  {groupTabs.map((t) => {
                    const TabIcon = t.icon;
                    const isActive = activeTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        data-testid={`admin-tab-${t.id}`}
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => {
                          setActiveTab(t.id);
                          setMobileNavOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 text-xs rounded-lg border transition-all text-left ${
                          isActive
                            ? `${t.activeRowClass} font-semibold shadow-xs`
                            : 'border-transparent text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 hover:text-slate-950 dark:hover:text-white font-medium'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                              isActive ? t.activeIconBoxClass : t.iconBoxClass
                            }`}
                          >
                            <TabIcon className="w-3.5 h-3.5" aria-hidden="true" />
                          </span>
                          <span className="truncate">{t.label}</span>
                        </span>
                        {t.id === 'errorLog' && errorLogs.length > 0 && (
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-bold rounded-md font-num shrink-0 ${
                              isActive
                                ? 'bg-rose-600 text-white'
                                : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {errorLogs.length}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* Right Active Tab Workspace Column */}
        <div className="min-w-0 space-y-6">

      {/* A. Station Details */}
      {activeTab === 'station' && (
        <form onSubmit={handleSaveStation} className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <h2 className="font-display text-base font-bold text-slate-900">A. Station Details</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Station Name *</label>
              <input
                type="text"
                required
                disabled={!canEditMasterFields}
                value={stationName}
                onChange={(e) => setStationName(e.target.value)}
                placeholder="Enter your fuel station name"
                className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Displayed across the sidebar, operational headers, and all 16 audit reports.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Oil Marketing Company</label>
              <input
                type="text"
                disabled={!canEditMasterFields}
                value={oilCompany}
                onChange={(e) => setOilCompany(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Contact Phone</label>
              <input
                type="text"
                disabled={!canEditMasterFields}
                value={stationPhone}
                onChange={(e) => setStationPhone(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Contact Email</label>
              <input
                type="email"
                disabled={!canEditMasterFields}
                value={stationEmail}
                onChange={(e) => setStationEmail(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Dealer Code</label>
              <input
                type="text"
                disabled={!canEditMasterFields}
                value={dealerCode}
                onChange={(e) => setDealerCode(e.target.value)}
                className="w-full px-3 py-2 font-num border border-slate-300 rounded-md disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Business Details</label>
              <input
                type="text"
                disabled={!canEditMasterFields}
                value={businessDetails}
                onChange={(e) => setBusinessDetails(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Address</label>
              <textarea
                rows={2}
                disabled={!canEditMasterFields}
                value={stationAddress}
                onChange={(e) => setStationAddress(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              />
            </div>
          </div>
          {canEditMasterFields && (
            <div className="flex justify-end">
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md">
                <Save className="w-3.5 h-3.5" /> Save Station Details
              </button>
            </div>
          )}
        </form>
      )}

      {/* B. Fuel Products */}
      {activeTab === 'products' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">B. Fuel Products (MS &amp; HSD)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Super Admin can edit product display names, units, active rates, and enable/disable fuel products. For dated rate revisions with audit history, use D. Fuel Rates.
            </p>
          </div>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.fuelProducts.map((p: FuelProduct) => {
              const isEditing = editingFuelProdId === p.id;
              return (
                <div key={p.id} className="p-4 text-xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="font-semibold text-sm text-slate-900">
                        {p.code} — {p.name}
                      </div>
                      <div className="font-num text-slate-500">
                        Rate: {formatINR(p.currentRate)} / {p.unit} ·{' '}
                        <span className={p.active ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                          {p.active ? 'ENABLED' : 'DISABLED'}
                        </span>
                      </div>
                    </div>
                    {canEditMasterFields && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => {
                            if (isEditing) {
                              setEditingFuelProdId(null);
                            } else {
                              setEditingFuelProdId(p.id);
                              setFuelProdName(p.name);
                              setFuelProdUnit(p.unit || 'Litres');
                              setFuelProdRate(String(p.currentRate));
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium rounded-md border border-slate-300 hover:bg-slate-50"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                          {isEditing ? 'Cancel' : 'Edit'}
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            void runAction(
                              () => saveFuelProduct({ ...p, active: !p.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                              `${p.code} ${!p.active ? 'enabled' : 'disabled'}.`
                            )
                          }
                          className="px-3 py-1.5 font-medium rounded-md border border-slate-300 hover:bg-slate-50"
                        >
                          {p.active ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    )}
                  </div>
                  {isEditing && canEditMasterFields && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void runAction(async () => {
                          await saveFuelProduct(
                            {
                              ...p,
                              name: fuelProdName.trim() || p.name,
                              unit: fuelProdUnit.trim() || 'Litres',
                              currentRate: Number(fuelProdRate) || p.currentRate,
                            },
                            userProfile.uid,
                            userProfile.displayName,
                            effectiveRole
                          );
                          setEditingFuelProdId(null);
                        }, `Updated ${p.code} product details.`);
                      }}
                      className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100"
                    >
                      <input
                        type="text"
                        required
                        value={fuelProdName}
                        onChange={(e) => setFuelProdName(e.target.value)}
                        placeholder="Product Name"
                        className="sm:col-span-2 px-2.5 py-1.5 border border-slate-300 rounded"
                      />
                      <input
                        type="text"
                        required
                        value={fuelProdUnit}
                        onChange={(e) => setFuelProdUnit(e.target.value)}
                        placeholder="Unit (Litres)"
                        className="px-2.5 py-1.5 border border-slate-300 rounded"
                      />
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={fuelProdRate}
                          onChange={(e) => setFuelProdRate(e.target.value)}
                          placeholder="Rate (₹)"
                          className="flex-1 px-2.5 py-1.5 font-num border border-slate-300 rounded"
                        />
                        <button type="submit" disabled={saving} className="px-3 py-1.5 font-semibold text-white bg-slate-900 rounded">
                          Save
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Lubricants Catalog */}
      {activeTab === 'lubricantsCatalog' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">Lubricants Catalog (Independent Stock SKUs)</h2>
              <p className="text-slate-500 mt-0.5">
                Add, edit, enable/disable, or delete lubricant SKUs. Opening stock and MRP preserve the 17-12-2026 baseline unless explicitly edited by Super Admin.
              </p>
            </div>
            {editingLubeId && (
              <button
                type="button"
                onClick={() => {
                  setEditingLubeId(null);
                  setLubeSku('');
                  setLubeName('');
                  setLubePack('1 L');
                  setLubeUnit('Units');
                  setLubeMrp('');
                  setLubeOpening('0');
                  setLubeActive(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
              >
                <X className="w-3.5 h-3.5" /> Cancel Edit
              </button>
            )}
          </div>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  const existingLube = editingLubeId
                    ? masterData.lubricantProducts.find((x) => x.id === editingLubeId)
                    : null;
                  await saveLubricantProduct(
                    {
                      id: editingLubeId || undefined,
                      stationId,
                      skuCode: lubeSku.trim() || existingLube?.skuCode || `SKU-${Date.now().toString().slice(-4)}`,
                      name: lubeName.trim(),
                      packSize: lubePack.trim() || '1 L',
                      unit: lubeUnit.trim() || 'Units',
                      mrp: Number(lubeMrp),
                      openingStock: Number(lubeOpening) || 0,
                      baselineDate: existingLube?.baselineDate,
                      isBaselineRecord: existingLube?.isBaselineRecord,
                      recordVersion: existingLube?.recordVersion,
                      active: editingLubeId ? lubeActive : true,
                    },
                    userProfile.uid,
                    userProfile.displayName,
                    effectiveRole
                  );
                  setEditingLubeId(null);
                  setLubeSku('');
                  setLubeName('');
                  setLubePack('1 L');
                  setLubeUnit('Units');
                  setLubeMrp('');
                  setLubeOpening('0');
                  setLubeActive(true);
                }, editingLubeId ? 'Lubricant SKU updated.' : 'Lubricant SKU added.');
              }}
              className="grid grid-cols-1 sm:grid-cols-7 gap-2"
            >
              <input type="text" required value={lubeSku} onChange={(e) => setLubeSku(e.target.value)} placeholder="SKU Code *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="text" required value={lubeName} onChange={(e) => setLubeName(e.target.value)} placeholder="Product Name (e.g., HP SKUTEX 800 ML) *" className="sm:col-span-2 px-2.5 py-2 border border-slate-300 rounded" />
              <input type="text" required value={lubePack} onChange={(e) => setLubePack(e.target.value)} placeholder="Pack Size" className="px-2.5 py-2 border border-slate-300 rounded" />
              <input type="number" step="0.01" min="0" required value={lubeMrp} onChange={(e) => setLubeMrp(e.target.value)} placeholder="MRP (₹) *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="number" step="0.001" min="0" required value={lubeOpening} onChange={(e) => setLubeOpening(e.target.value)} placeholder="Opening Qty" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <button type="submit" disabled={saving} className="px-3 py-2 font-semibold text-white bg-slate-900 rounded">
                {editingLubeId ? 'Update SKU' : 'Add SKU'}
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.lubricantProducts.map((p: LubricantProduct) => (
              <div key={p.id} className="p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="font-num font-semibold text-slate-900">{p.skuCode || p.id}</span> ·{' '}
                  <span className="font-medium text-slate-900">{p.name}</span> ({p.packSize || '—'}) · MRP{' '}
                  <strong className="font-num">{formatINR(p.mrp)}</strong> · Opening:{' '}
                  <span className="font-num">{p.openingStock}</span>{' '}
                  <span className={`ml-1.5 font-semibold ${p.active ? 'text-emerald-700' : 'text-red-700'}`}>
                    {p.active ? 'ACTIVE' : 'DISABLED'}
                  </span>
                </div>
                {canEditMasterFields && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setEditingLubeId(p.id);
                        setLubeSku(p.skuCode || '');
                        setLubeName(p.name);
                        setLubePack(p.packSize || '1 L');
                        setLubeUnit(p.unit || 'Units');
                        setLubeMrp(String(p.mrp));
                        setLubeOpening(String(p.openingStock));
                        setLubeActive(p.active);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      <Edit2 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void runAction(
                          () => saveLubricantProduct({ ...p, active: !p.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                          `${p.name} ${!p.active ? 'enabled' : 'disabled'}.`
                        )
                      }
                      className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      {p.active ? 'Disable' : 'Enable'}
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setDeleteTarget({ collectionName: 'lubricantProducts', id: p.id, label: p.name })}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-red-700 rounded hover:bg-red-50"
                        title="Delete SKU"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {masterData.lubricantProducts.length === 0 && (
              <div className="p-4 text-slate-500">No lubricant SKUs configured yet.</div>
            )}
          </div>
        </div>
      )}

      {/* C. Dispensers & Nozzles */}
      {activeTab === 'dispensers' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-bold text-slate-900">Dispensers</h2>
              {editingDispId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingDispId(null);
                    setDispCode('');
                    setDispName('');
                    setDispActive(true);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-slate-600"
                >
                  <X className="w-3 h-3" /> Cancel
                </button>
              )}
            </div>
            {canEditMasterFields && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction(async () => {
                    await saveDispenser(
                      {
                        id: editingDispId || undefined,
                        stationId,
                        code: dispCode.trim(),
                        name: dispName.trim(),
                        active: editingDispId ? dispActive : true,
                      },
                      userProfile.uid,
                      userProfile.displayName,
                      effectiveRole
                    );
                    setEditingDispId(null);
                    setDispCode('');
                    setDispName('');
                    setDispActive(true);
                  }, editingDispId ? 'Dispenser updated.' : 'Dispenser added.');
                }}
                className="flex gap-2"
              >
                <input type="text" required value={dispCode} onChange={(e) => setDispCode(e.target.value)} placeholder="DU-03" className="w-28 px-2.5 py-1.5 border border-slate-300 rounded font-num" />
                <input type="text" required value={dispName} onChange={(e) => setDispName(e.target.value)} placeholder="Dispenser Name" className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded" />
                <button type="submit" disabled={saving} className="px-3 py-1.5 font-semibold text-white bg-slate-900 rounded">
                  {editingDispId ? 'Update' : 'Add'}
                </button>
              </form>
            )}
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
              {masterData.dispensers.map((d: Dispenser) => (
                <div key={d.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="font-num text-slate-900">{d.code}</strong> · {d.name}{' '}
                    <span className={`ml-1.5 font-semibold ${d.active ? 'text-emerald-700' : 'text-red-700'}`}>
                      {d.active ? 'Active' : 'Disabled'}
                    </span>
                  </div>
                  {canEditMasterFields && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          setEditingDispId(d.id);
                          setDispCode(d.code);
                          setDispName(d.name);
                          setDispActive(d.active);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                      >
                        <Edit2 className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() =>
                          void runAction(
                            () => saveDispenser({ ...d, active: !d.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                            `Dispenser ${d.code} ${!d.active ? 'enabled' : 'disabled'}.`
                          )
                        }
                        className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                      >
                        {d.active ? 'Disable' : 'Enable'}
                      </button>
                      {isSuperAdmin && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => setDeleteTarget({ collectionName: 'dispensers', id: d.id, label: `${d.code} (${d.name})` })}
                          className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-red-700 rounded hover:bg-red-50"
                        >
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-bold text-slate-900">Nozzles</h2>
              {editingNozId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingNozId(null);
                    setNozNumber('');
                    setNozProduct('MS');
                    setNozTankId('');
                    setNozMeterCap('999999.99');
                    setNozActive(true);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-slate-600"
                >
                  <X className="w-3 h-3" /> Cancel
                </button>
              )}
            </div>
            {canEditMasterFields && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const disp = masterData.dispensers.find((d) => d.id === nozDispenserId);
                  if (!disp) return;
                  void runAction(async () => {
                    await saveNozzle(
                      {
                        id: editingNozId || undefined,
                        stationId,
                        dispenserId: disp.id,
                        dispenserName: disp.name,
                        nozzleNumber: nozNumber.trim(),
                        productCode: nozProduct,
                        tankId: nozTankId || undefined,
                        meterCapacity: Number(nozMeterCap) || 999999.99,
                        active: editingNozId ? nozActive : true,
                      },
                      userProfile.uid,
                      userProfile.displayName,
                      effectiveRole
                    );
                    setEditingNozId(null);
                    setNozNumber('');
                    setNozTankId('');
                    setNozMeterCap('999999.99');
                    setNozActive(true);
                  }, editingNozId ? 'Nozzle updated.' : 'Nozzle added.');
                }}
                className="grid grid-cols-1 sm:grid-cols-3 gap-2"
              >
                <select value={nozDispenserId} onChange={(e) => setNozDispenserId(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded">
                  {masterData.dispensers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                <input type="text" required value={nozNumber} onChange={(e) => setNozNumber(e.target.value)} placeholder="N5 (MS)" className="px-2 py-1.5 border border-slate-300 rounded" />
                <div className="flex gap-1">
                  <select value={nozProduct} onChange={(e) => setNozProduct(e.target.value as FuelProductCode)} className="flex-1 px-2 py-1.5 border border-slate-300 rounded">
                    <option value="MS">MS</option>
                    <option value="HSD">HSD</option>
                  </select>
                  <button type="submit" disabled={saving} className="px-3 py-1.5 font-semibold text-white bg-slate-900 rounded">
                    {editingNozId ? 'Update' : 'Add'}
                  </button>
                </div>
                {masterData.tanks.length > 0 && (
                  <select
                    value={nozTankId}
                    onChange={(e) => setNozTankId(e.target.value)}
                    aria-label="Select Linked Tank"
                    className="sm:col-span-2 px-2 py-1.5 border border-slate-300 rounded"
                  >
                    <option value="">Select Linked Tank</option>
                    {masterData.tanks.map((t) => (
                      <option key={t.id} value={t.id}>{t.tankCode} · {t.name} ({t.productCode})</option>
                    ))}
                  </select>
                )}
                <input
                  type="number"
                  step="0.01"
                  min="1000"
                  value={nozMeterCap}
                  onChange={(e) => setNozMeterCap(e.target.value)}
                  placeholder="Meter Cap (999999.99)"
                  title="Rollover Meter Capacity"
                  className="px-2 py-1.5 font-num border border-slate-300 rounded"
                />
              </form>
            )}
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
              {masterData.nozzles.map((n: Nozzle) => {
                const linkedTank = n.tankId ? masterData.tanks.find((t) => t.id === n.tankId) : undefined;
                const sameProductTankCount = masterData.tanks.filter(
                  (t) => t.productCode === n.productCode && t.active !== false
                ).length;
                const needsTankLink = n.active !== false && !linkedTank && sameProductTankCount > 1;
                return (
                <div key={n.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-1">
                    <div>
                      <strong className="text-slate-900">{n.nozzleNumber}</strong> · {n.dispenserName} ({n.productCode})
                      {n.meterCapacity ? <span className="text-slate-500 font-num"> · Cap {n.meterCapacity}</span> : null}{' '}
                      <span className={`ml-1.5 font-semibold ${n.active ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                        {n.active ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {linkedTank ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-medium">
                          Linked Tank: {linkedTank.name} ({linkedTank.productCode})
                        </span>
                      ) : needsTankLink ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-semibold">
                          No tank linked — click Edit to choose a {n.productCode} tank
                        </span>
                      ) : (
                        <span className="text-slate-500">Auto-linked to single {n.productCode} tank</span>
                      )}
                    </div>
                  </div>
                  {canEditMasterFields && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          setEditingNozId(n.id);
                          setNozDispenserId(n.dispenserId);
                          setNozNumber(n.nozzleNumber);
                          setNozProduct(n.productCode);
                          setNozTankId(n.tankId || '');
                          setNozMeterCap(String(n.meterCapacity ?? 999999.99));
                          setNozActive(n.active);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                      >
                        <Edit2 className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() =>
                          void runAction(
                            () => saveNozzle({ ...n, active: !n.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                            `Nozzle ${n.nozzleNumber} ${!n.active ? 'enabled' : 'disabled'}.`
                          )
                        }
                        className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                      >
                        {n.active ? 'Disable' : 'Enable'}
                      </button>
                      {isSuperAdmin && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => setDeleteTarget({ collectionName: 'nozzles', id: n.id, label: n.nozzleNumber })}
                          className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-red-700 rounded hover:bg-red-50"
                        >
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Fuel Tanks */}
      {activeTab === 'tanks' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">Fuel Tanks (Capacity Master — e.g., 20,000 L)</h2>
              <p className="text-slate-500 mt-0.5">
                Tank capacity configured here enforces physical dip bounds and blocks abnormal tanker receipt anomalies (e.g., 10,12,000.47 L on a 20,000 L tank).
              </p>
            </div>
            {editingTankId && (
              <button
                type="button"
                onClick={() => {
                  setEditingTankId(null);
                  setTankCode('');
                  setTankName('');
                  setTankProduct('MS');
                  setTankCapacity('20000');
                  setTankOpening('0');
                  setTankMinSafe('2000');
                  setTankActive(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700"
              >
                <X className="w-3.5 h-3.5" /> Cancel Edit
              </button>
            )}
          </div>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const existingTank = editingTankId ? masterData.tanks.find((x) => x.id === editingTankId) : null;
                void runAction(async () => {
                  await saveFuelTank(
                    {
                      id: editingTankId || undefined,
                      stationId,
                      tankCode: tankCode.trim(),
                      name: tankName.trim(),
                      productCode: tankProduct,
                      capacityLitres: Number(tankCapacity),
                      openingBookStock: Number(tankOpening) || 0,
                      minSafeLevelLitres: Number(tankMinSafe) || 2000,
                      recordVersion: existingTank?.recordVersion,
                      active: editingTankId ? tankActive : true,
                    },
                    userProfile.uid,
                    userProfile.displayName,
                    effectiveRole
                  );
                  setEditingTankId(null);
                  setTankCode('');
                  setTankName('');
                  setTankCapacity('20000');
                  setTankOpening('0');
                  setTankMinSafe('2000');
                  setTankActive(true);
                }, editingTankId ? 'Fuel tank updated.' : 'Fuel tank added.');
              }}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-[minmax(140px,1.2fr)_minmax(145px,1.4fr)_minmax(82px,0.7fr)_minmax(108px,1fr)_minmax(118px,1fr)_minmax(104px,1fr)_auto] gap-3 items-end"
            >
              <div className="min-w-0">
                <label htmlFor="tank-code-input" className="block text-xs font-medium text-slate-700 mb-1 whitespace-nowrap">
                  Tank Code *
                </label>
                <input
                  id="tank-code-input"
                  type="text"
                  required
                  value={tankCode}
                  onChange={(e) => setTankCode(e.target.value)}
                  placeholder="e.g., TANK-MS-02"
                  className="w-full min-w-[135px] px-2.5 py-2 border border-slate-300 rounded font-num"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="tank-name-input" className="block text-xs font-medium text-slate-700 mb-1 whitespace-nowrap">
                  Tank Name *
                </label>
                <input
                  id="tank-name-input"
                  type="text"
                  required
                  value={tankName}
                  onChange={(e) => setTankName(e.target.value)}
                  placeholder="Tank Name"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="tank-product-select" className="block text-xs font-medium text-slate-700 mb-1 whitespace-nowrap">
                  Product
                </label>
                <select
                  id="tank-product-select"
                  value={tankProduct}
                  onChange={(e) => setTankProduct(e.target.value as FuelProductCode)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded"
                >
                  <option value="MS">MS</option>
                  <option value="HSD">HSD</option>
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="tank-capacity-input" className="block text-xs font-medium text-slate-700 mb-1 whitespace-nowrap">
                  Capacity (L) *
                </label>
                <input
                  id="tank-capacity-input"
                  type="number"
                  min="1"
                  required
                  value={tankCapacity}
                  onChange={(e) => setTankCapacity(e.target.value)}
                  placeholder="20000"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-num"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="tank-opening-input" className="block text-xs font-medium text-slate-700 mb-1 whitespace-nowrap">
                  Opening Stock (L) *
                </label>
                <input
                  id="tank-opening-input"
                  type="number"
                  min="0"
                  required
                  value={tankOpening}
                  onChange={(e) => setTankOpening(e.target.value)}
                  placeholder="0"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-num"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="tank-min-alert-input" className="block text-xs font-medium text-slate-700 mb-1 whitespace-nowrap">
                  Min Alert (L)
                </label>
                <input
                  id="tank-min-alert-input"
                  type="number"
                  min="0"
                  value={tankMinSafe}
                  onChange={(e) => setTankMinSafe(e.target.value)}
                  placeholder="2000"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-num"
                />
              </div>
              <button
                type="submit"
                disabled={saving}
                className="w-full xl:w-auto px-3.5 py-2 font-semibold text-white bg-slate-900 rounded whitespace-nowrap hover:bg-slate-800 transition-colors"
              >
                {editingTankId ? 'Update Tank' : 'Add Tank'}
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.tanks.map((t: FuelTank) => (
              <div key={t.id} className="p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <strong className="font-num text-slate-900">{t.tankCode}</strong> · {t.name} ({t.productCode}) · Capacity:{' '}
                  <strong className="font-num">{t.capacityLitres.toLocaleString('en-IN')} L</strong> · Opening:{' '}
                  <span className="font-num">{t.openingBookStock.toLocaleString('en-IN')} L</span>{' '}
                  <span className={`ml-1.5 font-semibold ${t.active ? 'text-emerald-700' : 'text-red-700'}`}>
                    {t.active ? 'Active' : 'Disabled'}
                  </span>
                </div>
                {canEditMasterFields && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setEditingTankId(t.id);
                        setTankCode(t.tankCode);
                        setTankName(t.name);
                        setTankProduct(t.productCode);
                        setTankCapacity(String(t.capacityLitres));
                        setTankOpening(String(t.openingBookStock));
                        setTankMinSafe(String(t.minSafeLevelLitres ?? 2000));
                        setTankActive(t.active);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      <Edit2 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void runAction(
                          () => saveFuelTank({ ...t, active: !t.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                          `Tank ${t.tankCode} ${!t.active ? 'enabled' : 'disabled'}.`
                        )
                      }
                      className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      {t.active ? 'Disable' : 'Enable'}
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setDeleteTarget({ collectionName: 'tanks', id: t.id, label: `${t.tankCode} (${t.name})` })}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-red-700 rounded hover:bg-red-50"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* D. Fuel Rates */}
      {activeTab === 'rates' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5 text-xs">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">D. Fuel Rates &amp; Effective-Date History</h2>
            <p className="text-slate-500 mt-0.5">
              Post new MS/HSD selling rates effective from any business date. Historical rate entries are append-only so earlier dates never lose their original rate.
            </p>
          </div>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const prod = masterData.fuelProducts.find((p) => p.id === rateProductId);
                if (!prod) return;
                void runAction(async () => {
                  await updateFuelRateWithHistory({
                    stationId,
                    product: prod,
                    newRate: Number(rateValue),
                    effectiveDate: rateDate,
                    remarks: rateRemarks,
                    actorUid: userProfile.uid,
                    actorName: userProfile.displayName,
                    actorRole: effectiveRole,
                  });
                  setRateValue('');
                  setRateRemarks('');
                }, `${prod.code} rate updated.`);
              }}
              className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
            >
              <select value={rateProductId} onChange={(e) => setRateProductId(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-md">
                {masterData.fuelProducts.map((p) => <option key={p.id} value={p.id}>{p.code} ({formatINR(p.currentRate)})</option>)}
              </select>
              <input type="number" step="0.01" min="0.01" required value={rateValue} onChange={(e) => setRateValue(e.target.value)} placeholder="New Rate (₹/L)" className="px-3 py-2 font-num border border-slate-300 rounded-md" />
              <input type="date" required value={rateDate} onChange={(e) => setRateDate(e.target.value)} className="px-3 py-2 font-num border border-slate-300 rounded-md" />
              <input type="text" value={rateRemarks} onChange={(e) => setRateRemarks(e.target.value)} placeholder="Price revision note" className="px-3 py-2 border border-slate-300 rounded-md" />
              <button type="submit" disabled={saving} className="px-4 py-2 font-semibold text-white bg-slate-900 rounded-md">Update Rate</button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.rateHistory.map((h) => (
              <div key={h.id} className="p-3 flex justify-between">
                <span><strong className="font-num">{formatDateDDMMYYYY(h.effectiveDate)}</strong> · {h.productCode} · {h.remarks || '—'}</span>
                <strong className="font-num">{formatINR(h.rate)}/L</strong>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* E. Shifts */}
      {activeTab === 'shifts' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-slate-900">E. Operational Shifts</h2>
            {editingShiftId && (
              <button
                type="button"
                onClick={() => {
                  setEditingShiftId(null);
                  setShiftName('');
                  setShiftStart('06:00');
                  setShiftEnd('14:00');
                  setShiftActive(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700"
              >
                <X className="w-3.5 h-3.5" /> Cancel Edit
              </button>
            )}
          </div>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await saveShift(
                    {
                      id: editingShiftId || undefined,
                      stationId,
                      name: shiftName.trim(),
                      startTime: shiftStart,
                      endTime: shiftEnd,
                      active: editingShiftId ? shiftActive : true,
                    },
                    userProfile.uid,
                    userProfile.displayName,
                    effectiveRole
                  );
                  setEditingShiftId(null);
                  setShiftName('');
                  setShiftStart('06:00');
                  setShiftEnd('14:00');
                  setShiftActive(true);
                }, editingShiftId ? 'Shift updated.' : 'Shift added.');
              }}
              className="flex flex-wrap gap-2"
            >
              <input type="text" required value={shiftName} onChange={(e) => setShiftName(e.target.value)} placeholder="Shift Name" className="flex-1 px-3 py-2 border border-slate-300 rounded" />
              <input type="time" value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} className="px-3 py-2 font-num border border-slate-300 rounded" />
              <input type="time" value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} className="px-3 py-2 font-num border border-slate-300 rounded" />
              <button type="submit" disabled={saving} className="px-4 py-2 font-semibold text-white bg-slate-900 rounded">
                {editingShiftId ? 'Update Shift' : 'Add Shift'}
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.shifts.map((s: Shift) => (
              <div key={s.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-slate-900">{s.name}</strong> ({s.startTime}–{s.endTime}){' '}
                  <span className={`ml-1.5 font-semibold ${s.active ? 'text-emerald-700' : 'text-red-700'}`}>
                    {s.active ? 'Active' : 'Disabled'}
                  </span>
                </div>
                {canEditMasterFields && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setEditingShiftId(s.id);
                        setShiftName(s.name);
                        setShiftStart(s.startTime);
                        setShiftEnd(s.endTime);
                        setShiftActive(s.active);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      <Edit2 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void runAction(
                          () => saveShift({ ...s, active: !s.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                          `Shift ${s.name} ${!s.active ? 'enabled' : 'disabled'}.`
                        )
                      }
                      className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      {s.active ? 'Disable' : 'Enable'}
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setDeleteTarget({ collectionName: 'shifts', id: s.id, label: s.name })}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-red-700 rounded hover:bg-red-50"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* F. Payment Modes */}
      {activeTab === 'paymentModes' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-slate-900">F. Payment Modes</h2>
            {editingPmId && (
              <button
                type="button"
                onClick={() => {
                  setEditingPmId(null);
                  setPmName('');
                  setPmCategory('digital');
                  setPmReqRef(true);
                  setPmTrackBank(true);
                  setPmActive(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700"
              >
                <X className="w-3.5 h-3.5" /> Cancel Edit
              </button>
            )}
          </div>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await savePaymentMode(
                    {
                      id: editingPmId || undefined,
                      stationId,
                      name: pmName.trim(),
                      category: pmCategory,
                      requiresReference: pmReqRef,
                      trackBankSettlement: pmCategory === 'digital' ? pmTrackBank : false,
                      active: editingPmId ? pmActive : true,
                    },
                    userProfile.uid,
                    userProfile.displayName,
                    effectiveRole
                  );
                  setEditingPmId(null);
                  setPmName('');
                  setPmCategory('digital');
                  setPmReqRef(true);
                  setPmTrackBank(true);
                  setPmActive(true);
                }, editingPmId ? 'Payment mode updated.' : 'Payment mode added.');
              }}
              className="grid grid-cols-1 md:grid-cols-4 gap-2"
            >
              <input type="text" required value={pmName} onChange={(e) => setPmName(e.target.value)} placeholder="Mode Name" className="px-3 py-2 border border-slate-300 rounded" />
              <select value={pmCategory} onChange={(e) => setPmCategory(e.target.value as PaymentModeCategory)} className="px-3 py-2 border border-slate-300 rounded">
                <option value="cash">Cash</option>
                <option value="digital">Digital</option>
                <option value="credit">Credit</option>
              </select>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={pmReqRef} onChange={(e) => setPmReqRef(e.target.checked)} /> Require Ref
                {pmCategory === 'digital' && (
                  <span className="ml-2 inline-flex items-center gap-1">
                    <input type="checkbox" checked={pmTrackBank} onChange={(e) => setPmTrackBank(e.target.checked)} /> Track UTR
                  </span>
                )}
              </label>
              <button type="submit" disabled={saving} className="px-4 py-2 font-semibold text-white bg-slate-900 rounded">
                {editingPmId ? 'Update Mode' : 'Add Mode'}
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.paymentModes.map((m: PaymentMode) => (
              <div key={m.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-slate-900">{m.name}</strong> · {m.category.toUpperCase()} ·{' '}
                  <span className="text-slate-500">
                    {m.requiresReference ? 'Ref required' : 'Ref optional'}
                    {m.trackBankSettlement ? ' · Tracks UTR settlement' : ''}
                  </span>{' '}
                  <span className={`ml-1.5 font-semibold ${m.active ? 'text-emerald-700' : 'text-red-700'}`}>
                    {m.active ? 'Active' : 'Disabled'}
                  </span>
                </div>
                {canEditMasterFields && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setEditingPmId(m.id);
                        setPmName(m.name);
                        setPmCategory(m.category);
                        setPmReqRef(Boolean(m.requiresReference));
                        setPmTrackBank(Boolean(m.trackBankSettlement));
                        setPmActive(m.active);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      <Edit2 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void runAction(
                          () => savePaymentMode({ ...m, active: !m.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                          `Payment mode ${m.name} ${!m.active ? 'enabled' : 'disabled'}.`
                        )
                      }
                      className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      {m.active ? 'Disable' : 'Enable'}
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setDeleteTarget({ collectionName: 'paymentModes', id: m.id, label: m.name })}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-red-700 rounded hover:bg-red-50"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* G. Expense Categories */}
      {activeTab === 'expenseCategories' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-slate-900">G. Expense Categories</h2>
            {editingCatId && (
              <button
                type="button"
                onClick={() => {
                  setEditingCatId(null);
                  setCatName('');
                  setCatDesc('');
                  setCatActive(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700"
              >
                <X className="w-3.5 h-3.5" /> Cancel Edit
              </button>
            )}
          </div>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await saveExpenseCategory(
                    {
                      id: editingCatId || undefined,
                      stationId,
                      name: catName.trim(),
                      description: catDesc.trim(),
                      active: editingCatId ? catActive : true,
                    },
                    userProfile.uid,
                    userProfile.displayName,
                    effectiveRole
                  );
                  setEditingCatId(null);
                  setCatName('');
                  setCatDesc('');
                  setCatActive(true);
                }, editingCatId ? 'Expense category updated.' : 'Expense category added.');
              }}
              className="flex flex-wrap gap-2"
            >
              <input type="text" required value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Category Name" className="flex-1 px-3 py-2 border border-slate-300 rounded" />
              <input type="text" value={catDesc} onChange={(e) => setCatDesc(e.target.value)} placeholder="Description" className="flex-1 px-3 py-2 border border-slate-300 rounded" />
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1 px-4 py-2 font-semibold text-white bg-slate-900 rounded">
                <Plus className="w-3.5 h-3.5" /> {editingCatId ? 'Update' : 'Add'}
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.expenseCategories.map((c: ExpenseCategory) => (
              <div key={c.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-slate-900">{c.name}</strong> {c.description ? `— ${c.description}` : ''}{' '}
                  <span className={`ml-1.5 font-semibold ${c.active ? 'text-emerald-700' : 'text-red-700'}`}>
                    {c.active ? 'Active' : 'Disabled'}
                  </span>
                </div>
                {canEditMasterFields && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setEditingCatId(c.id);
                        setCatName(c.name);
                        setCatDesc(c.description || '');
                        setCatActive(c.active);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      <Edit2 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void runAction(
                          () => saveExpenseCategory({ ...c, active: !c.active }, userProfile.uid, userProfile.displayName, effectiveRole),
                          `Expense category ${c.name} ${!c.active ? 'enabled' : 'disabled'}.`
                        )
                      }
                      className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      {c.active ? 'Disable' : 'Enable'}
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setDeleteTarget({ collectionName: 'expenseCategories', id: c.id, label: c.name })}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-red-700 rounded hover:bg-red-50"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* H. Modules — STRICTLY SUPER ADMIN ONLY */}
      {activeTab === 'modules' && isSuperAdmin && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                H. Application Modules (Super Admin Only)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Admin is strictly excluded from H. Modules in UI, backend Cloud Functions, and Firestore Security Rules. Lubricants &amp; Credit Ledger are disabled by default. Toggling a module never deletes historical records.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-violet-50 dark:bg-violet-950/60 text-violet-800 dark:text-violet-200 border border-violet-200 dark:border-violet-800">
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              {isCloudFunctionsEnabled() ? 'Cloud Function Protected' : 'Security Rules Protected (Option A)'}
            </span>
          </div>

          {moduleSaveSuccess && (
            <div
              role="status"
              data-testid="module-save-success"
              className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100 text-xs flex items-start justify-between gap-2.5"
            >
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span className="font-medium leading-relaxed">{moduleSaveSuccess}</span>
              </div>
              <button
                type="button"
                onClick={() => setModuleSaveSuccess(null)}
                aria-label="Dismiss save confirmation"
                className="p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {moduleSaveError && (
            <div data-testid="module-save-error">
              <GuidedErrorAlert
                error={moduleSaveError}
                viewerRole={effectiveRole}
                onRetry={() => void handleSaveModuleSettings()}
                onDismiss={() => setModuleSaveError(null)}
              />
            </div>
          )}

          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            {MODULE_META.map((item) => {
              const enabled = modules[item.key] === true;
              return (
                <div
                  key={item.key}
                  className="p-4 flex items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                >
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.label}</div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{item.description}</p>
                  </div>
                  <label className="inline-flex items-center gap-2.5 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      data-testid={`module-toggle-${item.key}`}
                      disabled={savingModules}
                      checked={enabled}
                      onChange={(e) => {
                        setModuleSaveSuccess(null);
                        setModuleSaveError(null);
                        setModules((prev) => ({ ...prev, [item.key]: e.target.checked }));
                      }}
                      className="w-4 h-4 accent-violet-600 cursor-pointer disabled:opacity-50"
                    />
                    <span
                      className={`text-xs font-bold w-20 text-right ${
                        enabled
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {enabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                  </label>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {isCloudFunctionsEnabled() ? (
                <>
                  Changes persist via <code className="font-mono">updateStationModulesSuperAdminOnly</code> (us-central1) and take effect immediately across all roles.
                </>
              ) : (
                <>
                  Changes persist via server-enforced Firestore Security Rules (Option A) and take effect immediately across all roles.
                </>
              )}
            </span>
            <button
              type="button"
              data-testid="save-module-settings-btn"
              disabled={saving || savingModules}
              onClick={() => void handleSaveModuleSettings()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-violet-700 hover:bg-violet-800 rounded-md transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              {savingModules ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  Saving Module Settings...
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  Save Module Settings
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Cloud Functions & Backend Mode — STRICTLY SUPER ADMIN ONLY */}
      {activeTab === 'cloudFunctions' && isSuperAdmin && (
        <CloudFunctionsPanel
          stationId={stationId}
          config={masterData.config}
          userProfile={userProfile}
          effectiveRole={effectiveRole}
          onDataChanged={onDataChanged}
          notify={notify}
        />
      )}

      {/* I. General Settings */}
      {activeTab === 'general' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5 text-xs">
          <h2 className="font-display text-base font-bold text-slate-900">I. General Settings</h2>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
            <div>
              <label className="block font-medium text-slate-700 mb-1">Currency</label>
              <input type="text" disabled={!canEditMasterFields} value={currency} onChange={(e) => setCurrency(e.target.value)} className="w-full px-3 py-2 font-num border border-slate-300 rounded-md disabled:bg-slate-100" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Symbol</label>
              <input type="text" disabled={!canEditMasterFields} value={currencySymbol} onChange={(e) => setCurrencySymbol(e.target.value)} className="w-full px-3 py-2 font-num border border-slate-300 rounded-md disabled:bg-slate-100" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Date Format</label>
              <input type="text" disabled={!canEditMasterFields} value={dateFormat} onChange={(e) => setDateFormat(e.target.value)} className="w-full px-3 py-2 font-num border border-slate-300 rounded-md disabled:bg-slate-100" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Petty Cash Float (₹)</label>
              <input type="number" min="0" disabled={!canEditMasterFields} value={pettyCashFloatAmount} onChange={(e) => setPettyCashFloatAmount(e.target.value)} className="w-full px-3 py-2 font-num border border-slate-300 rounded-md disabled:bg-slate-100" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Default Meter Capacity (L)</label>
              <input type="number" min="1000" step="0.01" disabled={!canEditMasterFields} value={defaultMeterCapacity} onChange={(e) => setDefaultMeterCapacity(e.target.value)} className="w-full px-3 py-2 font-num border border-slate-300 rounded-md disabled:bg-slate-100" />
            </div>
            <div className="md:col-span-5 flex flex-wrap gap-6 pt-1">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditMasterFields}
                  checked={allowOperatorEditDrafts}
                  onChange={(e) => setAllowOperatorEditDrafts(e.target.checked)}
                  className="w-4 h-4 accent-slate-900"
                />
                <span className="font-medium text-slate-700">Allow Shift Operators to edit DRAFT shift entries</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditMasterFields}
                  checked={requireClosingRemarks}
                  onChange={(e) => setRequireClosingRemarks(e.target.checked)}
                  className="w-4 h-4 accent-slate-900"
                />
                <span className="font-medium text-slate-700">Require mandatory remarks when closing a business day</span>
              </label>
            </div>
            <div className="md:col-span-5">
              <label className="block font-medium text-slate-700 mb-1">Report Footer Disclaimer</label>
              <input type="text" disabled={!canEditMasterFields} value={reportFooterNote} onChange={(e) => setReportFooterNote(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100" />
            </div>
          </div>
          {canEditMasterFields && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void runAction(
                    () =>
                      saveStationConfig(
                        {
                          stationId,
                          modules,
                          currency,
                          currencySymbol,
                          dateFormat,
                          reportFooterNote,
                          allowOperatorEditDrafts,
                          requireClosingRemarks,
                          pettyCashFloatAmount: Number(pettyCashFloatAmount) || DEFAULT_PETTY_CASH_FLOAT,
                          defaultMeterCapacity: Number(defaultMeterCapacity) || 999999.99,
                        },
                        userProfile.uid,
                        userProfile.displayName,
                        effectiveRole,
                        false
                      ),
                    'General settings saved.'
                  )
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md"
              >
                <Save className="w-3.5 h-3.5" /> Save General Settings
              </button>
            </div>
          )}
        </div>
      )}

      {/* Staff & Audit Log (Shared Staff Directory + Auth User Roles + Immutable Audit Log) */}
      {activeTab === 'staffAudit' && (
        <div className="space-y-6">
          <SharedStaffManager
            stationId={stationId}
            staff={masterData.staff}
            userProfile={userProfile}
            effectiveRole={effectiveRole}
            onNotify={notify}
            onDataChanged={onDataChanged}
          />

          {/* Auth User Role Assignment (5 Roles; Anti-Privilege-Escalation Guard) */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
              <Shield className="w-4 h-4 text-slate-700" />
              <h2 className="font-display text-sm font-bold text-slate-900">
                Registered Login Accounts &amp; 5-Role Assignment ({users.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-200 text-xs">
              {users.map((u) => {
                const blockedSuperAdmin = u.role === 'super_admin' && !isSuperAdmin;
                return (
                  <div key={u.uid} className="p-4 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="font-semibold text-slate-900">{u.displayName}</div>
                      <div className="text-slate-500">{u.email}</div>
                    </div>
                    <div className="flex items-center gap-3">
                      <select
                        aria-label={`Role for ${u.email}`}
                        value={u.role}
                        disabled={saving || u.uid === userProfile.uid || blockedSuperAdmin}
                        onChange={(e) => {
                          const newRole = e.target.value as UserRole;
                          void runAction(async () => {
                            await updateUserRoleAndStatus(
                              u,
                              { role: newRole, active: u.active, displayName: u.displayName },
                              userProfile.uid,
                              userProfile.displayName,
                              effectiveRole
                            );
                            setUsers(await fetchStationUsers(stationId));
                          }, `Updated ${u.email} to ${ROLE_LABELS[newRole]}.`);
                        }}
                        className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
                      >
                        {ALL_ROLES.filter((r) => r === u.role || canAssignRole(effectiveRole, r, u.role)).map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={saving || u.uid === userProfile.uid || blockedSuperAdmin}
                        onClick={() =>
                          void runAction(async () => {
                            await updateUserRoleAndStatus(
                              u,
                              { role: u.role, active: !u.active, displayName: u.displayName },
                              userProfile.uid,
                              userProfile.displayName,
                              effectiveRole
                            );
                            setUsers(await fetchStationUsers(stationId));
                          }, `${u.email} ${!u.active ? 'activated' : 'deactivated'}.`)
                        }
                        className="text-xs font-medium text-slate-700 underline disabled:opacity-40"
                      >
                        {u.active ? 'Deactivate' : 'Activate'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Immutable Audit Log Viewer (with instant search + operation filter) */}
          {(() => {
            const auditActions = Array.from(
              new Set(auditLogs.map((l) => l.operation || l.action).filter(Boolean))
            ).sort();
            const q = auditSearch.trim().toLowerCase();
            const filteredAuditLogs = auditLogs.filter((log) => {
              const op = log.operation || log.action || '';
              if (auditActionFilter !== 'all' && op !== auditActionFilter) return false;
              if (!q) return true;
              return (
                (log.actorName || '').toLowerCase().includes(q) ||
                (log.actorRole || '').toLowerCase().includes(q) ||
                op.toLowerCase().includes(q) ||
                (log.summary || '').toLowerCase().includes(q) ||
                (log.reason || '').toLowerCase().includes(q) ||
                (log.entityId || '').toLowerCase().includes(q)
              );
            });
            return (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                    <History className="w-4 h-4 text-slate-700" aria-hidden="true" />
                    Immutable Append-Only Audit Log ({filteredAuditLogs.length} / {auditLogs.length})
                  </h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" aria-hidden="true" />
                      <input
                        type="text"
                        value={auditSearch}
                        onChange={(e) => setAuditSearch(e.target.value)}
                        placeholder="Filter actor, summary, reason..."
                        className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
                      />
                    </div>
                    <select
                      value={auditActionFilter}
                      onChange={(e) => setAuditActionFilter(e.target.value)}
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Operations ({auditActions.length})</option>
                      {auditActions.map((act) => (
                        <option key={act} value={act}>
                          {act}
                        </option>
                      ))}
                    </select>
                    {(auditSearch || auditActionFilter !== 'all') && (
                      <button
                        type="button"
                        onClick={() => {
                          setAuditSearch('');
                          setAuditActionFilter('all');
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="overflow-x-auto max-h-96 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200">
                      <tr className="text-slate-600 font-semibold">
                        <th className="py-2.5 px-4">Server Time</th>
                        <th className="py-2.5 px-3">Actor &amp; Role</th>
                        <th className="py-2.5 px-3">Operation</th>
                        <th className="py-2.5 px-4">Summary &amp; Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredAuditLogs.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-8 text-center text-slate-500">
                            No audit log entries match the current filter.
                          </td>
                        </tr>
                      ) : (
                        filteredAuditLogs.slice(0, 100).map((log) => (
                          <tr key={log.id} className="hover:bg-slate-50/70">
                            <td className="py-2 px-4 font-num whitespace-nowrap text-slate-500">
                              {formatTimestampIST(log.serverTimestamp || log.createdAt)}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <div className="font-medium text-slate-900">{log.actorName}</div>
                              <div className="text-[10px] text-slate-500">{log.actorRole || '—'}</div>
                            </td>
                            <td className="py-2 px-3 font-num text-slate-700 whitespace-nowrap">
                              {log.operation || log.action}
                            </td>
                            <td className="py-2 px-4 text-slate-700">
                              <div>{log.summary}</div>
                              {log.reason && <div className="text-[11px] text-amber-800">Reason: {log.reason}</div>}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Roles & Responsibilities + Full Interactive Modules x Roles Access Matrix + Dummy Test Accounts */}
      {activeTab === 'rolesPermissions' && (
        <div className="space-y-6 text-xs">
          {/* Header Banner */}
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Roles, Responsibilities &amp; Permission Matrix (5-Role RBAC)
                </h2>
                <p className="text-slate-500">
                  Authoritative role hierarchy enforced across UI screens, Cloud Functions, and Firestore Security Rules.
                </p>
              </div>
            </div>
          </div>

          {/* Interactive Modules x Roles Access Matrix — VISIBLE ONLY TO SUPER ADMIN & ADMIN */}
          {(isSuperAdmin || effectiveRole === 'admin') && (() => {
            const q = matrixSearch.trim().toLowerCase();
            const filteredRows = MODULE_ROLE_MATRIX_ROWS.filter((row) => {
              if (matrixCategoryFilter !== 'all' && row.category !== matrixCategoryFilter) return false;
              if (
                matrixRoleFilter !== 'all' &&
                !isModuleEnabledForRole(matrixRoleFilter, row.key, roleModuleAccess, adminTabVisibility)
              ) {
                return false;
              }
              if (!q) return true;
              return (
                row.label.toLowerCase().includes(q) ||
                row.description.toLowerCase().includes(q) ||
                row.key.toLowerCase().includes(q)
              );
            });

            const toggleModuleForRole = (targetRole: ConfigurableRole, moduleKey: ConfigurableModuleKey, checked: boolean) => {
              if (!canActorEditModuleForRole(effectiveRole, targetRole, moduleKey, roleModuleAccess, adminTabVisibility)) {
                return;
              }
              const nextMatrix: RoleModuleAccessMap = {
                ...roleModuleAccess,
                [targetRole]: {
                  ...(roleModuleAccess[targetRole] || {}),
                  [moduleKey]: checked,
                },
              };
              setRoleModuleAccess(nextMatrix);
              if (isAdminOrAbove && targetRole === 'admin' && moduleKey.startsWith('adminTab:')) {
                const tabId = moduleKey.slice('adminTab:'.length) as AdminTabId;
                if (!SUPER_ADMIN_ONLY_TABS.includes(tabId)) {
                  setAdminTabVisibility((prev) => ({ ...prev, [tabId]: checked }));
                }
              }
            };

            const handleBulkRoleCategoryToggle = (
              targetRole: ConfigurableRole,
              category: ModuleMatrixCategory,
              checked: boolean
            ) => {
              if (category === 'super_admin_only') return;
              const updatedForRole: Partial<Record<ConfigurableModuleKey, boolean>> = {
                ...(roleModuleAccess[targetRole] || {}),
              };
              const updatedAdminVis: AdminTabVisibilityMap = { ...adminTabVisibility };
              for (const row of MODULE_ROLE_MATRIX_ROWS) {
                if (row.category !== category) continue;
                if (!canActorEditModuleForRole(effectiveRole, targetRole, row.key, roleModuleAccess, adminTabVisibility)) {
                  continue;
                }
                updatedForRole[row.key] = checked;
                if (
                  isAdminOrAbove &&
                  targetRole === 'admin' &&
                  row.adminTabId &&
                  !SUPER_ADMIN_ONLY_TABS.includes(row.adminTabId)
                ) {
                  updatedAdminVis[row.adminTabId] = checked;
                }
              }
              setRoleModuleAccess((prev) => ({ ...prev, [targetRole]: updatedForRole }));
              if (isAdminOrAbove && targetRole === 'admin') {
                setAdminTabVisibility(updatedAdminVis);
              }
            };

            const categoryMeta: Record<ModuleMatrixCategory, { label: string; badge: string }> = {
              operational: { label: 'Operational Screens', badge: 'bg-sky-50 text-sky-800 border-sky-200' },
              admin_console: { label: 'Admin Console Modules', badge: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
              super_admin_only: { label: 'Super Admin Exclusive', badge: 'bg-amber-50 text-amber-900 border-amber-200' },
            };

            return (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="p-5 border-b border-slate-200 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 max-w-3xl">
                      <Sliders className="w-4 h-4 text-slate-900 mt-0.5 shrink-0" aria-hidden="true" />
                      <div>
                        <h3 className="font-display text-sm font-bold text-slate-900">
                          Modules × Roles Access Matrix (Interactive Permission Grid — Super Admin &amp; Admin Only)
                        </h3>
                        <p className="text-slate-500 mt-0.5 leading-relaxed">
                          {isSuperAdmin ? (
                            <>
                              Enable or disable any Operational Screen or Admin Console module for <strong>Shift Operator</strong>, <strong>Supervisor / Manager</strong>, <strong>Owner</strong>, and <strong>Admin</strong>. <strong>H. Modules</strong>, <strong>Report Configuration (16 Reports)</strong>, and <strong>Super Admin</strong> identity controls are reserved exclusively for Super Admin.
                            </>
                          ) : (
                            <>
                              As <strong>Admin</strong>, you can manage non-exclusive modules across <strong>Shift Operator</strong>, <strong>Supervisor / Manager</strong>, <strong>Owner</strong>, and <strong>Admin</strong>. <strong>H. Modules</strong>, <strong>Report Configuration (16 Reports)</strong>, and <strong>Super Admin</strong> identity controls are strictly reserved for Super Admin.
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isSuperAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setRoleModuleAccess({});
                            setAdminTabVisibility({});
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Reset Defaults
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          const syncedAdminTabVis = isAdminOrAbove
                            ? extractAdminTabVisibilityFromRoleMatrix(roleModuleAccess, adminTabVisibility)
                            : adminTabVisibility;
                          void runAction(
                            () =>
                              saveStationConfig(
                                {
                                  stationId,
                                  modules,
                                  adminTabVisibility: syncedAdminTabVis,
                                  roleModuleAccess,
                                  currency,
                                  currencySymbol,
                                  dateFormat,
                                  reportFooterNote,
                                  allowOperatorEditDrafts,
                                  requireClosingRemarks,
                                  pettyCashFloatAmount: Number(pettyCashFloatAmount) || DEFAULT_PETTY_CASH_FLOAT,
                                  defaultMeterCapacity: Number(defaultMeterCapacity) || 999999.99,
                                },
                                userProfile.uid,
                                userProfile.displayName,
                                effectiveRole,
                                isSuperAdmin
                              ),
                            'Modules × Roles Access Matrix saved and synchronized immediately across all roles.'
                          );
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Save className="w-3.5 h-3.5" /> Save Access Matrix
                      </button>
                    </div>
                  </div>

                  {/* Filter Toolbar for Modules x Roles Matrix */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 mr-1">
                      <Filter className="w-3.5 h-3.5" aria-hidden="true" /> Filter Grid:
                    </div>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" aria-hidden="true" />
                      <input
                        type="text"
                        value={matrixSearch}
                        onChange={(e) => setMatrixSearch(e.target.value)}
                        placeholder="Search module name or description..."
                        className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-60"
                      />
                    </div>
                    <select
                      value={matrixCategoryFilter}
                      onChange={(e) => setMatrixCategoryFilter(e.target.value as 'all' | ModuleMatrixCategory)}
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Categories ({MODULE_ROLE_MATRIX_ROWS.length})</option>
                      <option value="operational">Operational Screens (10)</option>
                      <option value="admin_console">Admin Console Modules (14)</option>
                      <option value="super_admin_only">Super Admin Exclusive (4)</option>
                    </select>
                    <select
                      value={matrixRoleFilter}
                      onChange={(e) => setMatrixRoleFilter(e.target.value as 'all' | UserRole)}
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">Filter by Role Access: All</option>
                      {ALL_ROLES.map((r) => (
                        <option key={r} value={r}>
                          Enabled for {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                    {(matrixSearch || matrixCategoryFilter !== 'all' || matrixRoleFilter !== 'all') && (
                      <button
                        type="button"
                        onClick={() => {
                          setMatrixSearch('');
                          setMatrixCategoryFilter('all');
                          setMatrixRoleFilter('all');
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                      >
                        Reset Filters
                      </button>
                    )}
                    <span className="ml-auto text-[11px] font-medium text-slate-500">
                      Showing <strong>{filteredRows.length}</strong> of {MODULE_ROLE_MATRIX_ROWS.length} modules
                    </span>
                  </div>
                </div>

                {/* Matrix Grid Table */}
                <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs min-w-[820px]">
                    <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
                      <tr className="text-slate-700 font-semibold">
                        <th className="py-3 px-4 w-[36%]">Module &amp; Category</th>
                        {CONFIGURABLE_ROLES.map((roleKey) => {
                          const canQuickToggle = isSuperAdmin || roleKey !== 'admin';
                          const enabledCount = MODULE_ROLE_MATRIX_ROWS.filter((r) =>
                            isModuleEnabledForRole(roleKey, r.key, roleModuleAccess, adminTabVisibility)
                          ).length;
                          return (
                            <th key={roleKey} className="py-2.5 px-2.5 text-center">
                              <div className="font-bold text-slate-900">{ROLE_LABELS[roleKey]}</div>
                              <div className="text-[10px] font-normal text-slate-500">
                                {enabledCount} / {MODULE_ROLE_MATRIX_ROWS.length} ON
                              </div>
                              {canQuickToggle && matrixCategoryFilter !== 'super_admin_only' && (
                                <div className="mt-1 flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleBulkRoleCategoryToggle(
                                        roleKey,
                                        matrixCategoryFilter === 'admin_console' ? 'admin_console' : 'operational',
                                        true
                                      )
                                    }
                                    className="px-1.5 py-0.5 text-[9px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded hover:bg-emerald-100"
                                  >
                                    All On
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleBulkRoleCategoryToggle(
                                        roleKey,
                                        matrixCategoryFilter === 'admin_console' ? 'admin_console' : 'operational',
                                        false
                                      )
                                    }
                                    className="px-1.5 py-0.5 text-[9px] font-semibold bg-slate-100 text-slate-600 border border-slate-200 rounded hover:bg-slate-200"
                                  >
                                    Off
                                  </button>
                                </div>
                              )}
                            </th>
                          );
                        })}
                        <th className="py-2.5 px-3 text-center bg-amber-50/70">
                          <div className="font-bold text-amber-950">Super Admin</div>
                          <div className="text-[10px] font-normal text-amber-700">Always Full</div>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-500">
                            No modules match your filter criteria.
                          </td>
                        </tr>
                      ) : (
                        filteredRows.map((row) => {
                          const catInfo = categoryMeta[row.category];
                          const isExclusive = row.category === 'super_admin_only';
                          return (
                            <tr
                              key={row.key}
                              className={`hover:bg-slate-50/80 ${isExclusive ? 'bg-amber-50/25' : ''}`}
                            >
                              <td className="py-2.5 px-4">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-semibold text-slate-900">{row.label}</span>
                                  <span className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded ${catInfo.badge}`}>
                                    {catInfo.label}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">{row.description}</div>
                              </td>
                              {CONFIGURABLE_ROLES.map((targetRole) => {
                                const enabled = isModuleEnabledForRole(
                                  targetRole,
                                  row.key,
                                  roleModuleAccess,
                                  adminTabVisibility
                                );
                                const editable = canActorEditModuleForRole(
                                  effectiveRole,
                                  targetRole,
                                  row.key,
                                  roleModuleAccess,
                                  adminTabVisibility
                                );
                                return (
                                  <td key={targetRole} className="py-2.5 px-2.5 text-center">
                                    {isExclusive ? (
                                      <span
                                        title="Permanently restricted to Super Admin only"
                                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium text-slate-400 bg-slate-100 rounded"
                                      >
                                        <Lock className="w-2.5 h-2.5" /> Locked
                                      </span>
                                    ) : (
                                      <label
                                        className={`inline-flex flex-col items-center gap-0.5 ${
                                          editable ? 'cursor-pointer' : 'cursor-not-allowed opacity-65'
                                        }`}
                                        title={
                                          editable
                                            ? `Toggle ${row.label} for ${ROLE_LABELS[targetRole]}`
                                            : targetRole === 'admin'
                                              ? 'Only Super Admin can change Admin access'
                                              : 'Disabled by Super Admin for Admin'
                                        }
                                      >
                                        <input
                                          type="checkbox"
                                          checked={enabled}
                                          disabled={!editable}
                                          onChange={(e) =>
                                            toggleModuleForRole(targetRole, row.key, e.target.checked)
                                          }
                                          className="w-4 h-4 accent-slate-900 disabled:cursor-not-allowed"
                                        />
                                        <span
                                          className={`text-[9px] font-bold uppercase ${
                                            enabled ? 'text-emerald-700' : 'text-slate-400'
                                          }`}
                                        >
                                          {enabled ? 'ON' : 'OFF'}
                                        </span>
                                      </label>
                                    )}
                                  </td>
                                );
                              })}
                              <td className="py-2.5 px-3 text-center bg-amber-50/40">
                                <span className="inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                  <Check className="w-3 h-3" /> ON
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* 5 Visual Role Cards with Real-World Examples */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {ROLE_RESPONSIBILITY_GUIDE.map((r) => (
              <div key={r.role} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-md bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                      <Shield className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="font-display text-sm font-bold text-slate-900">{r.label}</h3>
                      <p className="text-[11px] text-slate-500">{r.tagline}</p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 text-[10px] font-num font-semibold bg-slate-100 text-slate-700 rounded">
                    {r.role}
                  </span>
                </div>

                <div>
                  <div className="font-semibold text-slate-900 mb-1 flex items-center gap-1">
                    <LayoutDashboard className="w-3.5 h-3.5 text-sky-600" /> Screens Visible:
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {r.canSeeScreens.map((sc) => (
                      <span key={sc} className="px-2 py-0.5 bg-sky-50 border border-sky-200 text-sky-900 rounded text-[11px]">
                        {sc}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="font-semibold text-emerald-800 mb-1 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Key Responsibilities (What They Can Do):
                  </div>
                  <ul className="list-disc list-inside space-y-1 text-slate-700">
                    {r.keyResponsibilities.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>

                <div>
                  <div className="font-semibold text-red-800 mb-1 flex items-center gap-1">
                    <Lock className="w-3.5 h-3.5 text-red-600" /> Restrictions (What They Cannot Do):
                  </div>
                  <ul className="list-disc list-inside space-y-1 text-slate-600">
                    {r.cannotDo.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>

                <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-amber-950">
                  <div className="font-semibold flex items-center gap-1 mb-0.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-600" /> Real-Life Example:
                  </div>
                  <p>{r.realWorldExample}</p>
                </div>
              </div>
            ))}
          </div>

          {/* Dummy Test Credentials — Development Mode Only (Hidden in Production Builds) */}
          {import.meta.env.DEV && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-2.5">
                <KeyRound className="w-4 h-4 text-slate-900 mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <h3 className="font-display text-sm font-bold text-slate-900">
                    Development Test User Accounts (DEV Only — Hidden in Production)
                  </h3>
                  <p className="text-slate-500 mt-0.5">
                    Register these demo emails on the Sign In screen (<strong>Create Account</strong> tab) → verify email → assign their role below in <strong>Staff &amp; Audit Log</strong> to test every role end-to-end. Super Admin credentials are never exposed as dummy accounts.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {DUMMY_TEST_ACCOUNTS.map((acc) => (
                  <div key={acc.role} className="p-4 border border-slate-200 rounded-lg bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-sm text-slate-900">{acc.roleLabel}</span>
                      <span className="px-2 py-0.5 text-[10px] font-semibold bg-slate-900 text-amber-300 rounded">
                        {acc.displayName}
                      </span>
                    </div>
                    <div className="space-y-1 font-num text-[11px]">
                      <div className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 border border-slate-200 rounded">
                        <span><strong>User ID:</strong> {acc.email}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(acc.email);
                            setCopiedKey(`${acc.role}_email`);
                            setTimeout(() => setCopiedKey(null), 1500);
                          }}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
                        >
                          {copiedKey === `${acc.role}_email` ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === `${acc.role}_email` ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 border border-slate-200 rounded">
                        <span><strong>Password:</strong> {acc.password}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(acc.password);
                            setCopiedKey(`${acc.role}_pwd`);
                            setTimeout(() => setCopiedKey(null), 1500);
                          }}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
                        >
                          {copiedKey === `${acc.role}_pwd` ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === `${acc.role}_pwd` ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-600">{acc.scopeSummary}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Complete Authoritative Permission Matrix Table (with Search + Group + Role Filters) */}
          {(() => {
            const allPermRows = getPermissionMatrixRows();
            const permGroups = Array.from(
              new Set(allPermRows.map((r) => r.permission.split('.')[0]))
            ).sort();
            const q = permSearch.trim().toLowerCase();
            const filteredPermRows = allPermRows.filter((row) => {
              const group = row.permission.split('.')[0];
              if (permGroupFilter !== 'all' && group !== permGroupFilter) return false;
              if (permRoleFilter !== 'all' && !row[permRoleFilter]) return false;
              if (!q) return true;
              return row.permission.toLowerCase().includes(q);
            });
            return (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Shield className="w-4 h-4 text-slate-700" />
                    <h3 className="font-display text-sm font-bold text-slate-900">
                      Complete Authoritative Permission Matrix ({filteredPermRows.length} / {allPermRows.length} Permissions)
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" aria-hidden="true" />
                      <input
                        type="text"
                        value={permSearch}
                        onChange={(e) => setPermSearch(e.target.value)}
                        placeholder="Search permission key..."
                        className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-52"
                      />
                    </div>
                    <select
                      value={permGroupFilter}
                      onChange={(e) => setPermGroupFilter(e.target.value)}
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Groups ({permGroups.length})</option>
                      {permGroups.map((grp) => (
                        <option key={grp} value={grp}>
                          {grp}.*
                        </option>
                      ))}
                    </select>
                    <select
                      value={permRoleFilter}
                      onChange={(e) => setPermRoleFilter(e.target.value as 'all' | UserRole)}
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Roles</option>
                      {ALL_ROLES.map((r) => (
                        <option key={r} value={r}>
                          Allowed: {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                    {(permSearch || permGroupFilter !== 'all' || permRoleFilter !== 'all') && (
                      <button
                        type="button"
                        onClick={() => {
                          setPermSearch('');
                          setPermGroupFilter('all');
                          setPermRoleFilter('all');
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="overflow-x-auto max-h-96 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200">
                      <tr className="text-slate-600 font-semibold">
                        <th className="py-2 px-4">Permission Key</th>
                        <th className="py-2 px-2 text-center">Shift Operator</th>
                        <th className="py-2 px-2 text-center">Supervisor</th>
                        <th className="py-2 px-2 text-center">Owner</th>
                        <th className="py-2 px-2 text-center">Admin</th>
                        <th className="py-2 px-2 text-center">Super Admin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredPermRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-500">
                            No permissions match the current filter.
                          </td>
                        </tr>
                      ) : (
                        filteredPermRows.map((row) => (
                          <tr key={row.permission} className="hover:bg-slate-50/70">
                            <td className="py-1.5 px-4 font-num text-slate-800">{row.permission}</td>
                            {([row.shift_operator, row.supervisor_manager, row.owner, row.admin, row.super_admin] as boolean[]).map((ok, i) => (
                              <td key={i} className="py-1.5 px-2 text-center">
                                {ok ? (
                                  <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 font-bold">✓</span>
                                ) : (
                                  <span className="text-slate-300">—</span>
                                )}
                              </td>
                            ))}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Report Configuration (16 Reports) — STRICTLY SUPER ADMIN ONLY */}
      {activeTab === 'reportConfig' && isSuperAdmin && (
        <ReportConfigurationPanel
          configs={masterData.reportConfigurations}
          userProfile={userProfile}
          effectiveRole={effectiveRole}
          onNotify={notify}
          onDataChanged={onDataChanged}
        />
      )}

      {/* System Error Log — Admin & Super Admin */}
      {activeTab === 'errorLog' && isAdminOrAbove && (() => {
        const screens = Array.from(new Set(errorLogs.map((e) => e.screen))).sort();
        const q = errSearch.trim().toLowerCase();
        const filtered = errorLogs.filter((e) => {
          if (errSeverityFilter !== 'all' && e.severity !== errSeverityFilter) return false;
          if (errScreenFilter !== 'all' && e.screen !== errScreenFilter) return false;
          if (!q) return true;
          return (
            e.message.toLowerCase().includes(q) ||
            e.explanation.toLowerCase().includes(q) ||
            e.recommendedAction.toLowerCase().includes(q) ||
            e.screen.toLowerCase().includes(q) ||
            (e.errorCode || '').toLowerCase().includes(q)
          );
        });
        const criticalCount = errorLogs.filter((e) => e.severity === 'critical').length;
        const errorCount = errorLogs.filter((e) => e.severity === 'error').length;
        const warningCount = errorLogs.filter((e) => e.severity === 'warning').length;

        const handleExportErrorsCsv = () => {
          const header = ['Timestamp', 'Severity', 'Screen', 'Error Code', 'Message', 'Detailed Explanation', 'Recommended Fix'];
          const rows = filtered.map((e) => [
            e.clientTimestamp,
            e.severity.toUpperCase(),
            e.screen,
            e.errorCode || '',
            e.message,
            e.explanation,
            e.recommendedAction,
          ]);
          const csv = [header, ...rows]
            .map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
            .join('\n');
          const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `fuelvision360_error_log_${getTodayISO()}.csv`;
          a.click();
          URL.revokeObjectURL(url);
        };

        return (
          <div className="space-y-5 text-xs">
            {/* Header & Enterprise Architecture Note */}
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-red-600 text-white flex items-center justify-center shrink-0">
                    <Bug className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      System Error Log &amp; Diagnostics (Admin &amp; Super Admin)
                    </h2>
                    <p className="text-slate-500 mt-0.5">
                      Every error displayed anywhere in FuelVision 360 is automatically captured here with its exact source screen, diagnostic code, plain-English explanation, and recommended resolution.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void fetchSystemErrorLogs(stationId).then(setErrorLogs)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-md hover:bg-slate-50 font-medium"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh
                  </button>
                  <button
                    type="button"
                    disabled={filtered.length === 0}
                    onClick={handleExportErrorsCsv}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-md hover:bg-slate-50 font-medium disabled:opacity-40"
                  >
                    <Download className="w-3.5 h-3.5" /> Export CSV
                  </button>
                  <button
                    type="button"
                    disabled={errorLogs.length === 0}
                    onClick={() => {
                      clearLocalSystemErrorLogs();
                      void fetchSystemErrorLogs(stationId).then(setErrorLogs);
                      notify('success', 'Local session error buffer cleared.');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-red-200 text-red-700 rounded-md hover:bg-red-50 font-medium disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Clear Local Buffer
                  </button>
                </div>
              </div>

              <div className="p-3.5 bg-sky-50 border border-sky-200 rounded-md text-sky-950 flex items-start gap-2.5">
                <Info className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <strong>How Professional Production Apps Log Errors:</strong> FuelVision 360 uses a two-tier telemetry pipeline — (1) every client/Firestore error is persisted immediately to a resilient local ring buffer (so even Firestore permission errors themselves are never lost), and (2) asynchronously written to the Super Admin-only Firestore <code className="font-num">errorLogs</code> collection (in full cloud production, this pairs with Google Cloud Logging / Sentry for alerts).
                </div>
              </div>
            </div>

            {/* Severity Summary KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-slate-500 font-medium">Total Logged</div>
                <div className="mt-1 font-num text-xl font-bold text-slate-900">{errorLogs.length}</div>
              </div>
              <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                <div className="text-red-700 font-medium">Critical (Permissions / Rules)</div>
                <div className="mt-1 font-num text-xl font-bold text-red-900">{criticalCount}</div>
              </div>
              <div className="bg-orange-50 border border-orange-200 rounded-lg p-4">
                <div className="text-orange-700 font-medium">Runtime Errors</div>
                <div className="mt-1 font-num text-xl font-bold text-orange-900">{errorCount}</div>
              </div>
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                <div className="text-amber-700 font-medium">Validation / Policy Warnings</div>
                <div className="mt-1 font-num text-xl font-bold text-amber-900">{warningCount}</div>
              </div>
            </div>

            {/* Filters */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={errSearch}
                  onChange={(e) => setErrSearch(e.target.value)}
                  placeholder="Search error message, code, explanation, or screen..."
                  className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-md"
                />
              </div>
              <select
                value={errSeverityFilter}
                onChange={(e) => setErrSeverityFilter(e.target.value as 'all' | 'critical' | 'error' | 'warning')}
                className="px-3 py-1.5 border border-slate-300 rounded-md"
              >
                <option value="all">All Severities</option>
                <option value="critical">Critical Only</option>
                <option value="error">Error Only</option>
                <option value="warning">Warning Only</option>
              </select>
              <select
                value={errScreenFilter}
                onChange={(e) => setErrScreenFilter(e.target.value)}
                className="px-3 py-1.5 border border-slate-300 rounded-md"
              >
                <option value="all">All Screens</option>
                {screens.map((sc) => (
                  <option key={sc} value={sc}>{sc}</option>
                ))}
              </select>
            </div>

            {/* Error Cards List */}
            <div className="space-y-3">
              {filtered.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-slate-500 space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                  <div className="font-semibold text-slate-800">No errors match your current filter.</div>
                  <p>Whenever any error is displayed on any screen, it will appear here automatically with full diagnostic details.</p>
                </div>
              ) : (
                filtered.map((err) => (
                  <div key={err.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                            err.severity === 'critical'
                              ? 'bg-red-100 text-red-800'
                              : err.severity === 'warning'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-orange-100 text-orange-800'
                          }`}
                        >
                          <AlertCircle className="w-3 h-3" />
                          {err.severity}
                        </span>
                        <span className="px-2 py-0.5 bg-slate-100 text-slate-800 rounded font-semibold">
                          Screen: {err.screen}
                        </span>
                        {err.errorCode && (
                          <span className="px-2 py-0.5 bg-slate-900 text-amber-300 rounded font-num text-[10px]">
                            {err.errorCode}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400 font-num">({err.source})</span>
                      </div>
                      <span className="font-num text-[11px] text-slate-500">
                        {formatTimestampIST(err.createdAt || err.clientTimestamp)}
                      </span>
                    </div>

                    <div className="p-2.5 bg-red-50 border border-red-200 rounded text-red-900 font-medium">
                      {err.message}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded">
                        <div className="font-semibold text-slate-900 mb-0.5 flex items-center gap-1">
                          <Info className="w-3.5 h-3.5 text-sky-600" /> Detailed Explanation (Why It Happened):
                        </div>
                        <p className="text-slate-700 leading-relaxed">{err.explanation}</p>
                      </div>
                      <div className="p-3 bg-emerald-50 border border-emerald-200 rounded">
                        <div className="font-semibold text-emerald-900 mb-0.5 flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Recommended Fix:
                        </div>
                        <p className="text-emerald-950 leading-relaxed">{err.recommendedAction}</p>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        );
      })()}

      {/* Product Guide & Formulas — Interactive Calculator + Worked Examples + Icons */}
      {activeTab === 'productGuide' && (() => {
        const o = Number(calcOpen) || 0;
        const c = Number(calcClose) || 0;
        const t = Number(calcTest) || 0;
        const r = Number(calcRate) || 0;
        const cap = Number(calcMeterCap) || 999999.99;
        const rawDiff = calcRollover ? cap - o + c : c - o;
        const calcNetLitres = Math.max(0, Number((rawDiff - t).toFixed(3)));
        const calcSalesAmt = Number((calcNetLitres * r).toFixed(2));

        const tOpen = Number(calcTankOpen) || 0;
        const tRec = Number(calcTankReceipt) || 0;
        const tSale = Number(calcTankSales) || 0;
        const tAdj = Number(calcTankAdj) || 0;
        const tDip = Number(calcTankDip) || 0;
        const tBook = Number((tOpen + tRec - tSale + tAdj).toFixed(2));
        const tVar = Number((tDip - tBook).toFixed(2));
        const tCapAlert = tRec > 20000 || tBook > 20000 || tDip > 20000;

        const rCash = Number(calcRetailCash) || 0;
        const dExp = Number(calcDrawerExp) || 0;
        const pExp = Number(calcPettyExp) || 0;
        const lCash = Number(calcLubesCash) || 0;
        const phys = Number(calcPhysicalCash) || 0;
        const expDrawer = Number((rCash - dExp).toFixed(2));
        const cashDiff = Number((phys - expDrawer).toFixed(2));
        const pettyLeft = Number((5000 - pExp).toFixed(2));

        return (
          <div className="space-y-6 text-xs leading-relaxed text-slate-700">
            {/* Hero Intro */}
            <div className="bg-white border border-slate-200 rounded-lg p-6 flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                <Calculator className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Interactive Product Guide &amp; Formulas — {masterData.station?.name || 'FuelVision 360'}
                </h2>
                <p className="text-slate-600 mt-1">
                  Every petrol pump formula explained in plain, student-friendly language with <strong>real numerical examples</strong> and a <strong>live hands-on calculator</strong> below. Try changing any number to see how FuelVision 360 computes totals step by step!
                </p>
              </div>
            </div>

            {/* Interactive Live Formula Playground */}
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-600" aria-hidden="true" />
                  <h3 className="font-display text-sm font-bold text-slate-900">
                    Try It Live — Interactive Formula Playground
                  </h3>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCalcTab('retail')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${calcTab === 'retail' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
                  >
                    <Fuel className="w-3.5 h-3.5" /> 1. Nozzle Sales
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalcTab('tank')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${calcTab === 'tank' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
                  >
                    <Database className="w-3.5 h-3.5" /> 2. Tank Stock &amp; Dip
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalcTab('cash')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${calcTab === 'cash' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
                  >
                    <Banknote className="w-3.5 h-3.5" /> 3. Cash Drawer vs Petty Cash
                  </button>
                </div>
              </div>

              {calcTab === 'retail' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
                  <div className="grid grid-cols-2 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-lg">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Opening Meter (L)</label>
                      <input type="number" value={calcOpen} onChange={(e) => setCalcOpen(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Closing Meter (L)</label>
                      <input type="number" value={calcClose} onChange={(e) => setCalcClose(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Testing / Pump Check (L)</label>
                      <input type="number" value={calcTest} onChange={(e) => setCalcTest(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Selling Rate (₹/L)</label>
                      <input type="number" step="0.01" value={calcRate} onChange={(e) => setCalcRate(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={calcRollover} onChange={(e) => setCalcRollover(e.target.checked)} className="w-4 h-4 accent-slate-900" />
                        <span className="font-medium">Meter Rollover (e.g., 999,999 → 0)</span>
                      </label>
                      {calcRollover && (
                        <input type="number" value={calcMeterCap} onChange={(e) => setCalcMeterCap(e.target.value)} className="w-36 px-2 py-1 bg-white border border-slate-300 rounded font-num" placeholder="Meter Cap" />
                      )}
                    </div>
                  </div>
                  <div className="p-4 bg-slate-900 text-white rounded-lg space-y-2 font-num">
                    <div className="text-amber-300 font-sans font-semibold text-xs uppercase tracking-wide">Live Step-by-Step Result</div>
                    <div>
                      Step 1 (Meter Diff): {calcRollover ? `(${cap} − ${o} + ${c})` : `(${c} − ${o})`} = <strong>{rawDiff.toFixed(2)} L</strong>
                    </div>
                    <div>
                      Step 2 (Subtract Testing): {rawDiff.toFixed(2)} − {t} = <strong className="text-emerald-300">{calcNetLitres.toFixed(2)} Net Litres</strong>
                    </div>
                    <div>
                      Step 3 (Multiply by Rate): {calcNetLitres.toFixed(2)} L × ₹{r.toFixed(2)} = <strong className="text-amber-300 text-base">{formatINR(calcSalesAmt)}</strong>
                    </div>
                    {!calcRollover && c < o && (
                      <div className="p-2 bg-red-900/60 border border-red-400 rounded text-red-200 font-sans text-[11px]">
                        ⚠ Blocked! Closing ({c}) is less than Opening ({o}). Tick Rollover only if the meter genuinely wrapped around.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {calcTab === 'tank' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-lg">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Opening Book (L)</label>
                      <input type="number" value={calcTankOpen} onChange={(e) => setCalcTankOpen(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">+ Tanker Receipt (L)</label>
                      <input type="number" value={calcTankReceipt} onChange={(e) => setCalcTankReceipt(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">− Meter Sales (L)</label>
                      <input type="number" value={calcTankSales} onChange={(e) => setCalcTankSales(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">± Approved Adj (L)</label>
                      <input type="number" value={calcTankAdj} onChange={(e) => setCalcTankAdj(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div className="col-span-2">
                      <label className="block font-medium text-slate-700 mb-1">Physical Dip Reading (L) [20,000 L Tank]</label>
                      <input type="number" value={calcTankDip} onChange={(e) => setCalcTankDip(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                  </div>
                  <div className="p-4 bg-slate-900 text-white rounded-lg space-y-2 font-num">
                    <div className="text-amber-300 font-sans font-semibold text-xs uppercase tracking-wide">Live Tank Reconciliation (20,000 L Cap)</div>
                    <div>
                      Closing Book Stock = {tOpen} + {tRec} − {tSale} + ({tAdj}) = <strong className="text-emerald-300">{tBook.toLocaleString('en-IN')} L</strong>
                    </div>
                    <div>
                      Stock Variance = Dip ({tDip}) − Book ({tBook}) ={' '}
                      <strong className={tVar < 0 ? 'text-red-300' : 'text-amber-300'}>
                        {tVar > 0 ? `+${tVar}` : tVar} L ({tVar < 0 ? 'Shortage / Evaporation' : tVar > 0 ? 'Excess' : 'Exact Match'})
                      </strong>
                    </div>
                    <div className="text-[11px] text-slate-300 font-sans">
                      Note: Dip Variance NEVER automatically alters Closing Book Stock.
                    </div>
                    {tCapAlert && (
                      <div className="p-2 bg-red-900/60 border border-red-400 rounded text-red-200 font-sans text-[11px]">
                        ⚠ Capacity Anomaly! Quantity exceeds the 20,000 L tank capacity — blocked/flagged for exception review.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {calcTab === 'cash' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-lg">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Retail Cash Collected (₹)</label>
                      <input type="number" value={calcRetailCash} onChange={(e) => setCalcRetailCash(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">− Cash Drawer Exp (₹)</label>
                      <input type="number" value={calcDrawerExp} onChange={(e) => setCalcDrawerExp(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Physical Note Count (₹)</label>
                      <input type="number" value={calcPhysicalCash} onChange={(e) => setCalcPhysicalCash(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Petty Cash Exp (Separate)</label>
                      <input type="number" value={calcPettyExp} onChange={(e) => setCalcPettyExp(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                    <div className="col-span-2">
                      <label className="block font-medium text-slate-700 mb-1">Lubricants Cash (Separate Box)</label>
                      <input type="number" value={calcLubesCash} onChange={(e) => setCalcLubesCash(e.target.value)} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-num" />
                    </div>
                  </div>
                  <div className="p-4 bg-slate-900 text-white rounded-lg space-y-2 font-num">
                    <div className="text-amber-300 font-sans font-semibold text-xs uppercase tracking-wide">Live Separate Custody Calculation</div>
                    <div>
                      Expected Drawer Cash = {formatINR(rCash)} − {formatINR(dExp)} = <strong className="text-emerald-300">{formatINR(expDrawer)}</strong>
                    </div>
                    <div>
                      Cash Diff = Actual ({formatINR(phys)}) − Expected ({formatINR(expDrawer)}) ={' '}
                      <strong className={cashDiff < 0 ? 'text-red-300' : cashDiff > 0 ? 'text-amber-300' : 'text-emerald-300'}>
                        {formatINR(cashDiff)} ({cashDiff < 0 ? 'Short Cash' : cashDiff > 0 ? 'Excess Cash' : 'Matched'})
                      </strong>
                    </div>
                    <div className="text-[11px] text-sky-300">
                      Separate Petty Cash Remaining = ₹5,000 − {formatINR(pExp)} = <strong>{formatINR(pettyLeft)}</strong> (NOT in drawer!)
                    </div>
                    <div className="text-[11px] text-amber-200">
                      Separate Lubricants Cash Box = <strong>{formatINR(lCash)}</strong> (NEVER mixed with Retail Drawer!)
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 6 Illustrated Formula Cards with Worked Examples */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {[
                {
                  icon: Fuel,
                  title: '1. Retail MS & HSD Nozzle Sales',
                  formula: 'Net Litres = Closing Meter − Opening Meter − Testing (L)\nSales Amount (₹) = Net Litres × Applicable Selling Rate',
                  example: 'Suppose Nozzle N1 (MS) starts at 10,000 L and ends at 10,505 L. 5 L were pumped into the calibration jar for testing (poured back into tank). Net Litres = 10,505 − 10,000 − 5 = 500 L. At ₹102.63/L, Sales Amount = 500 × 102.63 = ₹51,315.00.',
                  why: 'Testing fuel is returned to the underground tank and never sold, so subtracting Testing ensures operators are only accountable for fuel actually sold to customers.',
                },
                {
                  icon: Database,
                  title: '2. Underground Tank Stock & Dip Variance',
                  formula: 'Closing Book Stock = Opening Stock + Approved Tanker Receipts − Meter Sales ± Approved Adjustments\nStock Variance = Physical Dip Stock − Closing Book Stock',
                  example: 'MS Tank 1 (capacity 20,000 L) opens with 10,000 L. An HPCL tanker delivers 6,000 L and nozzles sell 4,200 L. Book Stock = 10,000 + 6,000 − 4,200 = 11,800 L. If the dip stick measures 11,760 L, Variance = 11,760 − 11,800 = −40 L (40 L shortage). If someone mistypes a tanker receipt as 10,12,000.47 L, the 20,000 L capacity guard immediately blocks it!',
                  why: 'Separating physical dip from book stock catches underground leaks, short tanker deliveries, and evaporation without silently corrupting accounting stock.',
                },
                {
                  icon: Wallet,
                  title: '3. Collections, Payment Custody & UTR Settlement',
                  formula: 'Total Accounted = Retail Cash + UPI/Paytm + Card/POS + Credit Sales\nSales vs Accounted Diff = Total Fuel Sales − Total Accounted',
                  example: 'Total fuel sales are ₹1,00,000. Customers paid ₹60,000 Cash, ₹25,000 Paytm/UPI, ₹10,000 Card/POS, and ₹5,000 Credit. UPI & Card start as PENDING until Supervisor checks the bank statement, enters UTR "UTR419283746", and marks SETTLED. If someone tries settling "UTR419283746" again, the UTR registry blocks it.',
                  why: 'Prevents digital screenshots from being counted as settled money before bank credit arrives, and stops double-counting the same UTR.',
                },
                {
                  icon: Banknote,
                  title: '4. Cash Denominations & ₹5,000 Petty Cash Separation',
                  formula: 'Physical Cash = Σ (Denomination × Count)\nExpected Drawer Cash = Retail Cash Collections − Cash Drawer Expenses\nCash Reconciliation Diff = Actual Physical Cash − Expected Drawer Cash',
                  example: 'Operator collected ₹60,000 Retail Cash and paid ₹1,000 for yard cleaning from the Cash Drawer (plus ₹400 tea from the separate ₹5,000 Petty Cash box). Expected Drawer Cash = 60,000 − 1,000 = ₹59,000 (the ₹400 Petty Cash does NOT reduce drawer cash!). If the note count totals ₹58,700, Cash Diff = 58,700 − 59,000 = −₹300 (Short Cash).',
                  why: 'Keeps the ₹5,000 Petty Cash float and Lubricants cash box strictly separate so cash counts never look artificially high or short.',
                },
                {
                  icon: BookOpen,
                  title: '5. Credit Ledger & Normalized Customer Balances',
                  formula: 'Customer Outstanding = Σ Credit Sales − Σ Credit Collections ± Approved Adjustments',
                  example: 'Fleet customer "Balu & Co" takes ₹25,000 diesel on Monday (Slip CR-101) and ₹15,000 on Wednesday (Slip CR-102), then pays ₹30,000 via NEFT on Friday (Receipt RC-55). Even if a clerk types "Balu & co", normalization matches the same customer. Live Balance = 25,000 + 15,000 − 30,000 = ₹10,000 due.',
                  why: 'Eliminates split duplicate customer accounts and guarantees balances always match the immutable ledger rows.',
                },
                {
                  icon: Droplets,
                  title: '6. Lubricants Stock Ledger & 17-12-2026 Baseline',
                  formula: 'SKU Closing Stock = Opening Stock + Purchases − Sales − Write-Offs ± Adjustments',
                  example: 'HP Koolgard Coolant (MRP ₹295) has Opening Stock = 9 bottles. Station buys 12 bottles and sells 4 bottles for cash (4 × ₹295 = ₹1,180). Closing Stock = 9 + 12 − 4 = 17 bottles. The ₹1,180 stays in "Lubes Cash (Separate)" and is NOT added to Retail Fuel Cash.',
                  why: 'Tracks every lubricant bottle independently and preserves historical 17-12-2026 baseline stock figures intact.',
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <div key={card.title} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-md bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                        <Icon className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <h3 className="font-display text-sm font-bold text-slate-900">{card.title}</h3>
                    </div>
                    <pre className="p-3 bg-slate-50 border border-slate-200 rounded font-num text-[11px] whitespace-pre-wrap text-slate-900">
                      {card.formula}
                    </pre>
                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded text-emerald-950">
                      <strong className="flex items-center gap-1 mb-0.5">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-700" /> Worked Example:
                      </strong>
                      {card.example}
                    </div>
                    <div className="text-slate-600">
                      <strong className="text-slate-900">Why this matters:</strong> {card.why}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Screen Flow & Usage Guide — Clickable Interactive Flow Diagram + Icons + Worked Examples */}
      {activeTab === 'screenFlow' && (() => {
        const FLOW_SCREENS: Array<{
          step: number;
          shortName: string;
          title: string;
          icon: React.ComponentType<{ className?: string }>;
          roleBadge: string;
          lifecycleBadge: string;
          what: string;
          why: string;
          who: string;
          example: string;
          how: string[];
          flow: string;
        }> = [
          {
            step: 1,
            shortName: 'Dashboard',
            title: '1. Dashboard — Daily Command Center',
            icon: LayoutDashboard,
            roleBadge: 'All 5 Roles',
            lifecycleBadge: 'Live Read-Only Overview',
            what: 'A single-glance control panel showing today’s Petrol (MS) & Diesel (HSD) sales, total expenses, cash/UPI/card/credit collections, underground Fuel Stock Book Position, Total Outstanding Customer Credit, and a 10-day sales chart.',
            why: 'Think of it like a car’s speedometer — in 5 seconds, anyone can see if today’s shifts are saved, whether cash matches, if UPI settlements are pending, or if tank stock is running low.',
            who: 'Shift Operator, Supervisor/Manager, Owner, Admin, and Super Admin.',
            example: 'On 21-12-2026 at 6:00 PM, Owner opens Dashboard and sees: MS Sales ₹1,45,000, HSD Sales ₹2,10,000, Cash Collections ₹1,95,000, Pending UPI Settlement ₹42,000, and clicks "Collections" to verify the pending UTRs.',
            how: [
              'Pick the Business Date at the top right (every number on screen updates for that exact date).',
              'Check Reconciliation status (Matched / Variance / Pending Cash Count) and Shifts Saved count.',
              'Click any quick-action button (Enter Nozzle Readings, Collections, Tank Stock & Dip, Credit Ledger, Daily Summary) to jump directly to work.',
            ],
            flow: 'Reads live totals from Retail MS & HSD, Tank Stock, Collections, Credit Ledger, Cash Denominations, Expenses, and Daily Closings.',
          },
          {
            step: 2,
            shortName: 'Retail MS & HSD',
            title: '2. Retail MS & HSD — Shift Nozzle Meter Register',
            icon: Fuel,
            roleBadge: 'Operator → Supervisor → Owner',
            lifecycleBadge: 'DRAFT → SUBMITTED → APPROVED (Hard Lock)',
            what: 'Where pump shift meter readings for Petrol (MS) and Diesel (HSD) nozzles are entered to calculate exact litres sold and revenue earned per shift.',
            why: 'Prevents manual calculator mistakes, ensures every new shift starts exactly where the previous approved shift ended, and hard-locks approved numbers so nobody can silently alter past sales.',
            who: 'Shift Operator enters & submits; Supervisor/Owner approves or returns for correction; Owner/Super Admin performs audited unlocks.',
            example: 'Morning shift opens Nozzle N1 (MS) at 50,000 L (carried forward from last night’s APPROVED shift). At 2 PM, Closing is 50,805 L with 5 L testing. System computes 800 Net Litres × ₹102.63 = ₹82,104.00. Operator clicks Submit; Supervisor approves and hard-locks it.',
            how: [
              'Choose Shift (Morning/Evening/Night) and Operator Name from the shared Staff Directory.',
              'Verify auto-suggested Opening Meters (from prior APPROVED shift). If you must override, enter a reason.',
              'Type Closing Meter and Testing (L) for each nozzle — Net Litres & Sales Amount update instantly.',
              'If a meter wrapped around 999999 → 0, tick Rollover and provide Rollover Reference & Reason.',
              'Click Save Draft while working, then Submit for Review at shift handover. Supervisor clicks Approve to hard-lock.',
            ],
            flow: 'Sends Net Litres to Tank Stock & Dip (deducts from Book Stock) and sends MS/HSD Sales Amount to Daily Summary and Reports 1–6.',
          },
          {
            step: 3,
            shortName: 'Tank Stock & Dip',
            title: '3. Tank Stock & Dip — Underground Fuel Custody',
            icon: Database,
            roleBadge: 'Operator → Supervisor → Owner',
            lifecycleBadge: '20,000 L Cap Guard · Dip Lifecycle',
            what: 'Tracks underground fuel tank inventory using three separate registers: Tanker Receipts (HPCL loads), Physical Tank Dips (dip stick readings), and Authorized Stock Adjustments.',
            why: 'Catches short tanker deliveries, underground tank leaks, or mistyped quantities (like 10,12,000.47 L on a 20,000 L tank) before they corrupt inventory.',
            who: 'Operator logs receipts & dips; Supervisor approves; Owner/Super Admin approves exceptions & stock adjustments.',
            example: 'MS Tank 1 opens with 10,000 L. HPCL tanker unloads 6,000 L (Invoice INV-8821) and nozzles sell 4,200 L → Closing Book Stock = 11,800 L. Evening dip stick reads 11,770 L → Variance = −30 L (logged clearly without auto-changing book stock).',
            how: [
              'Log Tanker Receipts with Tank, unique Invoice No., Quantity (L), and Vehicle details.',
              'Record Physical Tank Dip reading and submit (DRAFT → SUBMITTED → APPROVED).',
              'Review Physical Dip vs Closing Book Stock variance.',
              'Only record a Stock Adjustment when explicitly authorized with a mandatory reason.',
            ],
            flow: 'Uses Meter Sales from Retail MS & HSD; powers Tank Stock & Dip Reconciliation and Tanker Receipt Register (Reports 12–13).',
          },
          {
            step: 4,
            shortName: 'Collections',
            title: '4. Collections — Cash, UPI, Card/POS & UTR Settlement',
            icon: Wallet,
            roleBadge: 'Operator → Supervisor (UTR Settle)',
            lifecycleBadge: 'PENDING → SUBMITTED → SETTLED',
            what: 'Records every rupee collected from customers separated cleanly into Cash, Paytm/UPI, Card/POS, and Credit Receivables.',
            why: 'Keeps digital payments honest: a Paytm/Card payment starts as PENDING and only becomes SETTLED once the bank UTR is verified — and duplicate UTRs are automatically blocked.',
            who: 'Operator records receipts; Supervisor verifies bank credit & settles UTR; Owner/Super Admin executes audited reversals.',
            example: 'Customer pays ₹4,500 via Paytm QR. Operator saves it as PENDING. Next morning, Supervisor sees ₹4,500 credited in bank with UTR "435198201122", enters the UTR, and clicks Settle. Re-entering that same UTR is blocked.',
            how: [
              'Pick Payment Mode (Cash, Paytm, UPI, Card/POS, Credit), enter Amount and Ref/UTR.',
              'Save the collection — Cash updates Retail Cash custody immediately; Digital starts as PENDING.',
              'Supervisor verifies bank credit, enters normalized UTR + Bank Ref, and clicks Settle.',
              'For mistakes, click Reverse with a mandatory reason (original record stays for audit).',
            ],
            flow: 'Feeds Retail Cash into Cash Denominations & Daily Summary; feeds Payment-Mode Collection Report (Report 7).',
          },
          {
            step: 5,
            shortName: 'Credit Ledger',
            title: '5. Credit Ledger — Fleet & Party Receivables',
            icon: BookOpen,
            roleBadge: 'Operator → Supervisor → Owner',
            lifecycleBadge: 'Normalized Customers · Immutable Ledger',
            what: 'Manages regular credit customers (trucks, fleets, businesses) with an immutable ledger of Credit Sales (fuel given on credit) and Credit Collections (payments received later).',
            why: 'Prevents duplicate accounts like "Balu & co" vs "Balu & Co", blocks duplicate slip numbers, and calculates every customer’s exact due balance directly from ledger history.',
            who: 'Operator logs credit slips; Supervisor records payments; Owner/Super Admin performs reversals.',
            example: 'Balu & Co fills ₹18,000 diesel on credit (Slip SL-401) and pays ₹10,000 by bank transfer (Ref PAY-22). Ledger immediately shows Opening ₹0 + Sales ₹18,000 − Paid ₹10,000 = ₹8,000 Outstanding.',
            how: [
              'Add or pick a customer (normalized name automatically prevents case/space duplicates).',
              'Record a Credit Sale with unique Slip/Receipt Reference and Amount.',
              'When customer pays, record a Credit Collection with Receipt Ref and UTR.',
              'Use Reverse with reason if a correction is ever needed — never delete ledger history.',
            ],
            flow: 'Updates Total Outstanding Customer Credit on Dashboard, Credit Receipts Today on Daily Summary, and Credit Ledger Statement (Report 14).',
          },
          {
            step: 6,
            shortName: 'Cash Denominations',
            title: '6. Cash Denominations — Physical Note & Coin Tally',
            icon: Banknote,
            roleBadge: 'Operator → Supervisor',
            lifecycleBadge: 'DRAFT → SUBMITTED → APPROVED · ₹5,000 Float Separate',
            what: 'A digital cash counting sheet for ₹500, ₹200, ₹100, ₹50, ₹20, ₹10 notes and ₹5, ₹2, ₹1 coins in the Retail Cash Drawer.',
            why: 'Proves exactly how much physical cash is in the drawer at closing while keeping the ₹5,000 Petty Cash Float separate so nobody double-counts float money as fuel sales.',
            who: 'Operator counts & submits; Supervisor verifies & approves (locks sheet).',
            example: 'Cashier counts 100 × ₹500 (₹50,000) + 50 × ₹200 (₹10,000) + 25 × ₹100 (₹2,500) = ₹62,500 Physical Cash. Expected Drawer Cash is ₹62,500 → Diff ₹0.00 (Matched!). The separate ₹5,000 Petty Cash box is NOT included.',
            how: [
              'Count notes and coins in the Retail Cash Drawer only (keep ₹5,000 Petty Cash & Lubes cash separate).',
              'Enter the count next to each denomination — Total Physical Cash adds up automatically.',
              'Check Difference vs Expected Cash shown on screen.',
              'Click Submit for Review, then Supervisor approves to lock.',
            ],
            flow: 'Supplies Actual Physical Cash to Daily Summary Cash Reconciliation and Cash Denomination Report (Report 8).',
          },
          {
            step: 7,
            shortName: 'Expenses',
            title: '7. Expenses — Vouchers & Custody Source Control',
            icon: Receipt,
            roleBadge: 'Operator → Supervisor → Owner',
            lifecycleBadge: 'Duplicate Voucher Guard · Custody Separated',
            what: 'Logs daily station expenses (tea/refreshments, generator diesel, repairs, stationery) tagged with Voucher/Bill Number and Custody Source (Cash Drawer, Petty Cash Float, Bank, or Digital).',
            why: 'Stops duplicate bill claims, prevents Petty Cash tea bills from messing up Cash Drawer reconciliation, and protects closed days from casual editing.',
            who: 'Operator records draft expenses; Supervisor approves; Owner/Admin/Super Admin handles reversals & closed-day adjustments.',
            example: 'Station buys ₹350 cleaning supplies from the Cash Drawer (Bill VCH-21-E1) and ₹150 staff tea from Petty Cash (Bill VCH-21-E2). Only ₹350 deducts from Expected Drawer Cash; ₹150 deducts from the ₹5,000 Petty Cash float (leaving ₹4,850).',
            how: [
              'Choose Expense Category, Custody Source (Cash Drawer vs Petty Cash vs Bank/Digital), Amount, and Voucher/Bill No.',
              'Add Description and save. Duplicate bill numbers on the same date are blocked automatically.',
              'Editing requires a Mandatory Reason; approved expenses use Cancel/Reverse instead of deletion.',
            ],
            flow: 'Feeds Cash Drawer vs Petty Cash expense deductions to Daily Summary and Expense Register (Report 9).',
          },
          {
            step: 8,
            shortName: 'Lubricants',
            title: '8. Lubricants — Independent SKU Stock & 2T Machine 1',
            icon: Droplets,
            roleBadge: 'Optional Module (Super Admin Toggle)',
            lifecycleBadge: 'Separate Lubes Cash · 17-12-2026 Baseline Protected',
            what: 'Tracks packed lubricant bottles/cans (HP SKUTEX 800 ML, HP Koolgard, HP Racer 4T, HP Milcy Turbo) and loose 2T Machine 1 dispenser readings.',
            why: 'Maintains an independent bottle-by-bottle stock ledger and keeps Lubricants cash completely separate from Retail Fuel cash.',
            who: 'Enabled/disabled only by Super Admin under H. Modules. Operators enter sales/purchases; Supervisors approve.',
            example: 'Operator selects HP Koolgard Coolant (auto-loads exact MRP ₹295, no stale defaults!), enters Qty 2 Daily Sale → ₹590 recorded in "Lubes Cash (Separate)", and Closing Stock drops from 9 to 7.',
            how: [
              'Pick a Lubricant SKU — its stored MRP and stock load automatically.',
              'Select Entry Type (Daily Sale / Purchase / Write-Off / Adjustment), enter Quantity, Payment Mode, and Submit.',
              'For loose 2T oil, enter 2T Machine 1 Opening Meter, Closing Meter (must be ≥ Opening), Testing, and Rate.',
            ],
            flow: 'Feeds separate Lubricants Cash line on Daily Summary and Lubricants Stock & Sales Report (Report 15).',
          },
          {
            step: 9,
            shortName: 'Daily Summary',
            title: '9. Daily Summary — Authoritative Day Reconciliation & Closure',
            icon: ClipboardCheck,
            roleBadge: 'Supervisor (Close) → Owner (Verify)',
            lifecycleBadge: 'OPEN → SUBMITTED → CLOSED → VERIFIED',
            what: 'The master daily closing sheet combining Fuel Sales, Separate Custody Balances, Collections, Expenses, Physical Cash Tally, and Short/Excess Cash Reconciliation.',
            why: 'Guarantees Dashboard, Daily Summary, and Reports all show identical rupee figures, and locks finalized days so historical books stay audit-proof.',
            who: 'Supervisor submits & marks CLOSED; Owner reviews & marks VERIFIED (or performs audited Reopen with reason).',
            example: 'At 10:30 PM, Supervisor opens Daily Summary for 21-12-2026: Fuel Sales ₹3,55,000, Expected Drawer Cash ₹1,94,650, Actual Physical Cash ₹1,94,650 → Matched! Supervisor clicks Mark CLOSED; next morning Owner marks VERIFIED.',
            how: [
              'Verify all shifts are APPROVED, digital UTRs are SETTLED, and Cash Denominations are APPROVED.',
              'Review Separate Custody Cards (Drawer Cash, ₹5,000 Petty Cash, Lubes Cash, UPI, Card/POS, Credit).',
              'Inspect Short/Excess Cash difference, enter closing remarks, and transition OPEN → SUBMITTED → CLOSED → VERIFIED.',
            ],
            flow: 'Locks the business day across Retail/Expenses and generates Daily Closing & Monthly Summary reports (Reports 10–11).',
          },
          {
            step: 10,
            shortName: 'Reports & Audit',
            title: '10. Reports & Audit — 16 Configurable Statutory Reports',
            icon: FileBarChart2,
            roleBadge: 'Role-Gated · Format-Gated',
            lifecycleBadge: 'Excel · PDF · CSV · Print-to-White-Paper',
            what: 'Generates all 16 official petrol pump reports (Daily/Monthly Sales, Nozzle Register, Collections, Denominations, Expenses, Daily Closing, Tank Stock, Tanker Receipts, Credit Ledger, Lubricants, Audit Trail) with Excel, PDF, CSV, and Print exports.',
            why: 'Replaces error-prone spreadsheets, flags incomplete operating days and Cash Diff anomalies (11-12-2026, 20-12-2026, 21-12-2026), and applies DRAFT watermarks whenever unapproved data is exported.',
            who: 'Every role sees only the reports and export formats enabled for their role in Report Configuration (16 Reports).',
            example: 'Owner selects "1. Daily Sales Report" for December 2026, reviews the Audit Completeness Notice (22 of 31 operating days complete), and clicks PDF — the downloaded PDF prints cleanly on white paper with a DRAFT watermark on unapproved days and an Audit Reference ID.',
            how: [
              'Pick a Report from the 16-report dropdown and choose Daily, Month & Year, or Custom Date Range.',
              'Review the Audit Completeness Notice & Cash Reconciliation Anomaly panel.',
              'Click Excel, PDF, CSV, or Print (enabled buttons follow Super Admin’s Report Configuration).',
            ],
            flow: 'Reads all operational ledgers and writes an export audit event to Audit Logs on every export.',
          },
          {
            step: 11,
            shortName: 'Admin / Super Admin',
            title: '11. Admin & Super Admin — Station Governance Console',
            icon: Settings,
            roleBadge: 'Admin (Full Parity except H. Modules) · Super Admin (Full)',
            lifecycleBadge: 'Master Catalogs · Roles · Reports · Error Log',
            what: 'The central control room for Station Details, Fuel Products, Lubricants Catalog, Dispensers/Nozzles, Tanks, Fuel Rates, Shifts, Payment Modes, Expense Categories, H. Modules, General Settings, Shared Staff, Roles & Responsibilities, Report Config (16 Reports), Error Log, Guides, and 17-12-2026 Reference Loader.',
            why: 'Keeps every dropdown, rate, tank limit, staff member, and security permission consistent in one authoritative place — with full visibility into system errors.',
            who: 'Admin and Super Admin share full administrative authority (Report Configuration, System Error Log, Reference Loader, Roles & Responsibilities, Shared Staff, and Master Data). Only H. Modules and Super Admin identity creation/promotion are reserved exclusively for Super Admin.',
            example: 'Admin or Super Admin updates MS rate to ₹103.10 effective tomorrow in D. Fuel Rates, adjusts report export rules in Report Configuration, and checks Error Log to diagnose any permission issue. Super Admin controls H. Modules.',
            how: [
              'Use Add / Edit / Enable / Disable / Delete controls in Tabs A–G and I to maintain station masters.',
              'Use Staff & Audit Log to manage the shared Staff Directory and inspect immutable audit history.',
              'Use Roles & Responsibilities to configure the Modules × Roles matrix and inspect all 82 permissions.',
              'Admin and Super Admin manage Report Configuration (16 Reports), System Error Log, and Reference Loader; Super Admin exclusively manages H. Modules.',
            ],
            flow: 'Feeds live configuration into every operational screen, dropdown, calculation engine, and security rule across FuelVision 360.',
          },
        ];

        const activeFlow = FLOW_SCREENS[selectedFlowIdx] || FLOW_SCREENS[0];
        const ActiveFlowIcon = activeFlow.icon;

        const handleSelectFlowNode = (idx: number) => {
          setSelectedFlowIdx(idx);
          setShowAllFlowCards(false);
          setTimeout(() => {
            flowDetailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }, 50);
        };

        return (
          <div className="space-y-6 text-xs leading-relaxed text-slate-700">
            {/* Interactive Clickable Screen Flow Diagram */}
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                    <GitBranch className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      Interactive Screen Flow &amp; Daily Usage Guide — {masterData.station?.name || 'FuelVision 360'}
                    </h2>
                    <p className="text-slate-600 mt-0.5">
                      <strong>Click any screen step in the flow diagram below</strong> to jump straight to its plain-English explanation, real-world numerical example, and step-by-step instructions.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAllFlowCards((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-md font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  {showAllFlowCards ? 'Interactive Single View' : 'Expand All 11 Screens'}
                </button>
              </div>

              {/* Clickable Node Diagram */}
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-3 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                  Click Any Step to Inspect Its Explanation &amp; Example:
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {FLOW_SCREENS.map((node, idx) => {
                    const NodeIcon = node.icon;
                    const isSelected = !showAllFlowCards && selectedFlowIdx === idx;
                    return (
                      <React.Fragment key={node.step}>
                        <button
                          type="button"
                          onClick={() => handleSelectFlowNode(idx)}
                          className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-left transition-all ${
                            isSelected
                              ? 'bg-slate-900 text-white border-slate-900 shadow-sm scale-[1.02]'
                              : 'bg-white text-slate-800 border-slate-300 hover:border-slate-900 hover:bg-slate-100'
                          }`}
                        >
                          <span
                            className={`w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 font-num ${
                              isSelected ? 'bg-amber-400 text-slate-950' : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {node.step}
                          </span>
                          <NodeIcon className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-amber-400' : 'text-slate-600'}`} />
                          <span className="font-semibold text-[11px] whitespace-nowrap">{node.shortName}</span>
                        </button>
                        {idx < FLOW_SCREENS.length - 1 && (
                          <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Interactive Focused Screen Deep-Dive Card (or Expanded All-11 View) */}
            <div ref={flowDetailRef}>
              {!showAllFlowCards ? (
                <div className="bg-white border-2 border-slate-900 rounded-lg p-6 space-y-4 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                        <ActiveFlowIcon className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div>
                        <h3 className="font-display text-base font-bold text-slate-900">{activeFlow.title}</h3>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5">
                          <span className="px-2 py-0.5 text-[10px] font-semibold bg-sky-100 text-sky-900 rounded">
                            {activeFlow.roleBadge}
                          </span>
                          <span className="px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-900 rounded">
                            {activeFlow.lifecycleBadge}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={selectedFlowIdx === 0}
                        onClick={() => setSelectedFlowIdx((i) => Math.max(0, i - 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded-md font-medium hover:bg-slate-50 disabled:opacity-40"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" /> Prev
                      </button>
                      <span className="font-num font-semibold text-slate-500">
                        {selectedFlowIdx + 1} / {FLOW_SCREENS.length}
                      </span>
                      <button
                        type="button"
                        disabled={selectedFlowIdx === FLOW_SCREENS.length - 1}
                        onClick={() => setSelectedFlowIdx((i) => Math.min(FLOW_SCREENS.length - 1, i + 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-900 text-white rounded-md font-medium hover:bg-slate-800 disabled:opacity-40"
                      >
                        Next <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                      <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                        <Info className="w-4 h-4 text-sky-600" /> What It Is:
                      </div>
                      <p className="text-slate-700">{activeFlow.what}</p>
                      <div className="font-semibold text-slate-900 flex items-center gap-1.5 pt-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-600" /> Why It Exists:
                      </div>
                      <p className="text-slate-700">{activeFlow.why}</p>
                      <div className="font-semibold text-slate-900 flex items-center gap-1.5 pt-2">
                        <Users className="w-4 h-4 text-slate-700" /> Who Uses It:
                      </div>
                      <p className="text-slate-700">{activeFlow.who}</p>
                    </div>

                    <div className="space-y-3">
                      <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-950">
                        <div className="font-semibold flex items-center gap-1.5 mb-1">
                          <Sparkles className="w-4 h-4 text-emerald-700" /> Simple Real-Life Example:
                        </div>
                        <p>{activeFlow.example}</p>
                      </div>
                      <div className="p-4 bg-white border border-slate-200 rounded-lg">
                        <div className="font-semibold text-slate-900 flex items-center gap-1.5 mb-1.5">
                          <CheckCircle2 className="w-4 h-4 text-slate-900" /> How to Use (Step by Step):
                        </div>
                        <ol className="list-decimal list-inside space-y-1 text-slate-700">
                          {activeFlow.how.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ol>
                      </div>
                    </div>
                  </div>

                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-amber-950 flex items-start gap-2">
                    <ArrowRight className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <strong>Where the Data Flows Next:</strong> {activeFlow.flow}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {FLOW_SCREENS.map((scr) => {
                    const CardIcon = scr.icon;
                    return (
                      <div key={scr.title} className="bg-white border border-slate-200 rounded-lg p-5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                          <div className="flex items-center gap-2">
                            <div className="w-7 h-7 rounded-md bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                              <CardIcon className="w-3.5 h-3.5" />
                            </div>
                            <h4 className="font-display text-sm font-bold text-slate-900">{scr.title}</h4>
                          </div>
                          <span className="px-2 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-700 rounded">
                            {scr.lifecycleBadge}
                          </span>
                        </div>
                        <div><strong className="text-slate-900">What it is:</strong> {scr.what}</div>
                        <div><strong className="text-slate-900">Why it exists:</strong> {scr.why}</div>
                        <div><strong className="text-slate-900">Who uses it:</strong> {scr.who}</div>
                        <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded text-emerald-950">
                          <strong>Example:</strong> {scr.example}
                        </div>
                        <div>
                          <strong className="text-slate-900">How to use:</strong>
                          <ol className="list-decimal list-inside mt-1 space-y-1 text-slate-600">
                            {scr.how.map((step) => <li key={step}>{step}</li>)}
                          </ol>
                        </div>
                        <div className="pt-1.5 border-t border-slate-100 text-[11px] text-slate-600">
                          <strong className="text-slate-900">Data Flow:</strong> {scr.flow}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Reference Data Loader (17-12-2026 Baseline) — Admin & Super Admin */}
      {activeTab === 'referenceLoader' && isAdminOrAbove && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                17-12-2026 Workbook Reference / Master Baseline Importer &amp; Metadata Sync
              </h2>
              <p className="text-slate-500 mt-0.5">
                Upload the customer&apos;s actual <code>17.12.2026.xlsx</code> workbook for hardened OOXML parsing, Web Crypto SHA-256 verification, financial reconciliation preview, and non-destructive <strong>Reference / Master Baseline Import</strong> (<code>fuelRateHistory</code>, <code>lubricantProducts</code>, <code>reportConfigurations</code>, <code>baselineReferences</code>). Operational transaction records are never auto-overwritten by reference import.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLoaderModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 font-semibold text-slate-900 bg-slate-100 border border-slate-300 rounded-md hover:bg-slate-200"
            >
              <Database className="w-4 h-4" />
              Record Metadata-Only Snapshot Sync
            </button>
          </div>

          {/* Real Excel Workbook Upload & Reconciliation Preview */}
          <div className="p-4 bg-sky-50/60 border border-sky-200 rounded-md space-y-3">
            <div className="font-semibold text-sky-950">
              1. Reference / Master Baseline Importer (<code>17.12.2026.xlsx</code> — Dry-Run Preview &amp; Reference Import Only)
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="file"
                accept=".xlsx"
                onChange={(e) => void handleWorkbookFileChange(e)}
                className="text-xs file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-slate-900 file:text-white hover:file:bg-slate-800"
              />
              {workbookPreview && (
                <span
                  className={`px-2.5 py-1 rounded font-semibold ${
                    workbookPreview.reconciliation.matched
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-red-100 text-red-900'
                  }`}
                >
                  {workbookPreview.reconciliation.matched
                    ? 'RECONCILIATION VERIFIED (0.00 Variance)'
                    : 'RECONCILIATION MISMATCH — IMPORT BLOCKED'}
                </span>
              )}
            </div>

            {workbookPreview && (
              <div className="p-3.5 bg-white border border-sky-200 rounded space-y-2.5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-num">
                  <div>File: <strong>{workbookPreview.fileName}</strong> ({workbookPreview.byteLength} bytes)</div>
                  <div>Sheets: <strong>{workbookPreview.sheetNames.join(', ')}</strong></div>
                  <div className="md:col-span-2 break-all">
                    SHA-256: <code>{workbookPreview.sha256Checksum}</code>
                  </div>
                  <div>MS Net / Gross: <strong>{workbookPreview.retail.msNetLitres} L</strong> / {workbookPreview.retail.msGrossLitres} L @ ₹{workbookPreview.retail.msRate} = <strong>{formatINR(workbookPreview.retail.msAmount)}</strong></div>
                  <div>HSD Net / Gross: <strong>{workbookPreview.retail.hsdNetLitres} L</strong> / {workbookPreview.retail.hsdGrossLitres} L @ ₹{workbookPreview.retail.hsdRate} = <strong>{formatINR(workbookPreview.retail.hsdAmount)}</strong></div>
                  <div>Total Fuel Sales: <strong>{formatINR(workbookPreview.retail.totalFuelSales)}</strong></div>
                  <div>Digital: {formatINR(workbookPreview.retail.digitalTotal)} · Credit: {formatINR(workbookPreview.retail.creditSalesTotal)} · Expenses: {formatINR(workbookPreview.retail.expensesTotal)}</div>
                  <div>Expected Cash (E42): <strong>{formatINR(workbookPreview.retail.workbookExpectedCash)}</strong> (Engine: {formatINR(workbookPreview.reconciliation.engineExpectedCash)})</div>
                  <div>Physical Cash (incl. ₹{workbookPreview.retail.denominationCounts.looseCoinsAmount?.toFixed(2)} coins): <strong>{formatINR(workbookPreview.retail.physicalCashTotal)}</strong> · Diff: <strong>{formatINR(workbookPreview.retail.workbookCashDifference)}</strong></div>
                  <div>Lubes ({workbookPreview.lubes.skus.length} SKUs): Packed {formatINR(workbookPreview.lubes.packedLubesTotal)} + 2T Machine 1 ({workbookPreview.lubes.machine2T.salesLitres} L) {formatINR(workbookPreview.lubes.machine2T.salesAmount)} = <strong>{formatINR(workbookPreview.lubes.grandTotal)}</strong></div>
                  <div>Unexplained Aux Cells Preserved Verbatim: <strong>{workbookPreview.lubes.unexplainedAuxiliaryCells.length}</strong></div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
                  <input
                    type="text"
                    value={loaderReason}
                    onChange={(e) => setLoaderReason(e.target.value)}
                    placeholder="Mandatory import reason (min 5 chars)"
                    className="flex-1 min-w-[220px] px-3 py-1.5 border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    disabled={saving || !workbookPreview.reconciliation.matched || loaderReason.trim().length < 5}
                    onClick={() => void handleImportWorkbookBaseline()}
                    className="px-4 py-1.5 font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50"
                  >
                    {saving ? 'Importing...' : 'Import Reference/Master Baseline (Non-Destructive)'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {masterData.baselineReference && (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-2">
              <div className="font-semibold text-slate-900">
                Active Baseline Record: {masterData.baselineReference.baselineId} ({masterData.baselineReference.sourceVersion})
              </div>
              <div className="text-slate-600 break-all">
                Status: <strong>{masterData.baselineReference.reconciliationStatus}</strong> · Checksum: <code className="font-num">{masterData.baselineReference.sourceChecksum}</code>
              </div>
              {masterData.baselineReference.discrepancies.length > 0 && (
                <div className="pt-2 space-y-1.5">
                  <div className="font-semibold text-amber-900">Documented Baseline Notes / Auxiliary Cells:</div>
                  {masterData.baselineReference.discrepancies.map((d) => (
                    <div key={d.id} className="p-2.5 bg-white border border-amber-200 rounded">
                      <strong>{d.module} — {d.itemName}</strong> ({d.resolutionStatus}): {d.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {loaderHistory.length > 0 && (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 font-semibold">
                Loader Execution History ({loaderHistory.length})
              </div>
              <div className="divide-y divide-slate-200">
                {loaderHistory.map((h) => (
                  <div key={h.id} className="p-3 flex justify-between gap-4">
                    <div>
                      <span className="font-semibold">{h.operation}</span> (v{h.previousVersion} → v{h.newVersion}) · By {h.actorName}
                      <div className="text-slate-500">Reason: {h.reason}</div>
                    </div>
                    <div className="font-num text-right">
                      Created: {h.createdCount} · Preserved: {h.skippedExistingCount}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mandatory Confirmation Modal for Metadata-Only Snapshot Sync */}
      {loaderModalOpen && isAdminOrAbove && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 shadow-lg space-y-4 text-xs">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Confirm: Record Metadata-Only Baseline Snapshot
                </h3>
                <p className="text-slate-600 mt-1">
                  This initializes missing report configurations and records current Firestore document counts only (it does NOT parse an Excel file). To import actual workbook rows, use the Excel Upload Importer above.
                </p>
              </div>
            </div>

            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1 font-num">
              <div>Operation: record_baseline_metadata_snapshot (Metadata Only)</div>
              <div>Target Collections: reportConfigurations, baselineReferences, loaderExecutionHistory</div>
              <div>Existing Report Configs Detected: {masterData.reportConfigurations.length}</div>
              <div>Records Overwritten: 0 (Strictly non-destructive / idempotent)</div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mandatory Execution Reason *</label>
              <input
                type="text"
                value={loaderReason}
                onChange={(e) => setLoaderReason(e.target.value)}
                placeholder="e.g., Sync missing report configs and record metadata snapshot"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setLoaderModalOpen(false)} className="px-3.5 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-md">
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || loaderReason.trim().length < 5}
                onClick={() => void handleExecuteReferenceLoader()}
                className="px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
              >
                {saving ? 'Executing...' : 'Confirm & Record Snapshot'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog for Super Admin Master Catalog Delete */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.label || 'Record'}?`}
        description={`Permanently delete "${deleteTarget?.label || ''}" from ${deleteTarget?.collectionName || 'master catalog'}? If this item is referenced by historical operational records, consider clicking Disable instead to preserve referential clarity.`}
        confirmLabel="Delete Permanently"
        variant="danger"
        busy={saving}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (!deleteTarget) return;
          const target = deleteTarget;
          setDeleteTarget(null);
          void runAction(
            () =>
              deleteMasterCatalogItem({
                collectionName: target.collectionName,
                id: target.id,
                label: target.label,
                stationId,
                actorUid: userProfile.uid,
                actorName: userProfile.displayName,
                actorRole: effectiveRole,
              }),
            `Deleted ${target.label}.`
          );
        }}
      />
        </div>
      </div>
    </div>
  );
};


// ===========================================================================
// Shared Staff Management Panel (Shared Firestore staff Collection)
// ===========================================================================
interface SharedStaffManagerProps {
  stationId: string;
  staff: StaffMember[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onNotify: (type: 'success' | 'error' | 'warning', text: string) => void;
  onDataChanged: () => Promise<void>;
}

export const SharedStaffManager: React.FC<SharedStaffManagerProps> = ({
  stationId,
  staff,
  userProfile,
  effectiveRole,
  onNotify,
  onDataChanged,
}) => {
  const isSuperAdmin = effectiveRole === 'super_admin';
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [historyMember, setHistoryMember] = useState<StaffMember | null>(null);

  const [staffName, setStaffName] = useState('');
  const [staffCode, setStaffCode] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<UserRole>('shift_operator');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const assignableRoles = useMemo(
    () => ALL_ROLES.filter((r) => canAssignRole(effectiveRole, r)),
    [effectiveRole]
  );

  const filteredStaff = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return staff.filter((s) => {
      if (roleFilter !== 'all' && s.role !== roleFilter) return false;
      if (!q) return true;
      return (
        s.staffName.toLowerCase().includes(q) ||
        s.staffCode.toLowerCase().includes(q) ||
        (s.phone || '').toLowerCase().includes(q)
      );
    });
  }, [staff, searchQuery, roleFilter]);

  const resetForm = () => {
    setEditing(null);
    setStaffName('');
    setStaffCode('');
    setPhone('');
    setRole('shift_operator');
    setReason('');
  };

  const startEdit = (member: StaffMember) => {
    if (!canAssignRole(effectiveRole, member.role, member.role)) {
      onNotify('error', 'Admin cannot edit Super Admin staff records.');
      return;
    }
    setEditing(member);
    setStaffName(member.staffName);
    setStaffCode(member.staffCode);
    setPhone(member.phone || '');
    setRole(member.role);
    setReason('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await saveStaffMember({
        existingStaffList: staff,
        existing: editing,
        stationId,
        staffName,
        role,
        phone,
        staffCode,
        isActive: editing ? editing.isActive : true,
        reason: reason.trim() || (editing ? 'Staff profile updated' : 'New staff member added'),
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      onNotify(
        'success',
        editing
          ? `Updated staff "${staffName}" in shared directory (historical transactions keep original snapshot name).`
          : `Added staff "${staffName}" (${staffCode}) to shared Firestore staff directory.`
      );
      resetForm();
    } catch (err) {
      onNotify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (member: StaffMember) => {
    if (!canAssignRole(effectiveRole, member.role, member.role)) {
      onNotify('error', 'Privilege escalation blocked: Admin cannot modify Super Admin staff records.');
      return;
    }
    setSaving(true);
    try {
      await saveStaffMember({
        existingStaffList: staff,
        existing: member,
        stationId,
        staffName: member.staffName,
        role: member.role,
        phone: member.phone,
        staffCode: member.staffCode,
        isActive: !member.isActive,
        reason: !member.isActive ? 'Reactivated staff member' : 'Deactivated staff member (historical records preserved)',
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      onNotify(
        'success',
        `${member.staffName} ${!member.isActive ? 'activated' : 'deactivated'}. Historical transactions remain unchanged.`
      );
    } catch (err) {
      onNotify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
            <Shield className="w-4 h-4 text-slate-700" />
            Shared Staff Name Management ({staff.length} Staff — Real-Time Synchronized)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Operates on one shared Firestore <code className="font-num">staff</code> collection across Admin, Super Admin, Operator dropdowns, and Audit Logs. Deactivating a staff member prevents new assignments without altering historical transactions.
          </p>
        </div>
        {!isSuperAdmin && (
          <span className="text-[11px] font-semibold px-2.5 py-1 bg-amber-50 border border-amber-200 text-amber-900 rounded">
            Admin Mode: Super Admin Role Protected
          </span>
        )}
      </div>

      {/* Add / Edit Form */}
      <form onSubmit={handleSave} className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <strong className="text-slate-900">
            {editing ? `Edit Staff Member (${editing.staffCode})` : 'Add New Staff Member'}
          </strong>
          {editing && (
            <button type="button" onClick={resetForm} className="inline-flex items-center gap-1 text-slate-500">
              <X className="w-3.5 h-3.5" /> Cancel
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <input
            type="text"
            required
            value={staffName}
            onChange={(e) => setStaffName(e.target.value)}
            placeholder="Full Staff Name *"
            className="px-3 py-2 bg-white border border-slate-300 rounded-md"
          />
          <input
            type="text"
            required
            value={staffCode}
            onChange={(e) => setStaffCode(e.target.value.toUpperCase())}
            placeholder="Staff Code (e.g., DEF-01) *"
            className="px-3 py-2 bg-white border border-slate-300 rounded-md font-num"
          />
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Phone Number"
            className="px-3 py-2 bg-white border border-slate-300 rounded-md font-num"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="px-3 py-2 bg-white border border-slate-300 rounded-md"
          >
            {assignableRoles.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : editing ? 'Update Staff' : 'Add Staff'}
          </button>
        </div>
        {editing && (
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Audit reason for staff update (optional)"
            className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-md"
          />
        )}
      </form>

      {/* Search & Role Filter */}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by staff name, code, or phone..."
            className="w-full pl-8 pr-3 py-2 bg-white border border-slate-300 rounded-md"
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="px-3 py-2 bg-white border border-slate-300 rounded-md"
        >
          <option value="all">All Roles</option>
          {ALL_ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
      </div>

      {/* Staff Directory Table */}
      <div className="overflow-x-auto border border-slate-200 rounded-md">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <th className="py-2.5 px-4">Staff Name &amp; ID</th>
              <th className="py-2.5 px-3">Code</th>
              <th className="py-2.5 px-3">Role</th>
              <th className="py-2.5 px-3">Phone</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {filteredStaff.map((m) => {
              const protectedSuperAdmin = m.role === 'super_admin' && !isSuperAdmin;
              return (
                <tr key={m.staffId} className={!m.isActive ? 'opacity-65 bg-slate-50' : ''}>
                  <td className="py-2.5 px-4">
                    <div className="font-semibold text-slate-900">{m.staffName}</div>
                    <div className="text-[11px] font-num text-slate-500">{m.staffId}</div>
                  </td>
                  <td className="py-2.5 px-3 font-num font-semibold text-slate-800">{m.staffCode}</td>
                  <td className="py-2.5 px-3 font-medium">{ROLE_LABELS[m.role]}</td>
                  <td className="py-2.5 px-3 font-num text-slate-600">{m.phone || '—'}</td>
                  <td className="py-2.5 px-3">
                    <span
                      className={`font-semibold ${m.isActive ? 'text-emerald-700' : 'text-red-700'}`}
                    >
                      {m.isActive ? 'ACTIVE' : 'INACTIVE'}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => setHistoryMember(m)}
                      title="View staff audit history"
                      className="text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                    >
                      <History className="w-3.5 h-3.5" />
                    </button>
                    {!protectedSuperAdmin ? (
                      <>
                        <button
                          type="button"
                          onClick={() => startEdit(m)}
                          title="Edit staff details"
                          className="text-slate-600 hover:text-slate-900"
                        >
                          <Edit2 className="w-3.5 h-3.5 inline" />
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleToggleActive(m)}
                          className={`inline-flex items-center gap-1 font-medium underline ${
                            m.isActive ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {m.isActive ? (
                            <>
                              <UserX className="w-3.5 h-3.5" /> Deactivate
                            </>
                          ) : (
                            <>
                              <UserCheck className="w-3.5 h-3.5" /> Activate
                            </>
                          )}
                        </button>
                      </>
                    ) : (
                      <span className="text-[11px] text-slate-400">Protected</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {filteredStaff.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-500">
                  No staff members match the current filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Staff History Modal */}
      {historyMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 shadow-lg space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Staff Change History — {historyMember.staffName} ({historyMember.staffCode})
              </h3>
              <button type="button" onClick={() => setHistoryMember(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 text-xs">
              {(historyMember.history || []).map((h, i) => (
                <div key={i} className="py-2.5 space-y-0.5">
                  <div className="font-semibold text-slate-900">
                    {h.action.toUpperCase()} · {h.changedByName} ({ROLE_LABELS[h.changedByRole]})
                  </div>
                  <div className="font-num text-[11px] text-slate-500">{h.timestamp}</div>
                  {h.reason && <div className="text-slate-600">Reason: {h.reason}</div>}
                </div>
              ))}
              {(!historyMember.history || historyMember.history.length === 0) && (
                <div className="py-4 text-slate-500">No history entries recorded yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ===========================================================================
// Report Configuration Panel (16 Reports)
// ===========================================================================
interface ReportConfigurationPanelProps {
  configs: ReportConfiguration[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onNotify: (type: 'success' | 'error' | 'warning', text: string) => void;
  onDataChanged: () => Promise<void>;
}

export const ReportConfigurationPanel: React.FC<ReportConfigurationPanelProps> = ({
  configs,
  userProfile,
  effectiveRole,
  onNotify,
  onDataChanged,
}) => {
  const isSuperAdmin = effectiveRole === 'super_admin';
  const canEditFields = isSuperAdmin && canEditProtectedField(effectiveRole, 'report_config_fields');

  const [selectedId, setSelectedId] = useState(configs[0]?.reportId || 'daily_sales');
  const currentSaved = configs.find((c) => c.reportId === selectedId) ?? configs[0];

  const [draft, setDraft] = useState<ReportConfiguration>(currentSaved);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (currentSaved) {
      setDraft({
        ...currentSaved,
        allowedRoles: [...currentSaved.allowedRoles],
        availableExportFormats: [...currentSaved.availableExportFormats],
      });
      setReason('');
    }
  }, [currentSaved]);

  if (!isSuperAdmin) {
    return (
      <div
        role="alert"
        data-testid="report-config-access-denied"
        className="bg-white border border-amber-200 rounded-lg p-6 flex items-start gap-3 text-sm text-amber-950"
      >
        <Lock className="w-5 h-5 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
        <div>
          <div className="font-display font-bold">Access Denied — Report Configuration (Super Admin Only)</div>
          <p className="text-xs text-amber-900 mt-1">
            Report Configuration can only be viewed or modified by a Super Admin account.
          </p>
        </div>
      </div>
    );
  }

  const toggleRole = (role: UserRole) => {
    if (!canEditFields) return;
    setDraft((prev) => {
      const exists = prev.allowedRoles.includes(role);
      const next = exists
        ? prev.allowedRoles.filter((r) => r !== role)
        : [...prev.allowedRoles, role];
      return { ...prev, allowedRoles: next.length > 0 ? next : ['super_admin'] };
    });
  };

  const toggleFormat = (fmt: ReportExportFormat) => {
    if (!canEditFields) return;
    setDraft((prev) => {
      const exists = prev.availableExportFormats.includes(fmt);
      const next = exists
        ? prev.availableExportFormats.filter((f) => f !== fmt)
        : [...prev.availableExportFormats, fmt];
      return { ...prev, availableExportFormats: next };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditFields) {
      onNotify('error', 'Report configuration fields are editable by Super Admin only.');
      return;
    }
    if (reason.trim().length < 3) {
      onNotify('error', 'Enter a reason (min 3 characters) for updating this report configuration.');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveReportConfiguration({
        previousConfig: currentSaved,
        nextConfig: draft,
        reason: reason.trim(),
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setReason('');
      onNotify('success', `Saved "${saved.reportName}" configuration (v${saved.configVersion}) to Firestore.`);
    } catch (err) {
      onNotify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
            <FileBarChart2 className="w-4 h-4 text-slate-700" />
            Report Configuration (16 Reports)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Controls report visibility, role permissions, export formats (Excel/PDF/CSV/Print), approval/lock rules, DRAFT watermarks, and variance warnings across Reports &amp; Audit.
          </p>
        </div>
        {!canEditFields && (
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-amber-50 border border-amber-200 text-amber-900 rounded-md">
            <Lock className="w-3.5 h-3.5" />
            Read-Only View — Fields Editable by Super Admin Only
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Exact 16-Report Registry List */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
            Authoritative 16-Report Inventory ({configs.length} / 16)
          </div>
          <div className="divide-y divide-slate-200 max-h-[620px] overflow-y-auto text-xs">
            {configs.map((cfg) => {
              const active = cfg.reportId === selectedId;
              return (
                <button
                  key={cfg.reportId}
                  type="button"
                  onClick={() => setSelectedId(cfg.reportId)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active ? 'bg-slate-900 text-white' : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{cfg.reportName}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        cfg.enabled
                          ? active
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-emerald-50 text-emerald-700'
                          : 'bg-red-100 text-red-700'
                      }`}
                    >
                      {cfg.enabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className={`mt-1 text-[11px] ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                    {cfg.category} · v{cfg.configVersion} · {cfg.availableExportFormats.map((f) => f.toUpperCase()).join('/')}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Report Configuration Form */}
        {draft && (
          <form onSubmit={handleSave} className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-5 text-xs">
            <div className="border-b border-slate-200 pb-3">
              <div className="font-display text-base font-bold text-slate-900">{draft.reportName}</div>
              <div className="text-slate-500 mt-0.5">{draft.description}</div>
              <div className="mt-1 font-num text-[11px] text-slate-500">
                Report ID: {draft.reportId} · Category: {draft.category} · Config Version: v{draft.configVersion}
              </div>
            </div>

            {/* Enabled / Visible / Watermark / Variance Toggles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.enabled}
                  onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                />
                <span className="font-semibold">Enabled</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.visible}
                  onChange={(e) => setDraft({ ...draft, visible: e.target.checked })}
                />
                <span className="font-semibold">Visible</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.watermarkEnabled}
                  onChange={(e) => setDraft({ ...draft, watermarkEnabled: e.target.checked })}
                />
                <span className="font-semibold">DRAFT Watermark</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.showVarianceWarning}
                  onChange={(e) => setDraft({ ...draft, showVarianceWarning: e.target.checked })}
                />
                <span className="font-semibold">Variance Warning</span>
              </label>
            </div>

            {/* Allowed Roles */}
            <div>
              <div className="font-semibold text-slate-700 mb-2">Allowed Roles</div>
              <div className="flex flex-wrap gap-2">
                {ALL_ROLES.map((r) => (
                  <label
                    key={r}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-slate-200 rounded-md bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      disabled={!canEditFields}
                      checked={draft.allowedRoles.includes(r)}
                      onChange={() => toggleRole(r)}
                    />
                    <span>{ROLE_LABELS[r]}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Export Formats */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="font-semibold text-slate-700 mb-2">Available Export Formats</div>
                <div className="flex flex-wrap gap-2">
                  {ALL_EXPORT_FORMATS.map((fmt) => (
                    <label
                      key={fmt}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-slate-200 rounded-md bg-slate-50"
                    >
                      <input
                        type="checkbox"
                        disabled={!canEditFields}
                        checked={draft.availableExportFormats.includes(fmt)}
                        onChange={() => toggleFormat(fmt)}
                      />
                      <span className="uppercase font-semibold">{fmt}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Default Export Format</label>
                <select
                  disabled={!canEditFields}
                  value={draft.defaultExportFormat}
                  onChange={(e) => setDraft({ ...draft, defaultExportFormat: e.target.value as ReportExportFormat })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  {ALL_EXPORT_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Approval / Lock & Completeness Requirements */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Required Approval / Lock State</label>
                <select
                  disabled={!canEditFields}
                  value={draft.requiredApprovalState}
                  onChange={(e) =>
                    setDraft({ ...draft, requiredApprovalState: e.target.value as ReportApprovalRequirement })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  {(Object.keys(REPORT_APPROVAL_LABELS) as ReportApprovalRequirement[]).map((k) => (
                    <option key={k} value={k}>
                      {REPORT_APPROVAL_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Required Data Completeness</label>
                <select
                  disabled={!canEditFields}
                  value={draft.requiredDataCompleteness}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      requiredDataCompleteness: e.target.value as ReportConfiguration['requiredDataCompleteness'],
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  <option value="any">Any Calendar Days</option>
                  <option value="operating_days_only">Operating Days Only</option>
                  <option value="complete_days_only">Complete Operating Days Only</option>
                </select>
              </div>
            </div>

            {/* Date Filters & Business-Date Scope */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Default Date Filter</label>
                <select
                  disabled={!canEditFields}
                  value={draft.defaultDateFilter}
                  onChange={(e) =>
                    setDraft({ ...draft, defaultDateFilter: e.target.value as ReportDateFilterDefault })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  <option value="date">Single Business Date</option>
                  <option value="month">Month &amp; Year</option>
                  <option value="year">Full Calendar Year</option>
                  <option value="custom">Custom Range</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Business-Date Scope</label>
                <select
                  disabled={!canEditFields}
                  value={draft.businessDateScope}
                  onChange={(e) =>
                    setDraft({ ...draft, businessDateScope: e.target.value as ReportBusinessDateScope })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  <option value="single_day">Single Day</option>
                  <option value="period_range">Selected Period Range</option>
                  <option value="month_to_date">Month To Date</option>
                  <option value="all_operating_days">All Operating Days</option>
                </select>
              </div>
            </div>

            {/* Header, Footer & Watermark Text */}
            <div className="space-y-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Report Header Text</label>
                <input
                  type="text"
                  disabled={!canEditFields}
                  value={draft.headerText}
                  onChange={(e) => setDraft({ ...draft, headerText: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Report Footer Text</label>
                <input
                  type="text"
                  disabled={!canEditFields}
                  value={draft.footerText}
                  onChange={(e) => setDraft({ ...draft, footerText: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">DRAFT Watermark Banner Text</label>
                <input
                  type="text"
                  disabled={!canEditFields}
                  value={draft.draftWatermarkText}
                  onChange={(e) => setDraft({ ...draft, draftWatermarkText: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
            </div>

            {canEditFields && (
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Mandatory Audit Reason for Configuration Update *
                  </label>
                  <input
                    type="text"
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g., Require approved shifts before exporting monthly MS report"
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {saving ? 'Saving...' : `Save Configuration (v${draft.configVersion + 1})`}
                  </button>
                </div>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
};
