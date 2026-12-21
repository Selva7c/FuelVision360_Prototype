import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Database,
  Edit2,
  FileBarChart2,
  History,
  Lock,
  Plus,
  Save,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { parseFriendlyError } from '../firebase';
import {
  ALL_ROLES,
  canAccessAdminTab,
  canAssignRole,
  canEditProtectedField,
  ROLE_LABELS,
} from '../utils/calculations';
import {
  DEFAULT_MODULE_CONFIG,
  deleteMasterCatalogItem,
  fetchAuditLogs,
  fetchLoaderHistory,
  fetchStationUsers,
  initializeDefaultStationMasterData,
  load17Dec2026ReferenceRegister,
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
  updateFuelRateWithHistory,
  updateUserRoleAndStatus,
  type DeletableMasterCollection,
} from '../services/firestoreService';
import type {
  AdminTabId,
  AuditLog,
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
  Shift,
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

const ALL_ADMIN_TABS: Array<{ id: AdminTabId; label: string; superAdminOnly?: boolean }> = [
  { id: 'station', label: 'A. Station Details' },
  { id: 'products', label: 'B. Fuel Products' },
  { id: 'lubricantsCatalog', label: 'Lubricants Catalog' },
  { id: 'dispensers', label: 'C. Dispensers & Nozzles' },
  { id: 'tanks', label: 'Fuel Tanks' },
  { id: 'rates', label: 'D. Fuel Rates' },
  { id: 'shifts', label: 'E. Shifts' },
  { id: 'paymentModes', label: 'F. Payment Modes' },
  { id: 'expenseCategories', label: 'G. Expense Categories' },
  { id: 'modules', label: 'H. Modules', superAdminOnly: true },
  { id: 'general', label: 'I. General Settings' },
  { id: 'staffAudit', label: 'Staff & Audit Log' },
  { id: 'reportConfig', label: 'Report Configuration (16 Reports)' },
  { id: 'productGuide', label: 'Product Guide & Formulas' },
  { id: 'screenFlow', label: 'Screen Flow & Usage Guide' },
  { id: 'referenceLoader', label: 'Reference Data Loader (17-12-2026)', superAdminOnly: true },
];

const MODULE_META: Array<{ key: keyof ModuleConfig; label: string; description: string }> = [
  { key: 'dashboard', label: 'Dashboard', description: 'Daily KPIs, MS vs HSD charts, payment breakdown, and sales trend.' },
  { key: 'retail', label: 'Retail MS & HSD', description: 'Combined MS & HSD nozzle meter readings with DRAFT → SUBMITTED → APPROVED hard-lock.' },
  { key: 'tankStock', label: 'Fuel Stock, Tank Dip & Tanker Receipts', description: 'Authoritative tank book stock, capacity validation, and tank dip lifecycle.' },
  { key: 'collections', label: 'Collections', description: 'Separated Cash, UPI, Card/POS, and Credit collections with UTR settlement idempotency.' },
  { key: 'creditLedger', label: 'Credit Ledger', description: 'Normalized customer identities and immutable credit sales/collections ledger.' },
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
  onDataChanged: () => Promise<void>;
}

export const SuperAdminScreen: React.FC<SuperAdminScreenProps> = ({
  panelMode,
  stationId,
  masterData,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const toastScope = panelMode === 'super_admin' ? 'superAdmin' : 'admin';
  const { toasts, notify, dismiss } = useScreenToast(toastScope);
  const isSuperAdmin = effectiveRole === 'super_admin';
  // Respects user requirement: "Keep the fields editable for only super admin"
  const canEditMasterFields = canEditProtectedField(effectiveRole, 'station_config_fields');

  const visibleTabs = useMemo(
    () => ALL_ADMIN_TABS.filter((t) => canAccessAdminTab(effectiveRole, t.id)),
    [effectiveRole]
  );

  const [activeTab, setActiveTab] = useState<AdminTabId>('station');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    collectionName: DeletableMasterCollection;
    id: string;
    label: string;
  } | null>(null);

  // Ensure Admin can never land on excluded tabs (`modules` or `referenceLoader`)
  useEffect(() => {
    if (!canAccessAdminTab(effectiveRole, activeTab)) {
      setActiveTab('station');
    }
  }, [activeTab, effectiveRole]);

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

  useEffect(() => {
    if (masterData.station) {
      setStationName(masterData.station.name);
      setStationAddress(masterData.station.address || '');
      setStationPhone(masterData.station.phone || '');
      setStationEmail(masterData.station.email || '');
      setOilCompany(masterData.station.oilCompany || '');
      setDealerCode(masterData.station.dealerCode || '');
      setBusinessDetails(masterData.station.businessDetails || '');
    }
    if (masterData.config) {
      setModules({ ...DEFAULT_MODULE_CONFIG, ...masterData.config.modules });
      setCurrency(masterData.config.currency || 'INR');
      setCurrencySymbol(masterData.config.currencySymbol || '₹');
      setDateFormat(masterData.config.dateFormat || 'DD-MM-YYYY');
      setReportFooterNote(masterData.config.reportFooterNote || '');
      setAllowOperatorEditDrafts(Boolean(masterData.config.allowOperatorEditDrafts));
      setRequireClosingRemarks(Boolean(masterData.config.requireClosingRemarks));
      setPettyCashFloatAmount(String(masterData.config.pettyCashFloatAmount ?? DEFAULT_PETTY_CASH_FLOAT));
      setDefaultMeterCapacity(String(masterData.config.defaultMeterCapacity ?? 999999.99));
    }
    if (!nozDispenserId && masterData.dispensers.length > 0) {
      setNozDispenserId(masterData.dispensers[0].id);
    }
    if (!rateProductId && masterData.fuelProducts.length > 0) {
      setRateProductId(masterData.fuelProducts[0].id);
    }
  }, [masterData, nozDispenserId, rateProductId]);

  useEffect(() => {
    if (activeTab === 'staffAudit') {
      void Promise.all([fetchStationUsers(stationId), fetchAuditLogs(stationId)])
        .then(([u, logs]) => {
          setUsers(u);
          setAuditLogs(logs);
        })
        .catch((err) => notify('error', parseFriendlyError(err)));
    } else if (activeTab === 'referenceLoader' && isSuperAdmin) {
      void fetchLoaderHistory(stationId).then(setLoaderHistory);
    }
  }, [activeTab, stationId, isSuperAdmin, notify]);

  const runAction = async (fn: () => Promise<unknown>, successMessage: string) => {
    setSaving(true);
    try {
      await fn();
      await onDataChanged();
      notify('success', successMessage);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveStation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditMasterFields) {
      notify('error', 'Configuration fields are editable by Super Admin only.');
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

  const handleExecuteReferenceLoader = async () => {
    if (!isSuperAdmin) {
      notify('error', 'Only Super Admin may execute reference-data loaders.');
      return;
    }
    setSaving(true);
    try {
      const rec = await load17Dec2026ReferenceRegister({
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
        `17 Dec 2026 Reference Register Loader completed (v${rec.newVersion}): created ${rec.createdCount}, preserved ${rec.skippedExistingCount} existing docs without overwriting operational data.`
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

      {/* Role Context Banner */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div>
          <strong className="text-slate-900 font-display text-sm">
            {isSuperAdmin ? 'Super Admin Console — Full System Authority' : 'Admin Panel — Station Administration'}
          </strong>
          <p className="text-slate-500 mt-0.5">
            {isSuperAdmin
              ? 'Full access including H. Modules, 17-12-2026 Reference Data Loader, Super Admin role governance, and editable master configuration fields.'
              : 'Full access to permitted administrative categories & Shared Staff Management. H. Modules, Reference Data Loaders, and Super Admin role assignment are strictly excluded. Protected master fields are editable by Super Admin only.'}
          </p>
        </div>
        {!canEditMasterFields && (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-50 border border-amber-200 text-amber-900 rounded font-semibold">
            <Lock className="w-3.5 h-3.5" /> Protected Config Fields: Super Admin Editable Only
          </span>
        )}
      </div>

      {/* Super Admin First-Time Station Setup Card */}
      {!masterData.station && isSuperAdmin && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h2 className="font-display text-base font-bold text-amber-950">
              Initialize DURAI ENERGY FUELS Master Data
            </h2>
            <p className="text-xs text-amber-900">
              Creates MS/HSD products, 20,000 L tanks, dispensers, nozzles, shifts, payment modes, expense categories, and 16-report registry (Lubricants disabled by default).
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              void runAction(
                () => initializeDefaultStationMasterData(userProfile.uid, userProfile.displayName, stationId, effectiveRole),
                'DURAI ENERGY FUELS station master data initialized.'
              )
            }
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
          >
            <Database className="w-4 h-4" />
            {saving ? 'Initializing...' : 'Initialize Station Master Data'}
          </button>
        </div>
      )}

      {/* Horizontal Section Tabs (H. Modules & Reference Loader strictly hidden/blocked for Admin) */}
      <div className="bg-white border border-slate-200 rounded-lg p-2 flex flex-wrap gap-1">
        {visibleTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === t.id
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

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
                placeholder="DURAI ENERGY FUELS"
                className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              />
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
                  <select value={nozTankId} onChange={(e) => setNozTankId(e.target.value)} className="sm:col-span-2 px-2 py-1.5 border border-slate-300 rounded">
                    <option value="">Linked Tank (optional)</option>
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
              {masterData.nozzles.map((n: Nozzle) => (
                <div key={n.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="text-slate-900">{n.nozzleNumber}</strong> · {n.dispenserName} ({n.productCode})
                    {n.meterCapacity ? <span className="text-slate-500 font-num"> · Cap {n.meterCapacity}</span> : null}{' '}
                    <span className={`ml-1.5 font-semibold ${n.active ? 'text-emerald-700' : 'text-red-700'}`}>
                      {n.active ? 'Active' : 'Disabled'}
                    </span>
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
              ))}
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
              className="grid grid-cols-1 sm:grid-cols-7 gap-2"
            >
              <input type="text" required value={tankCode} onChange={(e) => setTankCode(e.target.value)} placeholder="TANK-MS-02 *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="text" required value={tankName} onChange={(e) => setTankName(e.target.value)} placeholder="Tank Name *" className="px-2.5 py-2 border border-slate-300 rounded" />
              <select value={tankProduct} onChange={(e) => setTankProduct(e.target.value as FuelProductCode)} className="px-2.5 py-2 border border-slate-300 rounded">
                <option value="MS">MS</option>
                <option value="HSD">HSD</option>
              </select>
              <input type="number" min="1" required value={tankCapacity} onChange={(e) => setTankCapacity(e.target.value)} placeholder="Capacity (L) *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="number" min="0" required value={tankOpening} onChange={(e) => setTankOpening(e.target.value)} placeholder="Opening (L)" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="number" min="0" value={tankMinSafe} onChange={(e) => setTankMinSafe(e.target.value)} placeholder="Min Safe (L)" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <button type="submit" disabled={saving} className="px-3 py-2 font-semibold text-white bg-slate-900 rounded">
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
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">H. Application Modules (Super Admin Only)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Admin is strictly excluded from H. Modules in UI, backend Cloud Functions, and Firestore Security Rules. Toggling a module never deletes historical records.
            </p>
          </div>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {MODULE_META.map((item) => {
              const enabled = modules[item.key] !== false;
              return (
                <div key={item.key} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{item.label}</div>
                    <p className="text-xs text-slate-500">{item.description}</p>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setModules((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                      className="w-4 h-4 accent-slate-900"
                    />
                    <span className="text-xs font-semibold w-16">{enabled ? 'ENABLED' : 'DISABLED'}</span>
                  </label>
                </div>
              );
            })}
          </div>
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
                      true
                    ),
                  'H. Modules updated by Super Admin.'
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-md"
            >
              <Save className="w-3.5 h-3.5" /> Save Module Settings
            </button>
          </div>
        </div>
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

          {/* Immutable Audit Log Viewer */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="font-display text-sm font-bold text-slate-900">
                Immutable Append-Only Audit Log ({auditLogs.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Server Time</th>
                    <th className="py-2.5 px-3">Actor &amp; Role</th>
                    <th className="py-2.5 px-3">Operation</th>
                    <th className="py-2.5 px-4">Summary &amp; Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {auditLogs.slice(0, 60).map((log) => (
                    <tr key={log.id}>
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
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Report Configuration (16 Reports) */}
      {activeTab === 'reportConfig' && (
        <ReportConfigurationPanel
          configs={masterData.reportConfigurations}
          userProfile={userProfile}
          effectiveRole={effectiveRole}
          onNotify={notify}
          onDataChanged={onDataChanged}
        />
      )}

      {/* Product Guide & Formulas */}
      {activeTab === 'productGuide' && (
        <div className="space-y-5 text-xs leading-relaxed text-slate-700">
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-2">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-slate-900" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-slate-900">
                Product Guide &amp; Authoritative Financial Formulas — DURAI ENERGY FUELS
              </h2>
            </div>
            <p className="text-slate-600">
              FuelVision 360 enforces one single-source-of-truth calculation engine across every screen, Daily Summary, and all 16 Reports. No screen invents its own totals, and historical records (including the 17-12-2026 baseline) are never silently altered.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
              <h3 className="font-display text-sm font-bold text-slate-900">1. Retail MS &amp; HSD Nozzle Sales</h3>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded font-num text-[11px] space-y-1">
                <div><strong>Net Litres</strong> = Closing Meter − Opening Meter − Testing (L)</div>
                <div><strong>Sales Amount (₹)</strong> = Net Litres × Applicable Selling Rate (₹/L)</div>
                <div><strong>Meter Rollover Net Litres</strong> = (Configured Meter Capacity − Opening + Closing) − Testing</div>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                <li><strong>Opening Carryover:</strong> Suggested strictly from the prior <strong>APPROVED</strong> shift&apos;s closing reading (never from DRAFT or SUBMITTED shifts). Overriding requires a mandatory reason.</li>
                <li><strong>Validation:</strong> Closing ≥ Opening (unless explicit Rollover flag + reference + reason), Testing ≥ 0, Net Litres ≥ 0, Rate &gt; 0.</li>
                <li><strong>Historical Rate Protection:</strong> Effective-date rate history ensures past dates always use the rate valid on that business date.</li>
              </ul>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
              <h3 className="font-display text-sm font-bold text-slate-900">2. Tank Stock, Tanker Receipts &amp; Tank Dips</h3>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded font-num text-[11px] space-y-1">
                <div><strong>Closing Book Stock</strong> = Opening Book Stock + Approved Tanker Receipts − Meter Sales ± Approved Stock Adjustments</div>
                <div><strong>Stock Variance (L)</strong> = Physical Dip Stock − Closing Book Stock</div>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                <li><strong>Dip Independence:</strong> Tank dip variance NEVER automatically changes Book Stock. Only an explicitly authorized Stock Adjustment alters Book Stock.</li>
                <li><strong>Capacity Guardrail:</strong> Tank capacity (e.g., 20,000 L) blocks abnormal tanker receipts (such as 10,12,000.47 L) or forces mandatory exception review before acceptance.</li>
                <li><strong>Lifecycle:</strong> Tank Dips enforce DRAFT → SUBMITTED → APPROVED (immutable once approved).</li>
              </ul>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
              <h3 className="font-display text-sm font-bold text-slate-900">3. Collections, Payment Custody &amp; UTR Settlement</h3>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded font-num text-[11px] space-y-1">
                <div><strong>Total Received Collections</strong> = Retail Cash + UPI/Paytm + Card/POS + Other</div>
                <div><strong>Total Accounted Sales</strong> = Total Received Collections + Credit Sales (Receivables)</div>
                <div><strong>Sales vs Accounted Diff</strong> = Combined Fuel Sales − Total Accounted Sales</div>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                <li><strong>Digital Lifecycle:</strong> Digital receipts (UPI / Paytm / Card / POS) always start as <strong>PENDING</strong> → <strong>SUBMITTED</strong> → <strong>SETTLED</strong>. Card/POS is never merged into physical drawer cash.</li>
                <li><strong>UTR Idempotency:</strong> Normalized UTRs are registered in an atomic `utrRegistry`; concurrent or repeated settlement of the same UTR is blocked. Reversals create an independent reversal record rather than deleting history.</li>
              </ul>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
              <h3 className="font-display text-sm font-bold text-slate-900">4. Cash Denominations, Petty Cash &amp; Daily Reconciliation</h3>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded font-num text-[11px] space-y-1">
                <div><strong>Physical Cash Total</strong> = Σ (Note/Coin Value × Count) across ₹500 to ₹1</div>
                <div><strong>Expected Drawer Cash</strong> = Retail Cash Collections − Cash Drawer Expenses</div>
                <div><strong>Cash Reconciliation Diff</strong> = Actual Physical Cash − Expected Drawer Cash</div>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                <li><strong>Strict Custody Separation:</strong> The ₹5,000 Petty Cash Float, Lubricants Cash, Digital Collections, Card/POS Collections, and Credit Receivables are tracked in separate custody buckets and never double-counted into Drawer Cash.</li>
                <li><strong>Short / Excess Cash:</strong> Negative difference displays as <em>Cash Reconciliation Difference (Short Cash)</em>; positive displays as <em>(Excess Cash)</em>. Differences are never auto-posted as expenses or profit.</li>
              </ul>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
              <h3 className="font-display text-sm font-bold text-slate-900">5. Credit Ledger &amp; Customer Identity Integrity</h3>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded font-num text-[11px] space-y-1">
                <div><strong>Customer Outstanding</strong> = Σ Credit Sales − Σ Credit Collections ± Approved Adjustments</div>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                <li><strong>Normalized Customers:</strong> Case/whitespace variants (e.g., &ldquo;Balu &amp; co&rdquo; vs &ldquo;Balu &amp; Co&rdquo;) resolve to one canonical customer identity without silently merging distinct parties.</li>
                <li><strong>Immutable Ledger:</strong> Every balance is computed directly from ledger rows; duplicate receipt references and unauthorized negative balances are blocked, and corrections use explicit reversals.</li>
              </ul>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
              <h3 className="font-display text-sm font-bold text-slate-900">6. Lubricants Stock Ledger &amp; 17-12-2026 Baseline</h3>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded font-num text-[11px] space-y-1">
                <div><strong>SKU Closing Stock</strong> = Opening Stock + Purchases − Sales − Approved Write-offs ± Approved Adjustments</div>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                <li><strong>Separate Lubes Cash:</strong> Daily Lubricants cash is reported separately and never silently merged into Retail Fuel Drawer Cash.</li>
                <li><strong>Baseline Preservation:</strong> Historical entries (17-12-2026 baseline, HP SKUTEX 800 ML, 2T Machine 1 meter history, and historical Cash Diff anomaly dates 11-12-2026, 20-12-2026, 21-12-2026) remain visible and untouched.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Screen Flow & Usage Guide */}
      {activeTab === 'screenFlow' && (
        <div className="space-y-6 text-xs leading-relaxed text-slate-700">
          {/* Overview Banner */}
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-slate-900">
                Complete Screen Flow &amp; Operational Usage Guide — DURAI ENERGY FUELS
              </h2>
            </div>
            <p className="text-slate-600">
              This guide explains the exact end-to-end daily petrol pump workflow across every screen in FuelVision 360: <strong>what each screen is</strong>, <strong>why it exists</strong>, <strong>who uses it</strong>, <strong>how to operate it step by step</strong>, and <strong>how data flows from shift opening to final owner verification and statutory reporting</strong>.
            </p>

            {/* Visual End-to-End Daily Flow Pipeline */}
            <div className="pt-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">
                End-to-End Daily Business-Date Workflow (Follow in Sequence)
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {[
                  '1. Dashboard (Select Date)',
                  '2. Retail MS & HSD (Meter Readings)',
                  '3. Tank Stock & Dip (Receipts & Dip)',
                  '4. Collections (Cash / UPI / POS / Credit)',
                  '5. Credit Ledger (Party Slips & Receipts)',
                  '6. Cash Denominations (Note/Coin Count)',
                  '7. Expenses (Vouchers & Custody)',
                  '8. Lubricants (SKU & 2T — Optional)',
                  '9. Daily Summary (Reconcile & Close)',
                  '10. Reports & Audit (16 Reports)',
                  '11. Admin / Super Admin (Governance)',
                ].map((step, idx, arr) => (
                  <React.Fragment key={step}>
                    <span className="px-2.5 py-1.5 bg-slate-900 text-white rounded font-medium">
                      {step}
                    </span>
                    {idx < arr.length - 1 && (
                      <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>

          {/* 5-Role Handoff & Lifecycle Matrix */}
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Five-Role Operational Handoff &amp; Approval Chain
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2 px-3">Role</th>
                    <th className="py-2 px-3">Primary Screens Used</th>
                    <th className="py-2 px-3">Operational Responsibilities</th>
                    <th className="py-2 px-3">Explicit Restrictions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">1. Shift Operator</td>
                    <td className="py-2.5 px-3">Dashboard, Retail MS &amp; HSD, Tank Stock &amp; Dip, Collections, Credit Ledger, Cash Denominations, Expenses, Lubricants</td>
                    <td className="py-2.5 px-3">Enter nozzle meter readings, tank dips, daily cash/UPI/card/credit collections, credit slips, note/coin counts, and station vouchers. Save as <strong>DRAFT</strong> and click <strong>Submit for Review</strong>.</td>
                    <td className="py-2.5 px-3 text-slate-600">Cannot approve own shifts, unlock approved records, settle bank UTRs, close business days, or access Admin/Super Admin.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">2. Supervisor / Manager</td>
                    <td className="py-2.5 px-3">All Operational Screens, Daily Summary, Reports &amp; Audit</td>
                    <td className="py-2.5 px-3">Verify submitted shifts &amp; tank dips, approve or return for correction (with mandatory reason), settle digital payments with UTR, approve cash denominations &amp; expenses, and transition Daily Summary to <strong>CLOSED</strong>.</td>
                    <td className="py-2.5 px-3 text-slate-600">Cannot self-approve own entries, cannot reopen closed days, cannot edit Super Admin config or run Reference Loaders.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">3. Owner</td>
                    <td className="py-2.5 px-3">Dashboard, Daily Summary, Reports &amp; Audit, Operational Review</td>
                    <td className="py-2.5 px-3">Audit daily financial reconciliation, mark closed days <strong>VERIFIED</strong>, inspect Cash Diff anomalies &amp; stock variances, authorize exceptional shift unlocks, day reopens, stock adjustments, and payment/expense reversals.</td>
                    <td className="py-2.5 px-3 text-slate-600">Cannot modify H. Modules or execute 17-12-2026 Reference Data Loaders.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">4. Admin</td>
                    <td className="py-2.5 px-3">All Operations + Admin Panel (Staff Directory, Reports Config &amp; Master Views)</td>
                    <td className="py-2.5 px-3">Manage the shared Staff Directory (add/edit/deactivate staff, assign roles up to Admin), review all administrative tabs and Audit Logs.</td>
                    <td className="py-2.5 px-3 text-slate-600">Strictly excluded from <strong>H. Modules</strong>, <strong>Reference Data Loaders</strong>, <strong>Super Admin role assignment</strong>, and Super Admin-only protected field edits.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">5. Super Admin</td>
                    <td className="py-2.5 px-3">Full Access to Every Screen &amp; All 16 Super Admin Tabs</td>
                    <td className="py-2.5 px-3">Full system governance: add/edit/enable/disable/delete master catalogs, update fuel rates, toggle <strong>H. Modules</strong>, configure all <strong>16 Reports</strong>, run <strong>17-12-2026 Reference Register Loader</strong>, and manage Super Admin roles.</td>
                    <td className="py-2.5 px-3 text-slate-600">Immutable Audit Logs and baseline history cannot be physically erased even by Super Admin.</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Detailed Screen-by-Screen Playbook */}
          <div className="space-y-4">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Detailed Screen-by-Screen Reference (What · Why · Who · How to Use · Controls · Flow)
            </h3>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {[
                {
                  title: '1. Dashboard',
                  badge: 'Daily Command Center',
                  what: 'Real-time executive overview of the selected Business Date showing MS & HSD sales, combined fuel revenue, expenses, cash/UPI/POS/credit breakdown, Fuel Stock Book Position, Total Outstanding Customer Credit, and 10-day sales trend charts.',
                  why: 'Lets operators, supervisors, and owners spot missing shifts, pending digital settlements, cash variance, low tank stock, or high credit receivables in one glance before closing the day.',
                  who: 'All 5 roles (read-only KPI summary with quick navigation shortcuts).',
                  how: [
                    'Pick the target Business Date in the top bar (all KPIs strictly filter by Business Date).',
                    'Check Reconciliation status (Matched / Variance / Pending Cash Count) and Shifts Saved count.',
                    'Click quick-action buttons (Enter Nozzle Readings, Collections, Tank Stock & Dip, Credit Ledger, Daily Summary) to jump straight into pending tasks.',
                  ],
                  flow: 'Aggregates live data from Retail MS & HSD, Tank Stock, Collections, Credit Ledger, Cash Denominations, Expenses, and Daily Closings.',
                },
                {
                  title: '2. Retail MS & HSD',
                  badge: 'DRAFT → SUBMITTED → APPROVED (Hard Lock)',
                  what: 'Shift-wise combined MS (Petrol) & HSD (Diesel) dispenser nozzle meter reading register.',
                  why: 'Establishes the authoritative daily fuel volume dispensed and expected revenue per shift, preventing meter manipulation, duplicate shift entries, or unauthorized post-approval edits.',
                  who: 'Shift Operator enters & submits; Supervisor/Manager or Owner approves/returns; Owner or Super Admin performs exceptional audited unlocks.',
                  how: [
                    'Select the Shift and assigned Staff Operator (pulled live from the shared Staff Directory).',
                    'Review auto-suggested Opening Meter readings carried forward from the prior APPROVED shift (if overriding, enter the mandatory override reason).',
                    'Enter Closing Meter and Testing (L) for each nozzle. Net Litres and Sales Amount calculate automatically using the effective rate for the Business Date.',
                    'For genuine mechanical/digital meter wrap-around, tick Rollover and provide Rollover Reference & Reason.',
                    'Click Save Draft while shift is running, then Submit for Review at shift handover. Once APPROVED, all inputs hard-lock.',
                  ],
                  flow: 'Feeds Net Litres into Tank Stock Book deductions, and feeds MS/HSD Revenue into Daily Summary and Reports (Reports 1–6 & 10–11).',
                },
                {
                  title: '3. Tank Stock & Dip',
                  badge: 'Book Stock vs Physical Dip Control',
                  what: 'Separate operational hub for Underground Tanker Receipts (HPCL loads), Daily Physical Tank Dip readings, and Authorized Stock Adjustments.',
                  why: 'Keeps physical tank custody separate from retail nozzle meters, detects underground leakage/evaporation/short deliveries, and blocks impossible quantities (e.g., 10,12,000.47 L on a 20,000 L tank).',
                  who: 'Operator logs receipts & dips; Supervisor approves; Owner/Super Admin authorizes abnormal exceptions & stock adjustments.',
                  how: [
                    'When a tanker arrives, enter Tank, Invoice Number (duplicate invoices blocked), Quantity (L), and Supplier/Vehicle details. Quantities exceeding tank capacity trigger an automatic block/exception workflow.',
                    'Measure physical dip stick reading and save as DRAFT → SUBMITTED → APPROVED.',
                    'Compare Physical Dip vs Closing Book Stock variance. Dip variance never alters Book Stock automatically.',
                    'Only if a verified calibration/shrinkage adjustment is approved, record an explicit Stock Adjustment with reason.',
                  ],
                  flow: 'Reads Meter Sales from Retail MS & HSD; feeds Tank Stock & Dip Reconciliation and Tanker Receipt Register reports (Reports 12–13).',
                },
                {
                  title: '4. Collections',
                  badge: 'PENDING → SUBMITTED → SETTLED (UTR Guard)',
                  what: 'Records all customer payments received against fuel sales separated cleanly by Cash, Paytm/UPI, Card/POS, Credit, and Other modes.',
                  why: 'Ensures digital payments are never treated as settled cash merely upon entry, prevents double-counting the same UTR/reference twice, and separates POS terminal swipes from drawer cash.',
                  who: 'Shift Operator records receipts; Supervisor/Manager submits & settles with bank UTR; Owner/Super Admin executes reversals.',
                  how: [
                    'Select Payment Mode, enter Amount, Reference/UTR (when required), Customer/Remarks, and save.',
                    'Cash entries count toward Retail Cash custody; UPI/Paytm/Card entries start in PENDING state.',
                    'Once bank credit is confirmed, Supervisor enters normalized UTR & Bank Settlement Reference and clicks Settle (atomic UTR registry blocks duplicate UTRs).',
                    'If an entry was made in error, use Reverse with mandatory reason — never physically delete settled payments.',
                  ],
                  flow: 'Feeds Retail Cash into Cash Denominations & Daily Summary; feeds Payment Mode Collections report (Report 7).',
                },
                {
                  title: '5. Credit Ledger',
                  badge: 'Normalized Customers · Immutable Ledger',
                  what: 'Customer master and immutable running ledger of Fleet/Party Credit Sales, Credit Collections (recoveries), and Reversals.',
                  why: 'Eliminates duplicate customer accounts caused by spelling/casing differences (e.g., "Balu & co" vs "Balu & Co"), prevents duplicate credit slips or over-collection, and computes balances strictly from ledger rows.',
                  who: 'Operator records credit slips; Supervisor records & settles recoveries; Owner/Super Admin manages reversals & adjustments.',
                  how: [
                    'Create or select a Customer (normalized name prevents accidental case/space duplicates).',
                    'Record a Credit Sale with unique Slip/Receipt Reference, Vehicle/Notes, and Amount.',
                    'When the customer pays later, record a Credit Collection with Receipt Ref and UTR (if bank/UPI).',
                    'Inspect live customer outstanding balance derived directly from the ledger; use Reversal for any correction.',
                  ],
                  flow: 'Updates Outstanding Credit on Dashboard, Credit Collections Today on Daily Summary, and Credit Ledger Statement (Report 14).',
                },
                {
                  title: '6. Cash Denominations',
                  badge: 'DRAFT → SUBMITTED → APPROVED · ₹5,000 Float Separate',
                  what: 'Physical cash drawer count sheet covering every Indian currency note and coin denomination (₹500, ₹200, ₹100, ₹50, ₹20, ₹10, ₹5, ₹2, ₹1).',
                  why: 'Provides verifiable physical proof of drawer cash at shift/day end while strictly keeping the ₹5,000 Petty Cash Float separate so float cash is never double-counted as sales cash.',
                  who: 'Shift Operator counts & saves DRAFT/SUBMITTED; Supervisor/Manager reviews & locks APPROVED.',
                  how: [
                    'Count physical notes and coins in the Retail Cash Drawer (excluding the ₹5,000 Petty Cash Float box and separate Lubricants cash box).',
                    'Enter counts for each denomination — Total Physical Cash computes live.',
                    'Compare Physical Cash against Expected Drawer Cash shown on screen.',
                    'Submit for Review and have Supervisor approve to lock the count sheet.',
                  ],
                  flow: 'Feeds Actual Physical Cash into Daily Summary Cash Reconciliation and Cash Denomination Report (Report 8).',
                },
                {
                  title: '7. Expenses',
                  badge: 'Custody-Separated · Duplicate Voucher Guard',
                  what: 'Daily station expenditure register capturing Category, Description, Amount, Voucher/Bill Number, and Custody Source (Cash Drawer / Petty Cash Float / Bank / Digital).',
                  why: 'Prevents duplicate bill reimbursement, stops Petty Cash expenses from distorting Retail Cash Drawer reconciliation, and protects closed business days from casual tampering.',
                  who: 'Operator creates draft vouchers; Supervisor approves; Owner/Super Admin handles reversals & closed-day adjustments.',
                  how: [
                    'Select Expense Category (from G. Expense Categories), Custody Source, Amount, Voucher/Bill No. (normalized duplicate check), and Description.',
                    'Save as DRAFT or Submit for approval. Cash Drawer expenses automatically deduct from Expected Drawer Cash; Petty Cash expenses deduct only from the ₹5,000 Petty Cash ledger.',
                    'Any edit requires a mandatory reason; approved expenses cannot be deleted — use Reverse instead.',
                  ],
                  flow: 'Feeds Cash Drawer vs Petty Cash deductions into Daily Summary and Expense Register (Report 9).',
                },
                {
                  title: '8. Daily Summary',
                  badge: 'OPEN → SUBMITTED → CLOSED → VERIFIED',
                  what: 'Single-source-of-truth daily financial closing statement uniting Fuel Sales, Separate Custody Balances, Collections, Expenses, Lubricants Cash (separate), Physical Cash Tally, and Short/Excess Cash Reconciliation.',
                  why: 'Guarantees that every daily total across Dashboard, Daily Summary, and Reports matches to the exact rupee, and freezes finalized days so historical books stay audit-clean.',
                  who: 'Supervisor/Manager submits & closes (CLOSED); Owner audits & verifies (VERIFIED) or performs audited Reopen with reason.',
                  how: [
                    'Select Business Date and verify all shifts are APPROVED, digital payments are SETTLED, and Cash Denominations are APPROVED.',
                    'Review Separate Custody Cards (Cash Drawer, ₹5,000 Petty Cash Float, Lubricants Cash, Digital/UPI, Card/POS, Credit Receivables).',
                    'Inspect Cash Reconciliation Difference (Short Cash if negative, Excess Cash if positive).',
                    'Add closing remarks and transition OPEN → SUBMITTED → CLOSED → VERIFIED. Once CLOSED/VERIFIED, day records lock.',
                  ],
                  flow: 'Controls day lock status across Retail/Expenses and drives Daily Closing Reconciliation & Monthly Summary reports (Reports 10–11).',
                },
                {
                  title: '9. Lubricants (Optional Module)',
                  badge: 'Independent SKU Stock & 2T Machine 1 Ledger',
                  what: 'Dedicated lubricants inventory & daily sales module tracking packed SKUs (e.g., HP SKUTEX 800 ML, HP Koolgard, HP Racer 4T) and loose 2T Machine 1 meter readings.',
                  why: 'Maintains an independent SKU stock ledger and prevents Lubes cash from leaking into Retail Fuel cash custody, while strictly preserving the 17-12-2026 baseline.',
                  who: 'Enabled/disabled exclusively by Super Admin under H. Modules. Operators log sales/purchases; Supervisors approve & lock.',
                  how: [
                    'Record SKU Sales, Purchases, Write-offs, or Approved Adjustments — selecting a SKU always loads its exact stored MRP & stock (never stale form defaults).',
                    'Record 2T Machine 1 opening/closing meter readings with DRAFT → SUBMITTED → APPROVED locking.',
                    'Review closing stock per SKU and separate Lubricants Cash total.',
                  ],
                  flow: 'Feeds Lubricants Stock & Sales Report (Report 15) and separate Lubricants Cash line on Daily Summary.',
                },
                {
                  title: '10. Reports & Audit (16 Reports)',
                  badge: 'RBAC · Format · Approval & Watermark Enforced',
                  what: 'Centralized reporting suite hosting all 16 official petrol pump operational, financial, stock, credit, lubricants, and audit exception reports with Excel, PDF, CSV, and Print-to-White-Paper output.',
                  why: 'Eliminates manual spreadsheet compilation, highlights missing/incomplete operating days and historical Cash Diff anomalies (11-12-2026, 20-12-2026, 21-12-2026), and enforces Report Configuration rules on every export.',
                  who: 'Visible reports and export formats depend on the signed-in user role and each report\'s configuration in Report Configuration (16 Reports).',
                  how: [
                    'Choose Period Mode (Daily / Monthly / Custom Range) and select one of the 16 Reports.',
                    'Inspect the Audit Completeness Notice to see missing operating days, unapproved shifts, unsettled UTRs, or Cash Diff anomalies.',
                    'Export via enabled Excel, PDF, CSV, or Print buttons. Exports automatically enforce approval requirements, embed audit metadata, apply DRAFT watermarks when configured, and log an audit event.',
                  ],
                  flow: 'Reads directly from all operational collections and honors every rule persisted in Report Configuration (16 Reports).',
                },
                {
                  title: '11. Admin & Super Admin Console',
                  badge: 'Centralized Master Data, Staff, Reports & Governance',
                  what: 'Complete configuration console covering Station Details, Fuel Products, Lubricants Catalog, Dispensers & Nozzles, Fuel Tanks, Fuel Rates, Shifts, Payment Modes, Expense Categories, H. Modules, General Settings, Shared Staff & Audit Log, Report Configuration (16 Reports), Guides, and 17-12-2026 Reference Loader.',
                  why: 'Centralizes station governance so dropdowns, rates, tank capacities, report rules, and staff identities stay synchronized in real time across the entire application.',
                  who: 'Super Admin has full edit/add/enable/disable/delete authority including H. Modules, Reference Data Loader, and Super Admin role governance. Admin has permitted administrative visibility & Shared Staff management (up to Admin role) without H. Modules, Reference Loader, or Super Admin escalation.',
                  how: [
                    'Configure Station Details (Tab A), Fuel Products (Tab B), Dispensers/Nozzles (Tab C), Tanks, Rates (Tab D), Shifts (Tab E), Payment Modes (Tab F), and Expense Categories (Tab G) using Add / Edit / Enable / Disable / Delete controls.',
                    'Manage Staff Names & Auth Roles in Staff & Audit Log (changes sync live across Admin, Super Admin, and all shift dropdowns).',
                    'Configure each of the 16 Reports (roles, export formats, approval gate, watermarks) under Report Configuration (16 Reports).',
                    'Super Admin toggles modules in H. Modules and manages the non-destructive 17-12-2026 Reference Loader.',
                  ],
                  flow: 'Drives every dropdown, rate lookup, tank capacity check, RBAC guard, module visibility toggle, and export gate across FuelVision 360.',
                },
              ].map((scr) => (
                <div key={scr.title} className="bg-white border border-slate-200 rounded-lg p-5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                    <h4 className="font-display text-sm font-bold text-slate-900">{scr.title}</h4>
                    <span className="px-2 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-700 rounded">
                      {scr.badge}
                    </span>
                  </div>
                  <div>
                    <strong className="text-slate-900">What it is:</strong> {scr.what}
                  </div>
                  <div>
                    <strong className="text-slate-900">Why it exists:</strong> {scr.why}
                  </div>
                  <div>
                    <strong className="text-slate-900">Who uses it:</strong> {scr.who}
                  </div>
                  <div>
                    <strong className="text-slate-900">How to use (Step by Step):</strong>
                    <ol className="list-decimal list-inside mt-1 space-y-1 text-slate-600">
                      {scr.how.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  </div>
                  <div className="pt-1.5 border-t border-slate-100 text-[11px] text-slate-600">
                    <strong className="text-slate-900">Data Flow &amp; Downstream Impact:</strong> {scr.flow}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Reference Data Loader (17-12-2026 Baseline) — STRICTLY SUPER ADMIN ONLY */}
      {activeTab === 'referenceLoader' && isSuperAdmin && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                17-12-2026 Baseline &amp; Reference Data Loader (Super Admin Only)
              </h2>
              <p className="text-slate-500 mt-0.5">
                Idempotent, non-destructive loader. Preserves all existing historical operational records and logs an immutable baseline reference snapshot.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLoaderModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              <Database className="w-4 h-4" />
              Load 17 Dec 2026 Reference Register
            </button>
          </div>

          {masterData.baselineReference && (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-2">
              <div className="font-semibold text-slate-900">
                Active Baseline Record: {masterData.baselineReference.baselineId} ({masterData.baselineReference.sourceVersion})
              </div>
              <div className="text-slate-600">
                Status: <strong>{masterData.baselineReference.reconciliationStatus}</strong> · Checksum: <code className="font-num">{masterData.baselineReference.sourceChecksum}</code>
              </div>
              <div className="pt-2 space-y-1.5">
                <div className="font-semibold text-amber-900">Baseline Discrepancies &amp; Unverified Workbook Items:</div>
                {masterData.baselineReference.discrepancies.map((d) => (
                  <div key={d.id} className="p-2.5 bg-white border border-amber-200 rounded">
                    <strong>{d.module} — {d.itemName}</strong> ({d.resolutionStatus}): {d.reason}
                  </div>
                ))}
              </div>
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

      {/* Mandatory Confirmation Modal for Load 17 Dec 2026 Reference Register */}
      {loaderModalOpen && isSuperAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 shadow-lg space-y-4 text-xs">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Confirm: Load 17 Dec 2026 Reference Register
                </h3>
                <p className="text-slate-600 mt-1">
                  Review operation impact before executing. Historical operational transactions will NOT be overwritten.
                </p>
              </div>
            </div>

            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1 font-num">
              <div>Operation: load_17_dec_2026_reference_register</div>
              <div>Target Collections: reportConfigurations, baselineReferences, loaderExecutionHistory</div>
              <div>Existing Report Configs Detected: {masterData.reportConfigurations.length}</div>
              <div>New Baseline Version: {masterData.baselineReference ? `v${Number(masterData.baselineReference.sourceVersion.replace(/\D/g, '') || 1) + 1}.0` : 'v1.0'}</div>
              <div>Records Overwritten: 0 (Strictly non-destructive / idempotent)</div>
              <div>Historical Data Impact: None — existing retail, collection, expense &amp; stock records remain untouched</div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mandatory Execution Reason *</label>
              <input
                type="text"
                value={loaderReason}
                onChange={(e) => setLoaderReason(e.target.value)}
                placeholder="e.g., Register 17-12-2026 baseline reference snapshot and missing report configs"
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
                {saving ? 'Executing...' : 'Confirm & Execute Loader'}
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
  // Respects user requirement: "Keep the fields editable for only super admin"
  const canEditFields = canEditProtectedField(effectiveRole, 'report_config_fields');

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
