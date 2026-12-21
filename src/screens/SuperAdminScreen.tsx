import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Database,
  Edit2,
  FileBarChart2,
  History,
  Lock,
  Plus,
  Save,
  Search,
  Shield,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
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
} from '../services/firestoreService';
import type {
  AdminTabId,
  AuditLog,
  FuelProduct,
  FuelProductCode,
  LoaderExecutionHistory,
  MasterDataBundle,
  ModuleConfig,
  PaymentModeCategory,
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

  // Lubricants Catalog form
  const [lubeSku, setLubeSku] = useState('');
  const [lubeName, setLubeName] = useState('');
  const [lubePack, setLubePack] = useState('1 L');
  const [lubeMrp, setLubeMrp] = useState('');
  const [lubeOpening, setLubeOpening] = useState('0');

  // Dispensers & Nozzles
  const [dispCode, setDispCode] = useState('');
  const [dispName, setDispName] = useState('');
  const [nozDispenserId, setNozDispenserId] = useState('');
  const [nozNumber, setNozNumber] = useState('');
  const [nozProduct, setNozProduct] = useState<FuelProductCode>('MS');

  // Fuel Tanks
  const [tankCode, setTankCode] = useState('');
  const [tankName, setTankName] = useState('');
  const [tankProduct, setTankProduct] = useState<FuelProductCode>('MS');
  const [tankCapacity, setTankCapacity] = useState('20000');
  const [tankOpening, setTankOpening] = useState('0');

  // Fuel Rates
  const [rateProductId, setRateProductId] = useState('');
  const [rateValue, setRateValue] = useState('');
  const [rateDate, setRateDate] = useState(getTodayISO());
  const [rateRemarks, setRateRemarks] = useState('');

  // Shifts / Payment Modes / Expense Categories
  const [shiftName, setShiftName] = useState('');
  const [shiftStart, setShiftStart] = useState('06:00');
  const [shiftEnd, setShiftEnd] = useState('14:00');
  const [pmName, setPmName] = useState('');
  const [pmCategory, setPmCategory] = useState<PaymentModeCategory>('digital');
  const [pmReqRef, setPmReqRef] = useState(true);
  const [pmTrackBank, setPmTrackBank] = useState(true);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');

  // Modules & General Settings
  const [modules, setModules] = useState<ModuleConfig>({ ...DEFAULT_MODULE_CONFIG });
  const [currency, setCurrency] = useState('INR');
  const [currencySymbol, setCurrencySymbol] = useState('₹');
  const [dateFormat, setDateFormat] = useState('DD-MM-YYYY');
  const [reportFooterNote, setReportFooterNote] = useState('');
  const [allowOperatorEditDrafts, setAllowOperatorEditDrafts] = useState(true);
  const [requireClosingRemarks, setRequireClosingRemarks] = useState(false);
  const [pettyCashFloatAmount, setPettyCashFloatAmount] = useState(String(DEFAULT_PETTY_CASH_FLOAT));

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
          <h2 className="font-display text-base font-bold text-slate-900">B. Fuel Products (MS &amp; HSD)</h2>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.fuelProducts.map((p: FuelProduct) => (
              <div key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div>
                  <div className="font-semibold text-sm text-slate-900">{p.code} — {p.name}</div>
                  <div className="font-num text-slate-500">Rate: {formatINR(p.currentRate)} / {p.unit} · {p.active ? 'ENABLED' : 'DISABLED'}</div>
                </div>
                {canEditMasterFields && (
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
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Lubricants Catalog */}
      {activeTab === 'lubricantsCatalog' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <h2 className="font-display text-base font-bold text-slate-900">Lubricants Catalog (Independent Stock SKUs)</h2>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await saveLubricantProduct(
                    {
                      stationId,
                      skuCode: lubeSku,
                      name: lubeName,
                      packSize: lubePack,
                      unit: 'Units',
                      mrp: Number(lubeMrp),
                      openingStock: Number(lubeOpening),
                      active: true,
                    },
                    userProfile.uid,
                    userProfile.displayName,
                    effectiveRole
                  );
                  setLubeSku('');
                  setLubeName('');
                  setLubeMrp('');
                  setLubeOpening('0');
                }, 'Lubricant SKU saved.');
              }}
              className="grid grid-cols-1 sm:grid-cols-6 gap-2"
            >
              <input type="text" required value={lubeSku} onChange={(e) => setLubeSku(e.target.value)} placeholder="SKU Code *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="text" required value={lubeName} onChange={(e) => setLubeName(e.target.value)} placeholder="Product Name (e.g., HP SKUTEX 800 ML) *" className="sm:col-span-2 px-2.5 py-2 border border-slate-300 rounded" />
              <input type="text" required value={lubePack} onChange={(e) => setLubePack(e.target.value)} placeholder="Pack Size" className="px-2.5 py-2 border border-slate-300 rounded" />
              <input type="number" step="0.01" required value={lubeMrp} onChange={(e) => setLubeMrp(e.target.value)} placeholder="MRP (₹) *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <button type="submit" disabled={saving} className="px-3 py-2 font-semibold text-white bg-slate-900 rounded">Add SKU</button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.lubricantProducts.map((p) => (
              <div key={p.id} className="p-3 flex items-center justify-between">
                <div>
                  <span className="font-num font-semibold">{p.skuCode}</span> · {p.name} ({p.packSize}) · MRP {formatINR(p.mrp)} · Opening: <span className="font-num">{p.openingStock}</span>
                </div>
                <span className="font-semibold text-slate-600">{p.active ? 'ACTIVE' : 'DISABLED'}</span>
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
            <h2 className="font-display text-sm font-bold text-slate-900">Dispensers</h2>
            {canEditMasterFields && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction(async () => {
                    await saveDispenser({ stationId, code: dispCode, name: dispName, active: true }, userProfile.uid, userProfile.displayName, effectiveRole);
                    setDispCode('');
                    setDispName('');
                  }, 'Dispenser saved.');
                }}
                className="flex gap-2"
              >
                <input type="text" required value={dispCode} onChange={(e) => setDispCode(e.target.value)} placeholder="DU-03" className="w-28 px-2.5 py-1.5 border border-slate-300 rounded" />
                <input type="text" required value={dispName} onChange={(e) => setDispName(e.target.value)} placeholder="Dispenser Name" className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded" />
                <button type="submit" disabled={saving} className="px-3 py-1.5 font-semibold text-white bg-slate-900 rounded">Add</button>
              </form>
            )}
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
              {masterData.dispensers.map((d) => (
                <div key={d.id} className="p-3 flex justify-between">
                  <span><strong className="font-num">{d.code}</strong> · {d.name}</span>
                  <span>{d.active ? 'Active' : 'Disabled'}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h2 className="font-display text-sm font-bold text-slate-900">Nozzles</h2>
            {canEditMasterFields && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const disp = masterData.dispensers.find((d) => d.id === nozDispenserId);
                  if (!disp) return;
                  void runAction(async () => {
                    await saveNozzle({ stationId, dispenserId: disp.id, dispenserName: disp.name, nozzleNumber: nozNumber, productCode: nozProduct, active: true }, userProfile.uid, userProfile.displayName, effectiveRole);
                    setNozNumber('');
                  }, 'Nozzle saved.');
                }}
                className="grid grid-cols-3 gap-2"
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
                  <button type="submit" disabled={saving} className="px-3 py-1.5 font-semibold text-white bg-slate-900 rounded">Add</button>
                </div>
              </form>
            )}
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
              {masterData.nozzles.map((n) => (
                <div key={n.id} className="p-3 flex justify-between">
                  <span><strong>{n.nozzleNumber}</strong> · {n.dispenserName} ({n.productCode})</span>
                  <span>{n.active ? 'Active' : 'Disabled'}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Fuel Tanks */}
      {activeTab === 'tanks' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <h2 className="font-display text-base font-bold text-slate-900">Fuel Tanks (Capacity Master — e.g., 20,000 L)</h2>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await saveFuelTank(
                    {
                      stationId,
                      tankCode,
                      name: tankName,
                      productCode: tankProduct,
                      capacityLitres: Number(tankCapacity),
                      openingBookStock: Number(tankOpening),
                      active: true,
                    },
                    userProfile.uid,
                    userProfile.displayName,
                    effectiveRole
                  );
                  setTankCode('');
                  setTankName('');
                }, 'Fuel tank saved.');
              }}
              className="grid grid-cols-1 sm:grid-cols-6 gap-2"
            >
              <input type="text" required value={tankCode} onChange={(e) => setTankCode(e.target.value)} placeholder="TANK-MS-02 *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="text" required value={tankName} onChange={(e) => setTankName(e.target.value)} placeholder="Tank Name *" className="px-2.5 py-2 border border-slate-300 rounded" />
              <select value={tankProduct} onChange={(e) => setTankProduct(e.target.value as FuelProductCode)} className="px-2.5 py-2 border border-slate-300 rounded">
                <option value="MS">MS</option>
                <option value="HSD">HSD</option>
              </select>
              <input type="number" min="1" required value={tankCapacity} onChange={(e) => setTankCapacity(e.target.value)} placeholder="Capacity (L) *" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <input type="number" min="0" required value={tankOpening} onChange={(e) => setTankOpening(e.target.value)} placeholder="Opening Stock (L)" className="px-2.5 py-2 border border-slate-300 rounded font-num" />
              <button type="submit" disabled={saving} className="px-3 py-2 font-semibold text-white bg-slate-900 rounded">Add Tank</button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.tanks.map((t) => (
              <div key={t.id} className="p-3 flex justify-between">
                <span><strong className="font-num">{t.tankCode}</strong> · {t.name} ({t.productCode}) · Capacity: <strong className="font-num">{t.capacityLitres.toLocaleString('en-IN')} L</strong></span>
                <span className="font-num">Opening: {t.openingBookStock.toLocaleString('en-IN')} L</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* D. Fuel Rates */}
      {activeTab === 'rates' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5 text-xs">
          <h2 className="font-display text-base font-bold text-slate-900">D. Fuel Rates &amp; Effective-Date History</h2>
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
          <h2 className="font-display text-base font-bold text-slate-900">E. Operational Shifts</h2>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await saveShift({ stationId, name: shiftName, startTime: shiftStart, endTime: shiftEnd, active: true }, userProfile.uid, userProfile.displayName, effectiveRole);
                  setShiftName('');
                }, 'Shift saved.');
              }}
              className="flex flex-wrap gap-2"
            >
              <input type="text" required value={shiftName} onChange={(e) => setShiftName(e.target.value)} placeholder="Shift Name" className="flex-1 px-3 py-2 border border-slate-300 rounded" />
              <input type="time" value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} className="px-3 py-2 font-num border border-slate-300 rounded" />
              <input type="time" value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} className="px-3 py-2 font-num border border-slate-300 rounded" />
              <button type="submit" disabled={saving} className="px-4 py-2 font-semibold text-white bg-slate-900 rounded">Add Shift</button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.shifts.map((s) => (
              <div key={s.id} className="p-3 flex justify-between">
                <span><strong>{s.name}</strong> ({s.startTime}–{s.endTime})</span>
                <span>{s.active ? 'Active' : 'Disabled'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* F. Payment Modes */}
      {activeTab === 'paymentModes' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <h2 className="font-display text-base font-bold text-slate-900">F. Payment Modes</h2>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await savePaymentMode({ stationId, name: pmName, category: pmCategory, requiresReference: pmReqRef, trackBankSettlement: pmCategory === 'digital' ? pmTrackBank : false, active: true }, userProfile.uid, userProfile.displayName, effectiveRole);
                  setPmName('');
                }, 'Payment mode saved.');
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
              <button type="submit" disabled={saving} className="px-4 py-2 font-semibold text-white bg-slate-900 rounded">Add Mode</button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.paymentModes.map((m) => (
              <div key={m.id} className="p-3 flex justify-between">
                <span><strong>{m.name}</strong> · {m.category.toUpperCase()}</span>
                <span>{m.active ? 'Active' : 'Disabled'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* G. Expense Categories */}
      {activeTab === 'expenseCategories' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
          <h2 className="font-display text-base font-bold text-slate-900">G. Expense Categories</h2>
          {canEditMasterFields && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await saveExpenseCategory({ stationId, name: catName, description: catDesc, active: true }, userProfile.uid, userProfile.displayName, effectiveRole);
                  setCatName('');
                  setCatDesc('');
                }, 'Expense category saved.');
              }}
              className="flex flex-wrap gap-2"
            >
              <input type="text" required value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Category Name" className="flex-1 px-3 py-2 border border-slate-300 rounded" />
              <input type="text" value={catDesc} onChange={(e) => setCatDesc(e.target.value)} placeholder="Description" className="flex-1 px-3 py-2 border border-slate-300 rounded" />
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1 px-4 py-2 font-semibold text-white bg-slate-900 rounded">
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.expenseCategories.map((c) => (
              <div key={c.id} className="p-3 flex justify-between">
                <span><strong>{c.name}</strong> {c.description ? `— ${c.description}` : ''}</span>
                <span>{c.active ? 'Active' : 'Disabled'}</span>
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
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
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
              <input type="text" disabled value={dateFormat} className="w-full px-3 py-2 font-num border border-slate-300 rounded-md bg-slate-100" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Petty Cash Float (₹)</label>
              <input type="number" disabled={!canEditMasterFields} value={pettyCashFloatAmount} onChange={(e) => setPettyCashFloatAmount(e.target.value)} className="w-full px-3 py-2 font-num border border-slate-300 rounded-md disabled:bg-slate-100" />
            </div>
            <div className="md:col-span-4">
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
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs leading-relaxed text-slate-700">
          <h2 className="font-display text-base font-bold text-slate-900">Product Guide &amp; Authoritative Formulas</h2>
          <ul className="space-y-2 list-disc list-inside">
            <li><strong>Retail Sales:</strong> Net Litres = Closing Meter − Opening Meter − Testing; Sales Amount = Net Litres × Applicable Rate.</li>
            <li><strong>Meter Rollover:</strong> Net Litres = (Configured Meter Capacity − Opening + Closing) − Testing (requires explicit rollover flag, reference, and reason).</li>
            <li><strong>Tank Stock:</strong> Closing Book Stock = Opening Book Stock + Approved Tanker Receipts − Meter Sales ± Approved Stock Adjustments; Stock Variance = Physical Dip Stock − Closing Book Stock.</li>
            <li><strong>Cash Reconciliation:</strong> Expected Cash = Retail Cash Collections − Cash Drawer Expenses (Petty Cash ₹5,000 float and Lubricants Cash strictly excluded); Cash Reconciliation Difference = Actual Cash − Expected Cash.</li>
            <li><strong>Lubricants Stock:</strong> Closing Stock = Opening Stock + Purchases − Sales − Approved Write-offs ± Approved Adjustments.</li>
          </ul>
        </div>
      )}

      {/* Screen Flow & Usage Guide */}
      {activeTab === 'screenFlow' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3 text-xs leading-relaxed text-slate-700">
          <h2 className="font-display text-base font-bold text-slate-900">Screen Flow &amp; Daily Operational Guide</h2>
          <ol className="list-decimal list-inside space-y-1.5">
            <li><strong>Shift Operator:</strong> Enter Retail MS &amp; HSD nozzle readings (DRAFT → SUBMITTED), Tank Dips, Collections (Digital starts PENDING), Credit Slips, Cash Denomination tally, and Expenses.</li>
            <li><strong>Supervisor / Manager:</strong> Review &amp; approve shifts, settle digital payments with normalized UTR, approve tank dips &amp; cash tallies, and close business day.</li>
            <li><strong>Owner:</strong> Review financial reports &amp; audit logs, mark closed days VERIFIED, authorize exceptional unlocks/reopens/reversals &amp; stock adjustments.</li>
            <li><strong>Admin:</strong> Manage shared staff directory and permitted administrative screens (strictly excluded from H. Modules, Reference Data Loaders, and Super Admin role administration).</li>
            <li><strong>Super Admin:</strong> Full governance including H. Modules, 17-12-2026 Reference Register Loader, Super Admin role management, and protected field editing.</li>
          </ol>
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
