import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Plus,
  Save,
  Shield,
} from 'lucide-react';
import { parseFriendlyError } from '../firebase';
import {
  DEFAULT_MODULE_CONFIG,
  fetchAuditLogs,
  fetchStationUsers,
  initializeDefaultStationMasterData,
  saveDispenser,
  saveExpenseCategory,
  saveFuelProduct,
  saveNozzle,
  savePaymentMode,
  saveShift,
  saveStationConfig,
  saveStationDetails,
  updateFuelRateWithHistory,
  updateUserRoleAndStatus,
} from '../services/firestoreService';
import type {
  AuditLog,
  FuelProduct,
  FuelProductCode,
  MasterDataBundle,
  ModuleConfig,
  PaymentModeCategory,
  UserProfile,
  UserRole,
} from '../types/models';
import { formatDateDDMMYYYY, formatINR, formatTimestampIST, getTodayISO } from '../utils/formatting';

type AdminTab =
  | 'station'
  | 'products'
  | 'dispensers'
  | 'rates'
  | 'shifts'
  | 'paymentModes'
  | 'expenseCategories'
  | 'modules'
  | 'general'
  | 'access';

const ADMIN_TABS: Array<{ id: AdminTab; label: string }> = [
  { id: 'station', label: 'A. Station Details' },
  { id: 'products', label: 'B. Fuel Products' },
  { id: 'dispensers', label: 'C. Dispensers & Nozzles' },
  { id: 'rates', label: 'D. Fuel Rates' },
  { id: 'shifts', label: 'E. Shifts' },
  { id: 'paymentModes', label: 'F. Payment Modes' },
  { id: 'expenseCategories', label: 'G. Expense Categories' },
  { id: 'modules', label: 'H. Modules' },
  { id: 'general', label: 'I. General Settings' },
  { id: 'access', label: 'Staff & Audit Log' },
];

const MODULE_META: Array<{ key: keyof ModuleConfig; label: string; description: string }> = [
  { key: 'dashboard', label: 'Dashboard', description: 'Daily KPIs, MS vs HSD charts, payment breakdown, and sales trend.' },
  { key: 'retail', label: 'Retail MS & HSD', description: 'Combined MS & HSD nozzle meter readings and shift sales calculations.' },
  { key: 'collections', label: 'Collections', description: 'Cash, Paytm, UPI, Card/POS, and Credit receivable collection capture.' },
  { key: 'cashDenominations', label: 'Cash Denominations', description: 'Physical ₹500–₹1 cash count sheet and expected-cash comparison.' },
  { key: 'expenses', label: 'Expenses', description: 'Daily operational expenses categorized by Super Admin rules.' },
  { key: 'dailySummary', label: 'Daily Summary', description: 'Consolidated daily closing and cash custody reconciliation statement.' },
  { key: 'reports', label: 'Reports & Audit', description: 'All 11 daily, monthly, and custom audit reports with Excel/PDF/CSV exports.' },
  {
    key: 'lubricants',
    label: 'Lubricants (Future Phase — Disabled by Default)',
    description:
      'Reserved module toggle for a future release. Disabled by default so Lubricants is hidden from sidebar, dashboard, and standard reports. Toggling never deletes historical records.',
  },
];

interface SuperAdminScreenProps {
  stationId: string;
  masterData: MasterDataBundle;
  userProfile: UserProfile;
  onDataChanged: () => Promise<void>;
}

export const SuperAdminScreen: React.FC<SuperAdminScreenProps> = ({
  stationId,
  masterData,
  userProfile,
  onDataChanged,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>('station');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Section A: Station Details
  const [stationName, setStationName] = useState('');
  const [stationAddress, setStationAddress] = useState('');
  const [stationPhone, setStationPhone] = useState('');
  const [stationEmail, setStationEmail] = useState('');
  const [oilCompany, setOilCompany] = useState('');
  const [dealerCode, setDealerCode] = useState('');
  const [businessDetails, setBusinessDetails] = useState('');

  // Section C: Dispenser & Nozzle forms
  const [dispCode, setDispCode] = useState('');
  const [dispName, setDispName] = useState('');
  const [nozDispenserId, setNozDispenserId] = useState('');
  const [nozNumber, setNozNumber] = useState('');
  const [nozProduct, setNozProduct] = useState<FuelProductCode>('MS');

  // Section D: Rate update
  const [rateProductId, setRateProductId] = useState('');
  const [rateValue, setRateValue] = useState('');
  const [rateDate, setRateDate] = useState(getTodayISO());
  const [rateRemarks, setRateRemarks] = useState('');

  // Section E: Shift
  const [shiftName, setShiftName] = useState('');
  const [shiftStart, setShiftStart] = useState('06:00');
  const [shiftEnd, setShiftEnd] = useState('14:00');

  // Section F: Payment Mode
  const [pmName, setPmName] = useState('');
  const [pmCategory, setPmCategory] = useState<PaymentModeCategory>('digital');
  const [pmReqRef, setPmReqRef] = useState(true);
  const [pmTrackBank, setPmTrackBank] = useState(true);

  // Section G: Expense Category
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');

  // Section H & I: Config
  const [modules, setModules] = useState<ModuleConfig>({ ...DEFAULT_MODULE_CONFIG });
  const [currency, setCurrency] = useState('INR');
  const [currencySymbol, setCurrencySymbol] = useState('₹');
  const [dateFormat, setDateFormat] = useState('DD-MM-YYYY');
  const [reportFooterNote, setReportFooterNote] = useState('');
  const [allowOperatorEditDrafts, setAllowOperatorEditDrafts] = useState(true);
  const [requireClosingRemarks, setRequireClosingRemarks] = useState(false);

  // Staff & Audit
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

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
    }
    if (!nozDispenserId && masterData.dispensers.length > 0) {
      setNozDispenserId(masterData.dispensers[0].id);
    }
    if (!rateProductId && masterData.fuelProducts.length > 0) {
      setRateProductId(masterData.fuelProducts[0].id);
    }
  }, [masterData, nozDispenserId, rateProductId]);

  useEffect(() => {
    if (activeTab === 'access') {
      void Promise.all([fetchStationUsers(stationId), fetchAuditLogs(stationId)])
        .then(([u, logs]) => {
          setUsers(u);
          setAuditLogs(logs);
        })
        .catch((err) => setFeedback({ type: 'error', text: parseFriendlyError(err) }));
    }
  }, [activeTab, stationId]);

  const runAction = async (fn: () => Promise<unknown>, successMessage: string) => {
    setSaving(true);
    setFeedback(null);
    try {
      await fn();
      await onDataChanged();
      setFeedback({ type: 'success', text: successMessage });
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleBootstrapDefaults = () =>
    runAction(
      () => initializeDefaultStationMasterData(userProfile.uid, userProfile.displayName, stationId),
      'Default station master data initialized in Firestore (MS, HSD, 2 dispensers, 4 nozzles, shifts, payment modes, expense categories, Lubricants disabled).'
    );

  const handleSaveStation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!stationName.trim()) {
      setFeedback({ type: 'error', text: 'Station name is required.' });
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
          userProfile.displayName
        ),
      'Station details updated in Firestore.'
    );
  };

  const handleToggleProduct = (p: FuelProduct) =>
    runAction(
      () => saveFuelProduct({ ...p, active: !p.active }, userProfile.uid, userProfile.displayName),
      `${p.code} (${p.name}) ${!p.active ? 'enabled' : 'disabled'}. Historical records preserved.`
    );

  const handleAddDispenser = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispCode.trim() || !dispName.trim()) return;
    void runAction(async () => {
      await saveDispenser(
        { stationId, code: dispCode, name: dispName, active: true },
        userProfile.uid,
        userProfile.displayName
      );
      setDispCode('');
      setDispName('');
    }, 'Dispenser added to Firestore.');
  };

  const handleAddNozzle = (e: React.FormEvent) => {
    e.preventDefault();
    const disp = masterData.dispensers.find((d) => d.id === nozDispenserId);
    if (!disp || !nozNumber.trim()) return;
    void runAction(async () => {
      await saveNozzle(
        {
          stationId,
          dispenserId: disp.id,
          dispenserName: disp.name,
          nozzleNumber: nozNumber,
          productCode: nozProduct,
          active: true,
        },
        userProfile.uid,
        userProfile.displayName
      );
      setNozNumber('');
    }, 'Nozzle mapped and saved.');
  };

  const handleUpdateRate = (e: React.FormEvent) => {
    e.preventDefault();
    const prod = masterData.fuelProducts.find((p) => p.id === rateProductId);
    const val = Number(rateValue);
    if (!prod || !Number.isFinite(val) || val <= 0) {
      setFeedback({ type: 'error', text: 'Select a fuel product and enter a positive selling rate.' });
      return;
    }
    void runAction(async () => {
      await updateFuelRateWithHistory({
        stationId,
        product: prod,
        newRate: val,
        effectiveDate: rateDate,
        remarks: rateRemarks,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
      });
      setRateValue('');
      setRateRemarks('');
    }, `${prod.code} rate updated to ${formatINR(val)}/L effective ${formatDateDDMMYYYY(rateDate)}. Historical transactions keep their original rates.`);
  };

  const handleAddShift = (e: React.FormEvent) => {
    e.preventDefault();
    if (!shiftName.trim()) return;
    void runAction(async () => {
      await saveShift(
        { stationId, name: shiftName, startTime: shiftStart, endTime: shiftEnd, active: true },
        userProfile.uid,
        userProfile.displayName
      );
      setShiftName('');
    }, 'Shift saved to Firestore.');
  };

  const handleAddPaymentMode = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pmName.trim()) return;
    void runAction(async () => {
      await savePaymentMode(
        {
          stationId,
          name: pmName,
          category: pmCategory,
          requiresReference: pmReqRef,
          trackBankSettlement: pmCategory === 'digital' ? pmTrackBank : false,
          active: true,
        },
        userProfile.uid,
        userProfile.displayName
      );
      setPmName('');
    }, 'Payment mode saved to Firestore.');
  };

  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!catName.trim()) return;
    void runAction(async () => {
      await saveExpenseCategory(
        { stationId, name: catName, description: catDesc, active: true },
        userProfile.uid,
        userProfile.displayName
      );
      setCatName('');
      setCatDesc('');
    }, 'Expense category saved to Firestore.');
  };

  const handleSaveConfig = () =>
    runAction(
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
          },
          userProfile.uid,
          userProfile.displayName
        ),
      'Station module toggles and general settings saved. Disabled modules are hidden without deleting historical data.'
    );

  return (
    <div className="space-y-6">
      {/* Uninitialized Station Quick Setup Card */}
      {!masterData.station && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h2 className="font-display text-base font-bold text-amber-950">
              Initialize FuelVision 360 Station Master Data
            </h2>
            <p className="text-xs text-amber-900 leading-relaxed">
              Your Firestore database is connected and empty. Click below to create the standard single-station starter configuration (MS &amp; HSD products, 2 dispensers, 4 nozzles, 3 shifts, Cash/Paytm/UPI/Card/Credit payment modes, expense categories, and Lubricants disabled by default).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleBootstrapDefaults()}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Database className="w-4 h-4" aria-hidden="true" />
            {saving ? 'Initializing...' : 'Initialize Default Station Setup'}
          </button>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`p-3.5 rounded-md border flex items-start gap-2.5 text-sm ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Horizontal Section Tabs */}
      <div className="bg-white border border-slate-200 rounded-lg p-2 flex flex-wrap gap-1">
        {ADMIN_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setActiveTab(t.id);
              setFeedback(null);
            }}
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

      {/* Section A: Station Details */}
      {activeTab === 'station' && (
        <form onSubmit={handleSaveStation} className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">A. Station Details</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Printed on all daily closing statements, Excel workbooks, and PDF audit reports.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="st-name" className="block text-xs font-medium text-slate-700 mb-1">
                Station Name *
              </label>
              <input
                id="st-name"
                type="text"
                required
                value={stationName}
                onChange={(e) => setStationName(e.target.value)}
                placeholder="e.g., Sri Lakshmi Fuel Station"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="st-oil" className="block text-xs font-medium text-slate-700 mb-1">
                Oil Marketing Company
              </label>
              <input
                id="st-oil"
                type="text"
                value={oilCompany}
                onChange={(e) => setOilCompany(e.target.value)}
                placeholder="IOCL / BPCL / HPCL / Nayara"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="st-phone" className="block text-xs font-medium text-slate-700 mb-1">
                Contact Phone
              </label>
              <input
                id="st-phone"
                type="text"
                value={stationPhone}
                onChange={(e) => setStationPhone(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="st-email" className="block text-xs font-medium text-slate-700 mb-1">
                Contact Email
              </label>
              <input
                id="st-email"
                type="email"
                value={stationEmail}
                onChange={(e) => setStationEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="st-dealer" className="block text-xs font-medium text-slate-700 mb-1">
                Dealer / Station Code
              </label>
              <input
                id="st-dealer"
                type="text"
                value={dealerCode}
                onChange={(e) => setDealerCode(e.target.value)}
                className="w-full px-3 py-2 text-sm font-num border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="st-biz" className="block text-xs font-medium text-slate-700 mb-1">
                Business Registration / Notes
              </label>
              <input
                id="st-biz"
                type="text"
                value={businessDetails}
                onChange={(e) => setBusinessDetails(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="st-addr" className="block text-xs font-medium text-slate-700 mb-1">
                Full Station Address
              </label>
              <textarea
                id="st-addr"
                rows={2}
                value={stationAddress}
                onChange={(e) => setStationAddress(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              Save Station Details
            </button>
          </div>
        </form>
      )}

      {/* Section B: Fuel Products */}
      {activeTab === 'products' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">B. Fuel Products (MS &amp; HSD)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Enable or disable fuel products and edit display names. Disabling hides the product from new nozzle entries without deleting historical sales.
            </p>
          </div>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {masterData.fuelProducts.map((p) => (
              <div key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="font-semibold text-sm text-slate-900">
                    {p.code} — {p.name}
                  </div>
                  <div className="text-xs text-slate-500 font-num mt-0.5">
                    Current Rate: {formatINR(p.currentRate)} / {p.unit} · Status: {p.active ? 'ENABLED' : 'DISABLED'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleToggleProduct(p)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border ${
                    p.active
                      ? 'text-amber-800 border-amber-300 bg-amber-50 hover:bg-amber-100'
                      : 'text-emerald-800 border-emerald-300 bg-emerald-50 hover:bg-emerald-100'
                  }`}
                >
                  {p.active ? 'Disable Product' : 'Enable Product'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Section C: Dispensers & Nozzles */}
      {activeTab === 'dispensers' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900">Dispensers</h2>
              <p className="text-xs text-slate-500">Define physical dispensing units on the forecourt.</p>
            </div>
            <form onSubmit={handleAddDispenser} className="flex flex-wrap gap-2">
              <input
                type="text"
                required
                value={dispCode}
                onChange={(e) => setDispCode(e.target.value)}
                placeholder="Code (e.g., DU-03)"
                className="w-32 px-3 py-1.5 text-xs border border-slate-300 rounded-md"
              />
              <input
                type="text"
                required
                value={dispName}
                onChange={(e) => setDispName(e.target.value)}
                placeholder="Dispenser Name"
                className="flex-1 min-w-[140px] px-3 py-1.5 text-xs border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
            </form>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md text-xs">
              {masterData.dispensers.map((d) => (
                <div key={d.id} className="p-3 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-num font-semibold text-slate-900">{d.code}</span> · {d.name}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(
                        () => saveDispenser({ ...d, active: !d.active }, userProfile.uid, userProfile.displayName),
                        `Dispenser ${d.code} ${!d.active ? 'enabled' : 'disabled'}.`
                      )
                    }
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                  >
                    {d.active ? 'Disable' : 'Enable'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900">Nozzles Mapped to MS / HSD</h2>
              <p className="text-xs text-slate-500">Map each nozzle to a dispenser and fuel type.</p>
            </div>
            <form onSubmit={handleAddNozzle} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={nozDispenserId}
                onChange={(e) => setNozDispenserId(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
              >
                {masterData.dispensers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                value={nozNumber}
                onChange={(e) => setNozNumber(e.target.value)}
                placeholder="Nozzle (e.g., N5)"
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
              />
              <div className="flex gap-2">
                <select
                  value={nozProduct}
                  onChange={(e) => setNozProduct(e.target.value as FuelProductCode)}
                  className="flex-1 px-2 py-1.5 text-xs border border-slate-300 rounded-md"
                >
                  <option value="MS">MS</option>
                  <option value="HSD">HSD</option>
                </select>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md"
                >
                  Add
                </button>
              </div>
            </form>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md text-xs">
              {masterData.nozzles.map((n) => (
                <div key={n.id} className="p-3 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-slate-900">{n.nozzleNumber}</span> · {n.dispenserName} ·{' '}
                    <span className={n.productCode === 'MS' ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                      {n.productCode}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(
                        () => saveNozzle({ ...n, active: !n.active }, userProfile.uid, userProfile.displayName),
                        `Nozzle ${n.nozzleNumber} ${!n.active ? 'enabled' : 'disabled'}.`
                      )
                    }
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                  >
                    {n.active ? 'Disable' : 'Enable'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Section D: Fuel Rates & History */}
      {activeTab === 'rates' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">D. Fuel Selling Rates &amp; Effective-Date History</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Updating a rate records an immutable history entry with its effective date. Previously saved retail transactions retain their original selling rate.
            </p>
          </div>
          <form onSubmit={handleUpdateRate} className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <div>
              <label htmlFor="rt-prod" className="block text-xs font-medium text-slate-700 mb-1">
                Product
              </label>
              <select
                id="rt-prod"
                value={rateProductId}
                onChange={(e) => setRateProductId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              >
                {masterData.fuelProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} (Current: {formatINR(p.currentRate)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="rt-val" className="block text-xs font-medium text-slate-700 mb-1">
                New Selling Rate (₹/L)
              </label>
              <input
                id="rt-val"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={rateValue}
                onChange={(e) => setRateValue(e.target.value)}
                placeholder="102.63"
                className="w-full px-3 py-2 text-xs font-num border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="rt-date" className="block text-xs font-medium text-slate-700 mb-1">
                Effective Date
              </label>
              <input
                id="rt-date"
                type="date"
                required
                value={rateDate}
                onChange={(e) => setRateDate(e.target.value)}
                className="w-full px-3 py-2 text-xs font-num border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="rt-rem" className="block text-xs font-medium text-slate-700 mb-1">
                Remarks
              </label>
              <input
                id="rt-rem"
                type="text"
                value={rateRemarks}
                onChange={(e) => setRateRemarks(e.target.value)}
                placeholder="Oil company price revision"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
            >
              Update Rate
            </button>
          </form>

          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <th className="py-2.5 px-4">Effective Date</th>
                  <th className="py-2.5 px-3">Product</th>
                  <th className="py-2.5 px-3 text-right">Rate (₹/L)</th>
                  <th className="py-2.5 px-3">Remarks</th>
                  <th className="py-2.5 px-4 text-right">Recorded At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {masterData.rateHistory.map((h) => (
                  <tr key={h.id}>
                    <td className="py-2 px-4 font-num font-medium text-slate-900">
                      {formatDateDDMMYYYY(h.effectiveDate)}
                    </td>
                    <td className="py-2 px-3 font-semibold">{h.productCode}</td>
                    <td className="py-2 px-3 text-right font-num font-semibold">{formatINR(h.rate)}</td>
                    <td className="py-2 px-3 text-slate-600">{h.remarks || '—'}</td>
                    <td className="py-2 px-4 text-right font-num text-slate-500">
                      {formatTimestampIST(h.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Section E: Shifts */}
      {activeTab === 'shifts' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">E. Operational Shifts</h2>
            <p className="text-xs text-slate-500 mt-0.5">Configure shift schedules used on the Retail MS &amp; HSD entry screen.</p>
          </div>
          <form onSubmit={handleAddShift} className="flex flex-wrap gap-3 items-end">
            <div className="flex-1 min-w-[180px]">
              <label htmlFor="sh-name" className="block text-xs font-medium text-slate-700 mb-1">Shift Name</label>
              <input
                id="sh-name"
                type="text"
                required
                value={shiftName}
                onChange={(e) => setShiftName(e.target.value)}
                placeholder="e.g., Shift 4 (Relief)"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="sh-start" className="block text-xs font-medium text-slate-700 mb-1">Start</label>
              <input
                id="sh-start"
                type="time"
                value={shiftStart}
                onChange={(e) => setShiftStart(e.target.value)}
                className="px-3 py-2 text-xs font-num border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="sh-end" className="block text-xs font-medium text-slate-700 mb-1">End</label>
              <input
                id="sh-end"
                type="time"
                value={shiftEnd}
                onChange={(e) => setShiftEnd(e.target.value)}
                className="px-3 py-2 text-xs font-num border border-slate-300 rounded-md"
              />
            </div>
            <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md">
              Add Shift
            </button>
          </form>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md text-xs">
            {masterData.shifts.map((s) => (
              <div key={s.id} className="p-3.5 flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{s.name}</span> ·{' '}
                  <span className="font-num text-slate-600">
                    {s.startTime} – {s.endTime}
                  </span>{' '}
                  · {s.active ? 'Active' : 'Disabled'}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void runAction(
                      () => saveShift({ ...s, active: !s.active }, userProfile.uid, userProfile.displayName),
                      `Shift ${s.name} ${!s.active ? 'enabled' : 'disabled'}.`
                    )
                  }
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                >
                  {s.active ? 'Disable' : 'Enable'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Section F: Payment Modes */}
      {activeTab === 'paymentModes' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">F. Payment Modes</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Classify each mode as Cash, Digital Collection (with optional bank settlement tracking), or Credit Receivable.
            </p>
          </div>
          <form onSubmit={handleAddPaymentMode} className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <div className="md:col-span-2">
              <label htmlFor="pm-name" className="block text-xs font-medium text-slate-700 mb-1">Mode Name</label>
              <input
                id="pm-name"
                type="text"
                required
                value={pmName}
                onChange={(e) => setPmName(e.target.value)}
                placeholder="e.g., PhonePe QR / Fleet Card"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="pm-cat" className="block text-xs font-medium text-slate-700 mb-1">Classification</label>
              <select
                id="pm-cat"
                value={pmCategory}
                onChange={(e) => setPmCategory(e.target.value as PaymentModeCategory)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              >
                <option value="cash">Cash</option>
                <option value="digital">Digital Collection</option>
                <option value="credit">Credit Receivable</option>
              </select>
            </div>
            <div className="space-y-1 text-xs">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={pmReqRef} onChange={(e) => setPmReqRef(e.target.checked)} />
                Require Ref No.
              </label>
              {pmCategory === 'digital' && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={pmTrackBank} onChange={(e) => setPmTrackBank(e.target.checked)} />
                  Track Bank Settlement
                </label>
              )}
            </div>
            <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md">
              Add Mode
            </button>
          </form>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md text-xs">
            {masterData.paymentModes.map((m) => (
              <div key={m.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{m.name}</span> ·{' '}
                  <span>{m.category.toUpperCase()}</span> ·{' '}
                  <span className="text-slate-500">
                    {m.requiresReference ? 'Ref required' : 'Ref optional'}
                    {m.trackBankSettlement ? ' · Tracks bank settlement' : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void runAction(
                      () => savePaymentMode({ ...m, active: !m.active }, userProfile.uid, userProfile.displayName),
                      `Payment mode ${m.name} ${!m.active ? 'enabled' : 'disabled'}.`
                    )
                  }
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                >
                  {m.active ? 'Disable' : 'Enable'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Section G: Expense Categories */}
      {activeTab === 'expenseCategories' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">G. Expense Categories</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Categories configured here populate the Expenses screen dropdown for staff.
            </p>
          </div>
          <form onSubmit={handleAddCategory} className="flex flex-wrap gap-3 items-end">
            <div className="flex-1 min-w-[180px]">
              <label htmlFor="cat-name" className="block text-xs font-medium text-slate-700 mb-1">Category Name</label>
              <input
                id="cat-name"
                type="text"
                required
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="e.g., Security & Housekeeping"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="cat-desc" className="block text-xs font-medium text-slate-700 mb-1">Purpose / Scope</label>
              <input
                id="cat-desc"
                type="text"
                value={catDesc}
                onChange={(e) => setCatDesc(e.target.value)}
                placeholder="Short description for operators"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md">
              Add Category
            </button>
          </form>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md text-xs">
            {masterData.expenseCategories.map((c) => (
              <div key={c.id} className="p-3.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-900">{c.name}</div>
                  {c.description && <div className="text-slate-500">{c.description}</div>}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void runAction(
                      () => saveExpenseCategory({ ...c, active: !c.active }, userProfile.uid, userProfile.displayName),
                      `Expense category ${c.name} ${!c.active ? 'enabled' : 'disabled'}.`
                    )
                  }
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                >
                  {c.active ? 'Disable' : 'Enable'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Section H: Application Modules */}
      {activeTab === 'modules' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">H. Application Modules</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Independently enable or disable modules without modifying source code. Disabling a module hides it from navigation while preserving all historical Firestore data.
            </p>
          </div>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {MODULE_META.map((item) => {
              const enabled = modules[item.key];
              return (
                <div key={item.key} className="p-4 flex items-center justify-between gap-4">
                  <div className="max-w-2xl">
                    <div className="text-sm font-semibold text-slate-900">{item.label}</div>
                    <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{item.description}</p>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) =>
                        setModules((prev) => ({ ...prev, [item.key]: e.target.checked }))
                      }
                      className="w-4 h-4 accent-slate-900"
                    />
                    <span className="text-xs font-semibold text-slate-700 w-16">
                      {enabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                  </label>
                </div>
              );
            })}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              Save Module Settings
            </button>
          </div>
        </div>
      )}

      {/* Section I: General Settings */}
      {activeTab === 'general' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">I. General Settings</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Regional formatting, currency preferences, and audit report defaults for Indian petrol pump operations.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="gen-curr" className="block text-xs font-medium text-slate-700 mb-1">
                Currency Code
              </label>
              <input
                id="gen-curr"
                type="text"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full px-3 py-2 text-sm font-num border border-slate-300 rounded-md"
              />
              <p className="mt-1 text-xs text-slate-500">Standard Indian Rupee (INR).</p>
            </div>
            <div>
              <label htmlFor="gen-sym" className="block text-xs font-medium text-slate-700 mb-1">
                Currency Symbol
              </label>
              <input
                id="gen-sym"
                type="text"
                value={currencySymbol}
                onChange={(e) => setCurrencySymbol(e.target.value)}
                className="w-full px-3 py-2 text-sm font-num border border-slate-300 rounded-md"
              />
              <p className="mt-1 text-xs text-slate-500">Displayed on all financial KPIs and PDFs.</p>
            </div>
            <div>
              <label htmlFor="gen-date" className="block text-xs font-medium text-slate-700 mb-1">
                Date Display Format
              </label>
              <select
                id="gen-date"
                value={dateFormat}
                onChange={(e) => setDateFormat(e.target.value)}
                className="w-full px-3 py-2 text-sm font-num border border-slate-300 rounded-md"
              >
                <option value="DD-MM-YYYY">DD-MM-YYYY</option>
              </select>
              <p className="mt-1 text-xs text-slate-500">Standard Indian business &amp; audit date format.</p>
            </div>
            <div className="md:col-span-3">
              <label htmlFor="gen-footer" className="block text-xs font-medium text-slate-700 mb-1">
                Report Footer Disclaimer
              </label>
              <input
                id="gen-footer"
                type="text"
                value={reportFooterNote}
                onChange={(e) => setReportFooterNote(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
              <p className="mt-1 text-xs text-slate-500">Printed at the bottom of exported Excel, PDF, and printed audit statements.</p>
            </div>
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-200 text-xs">
            <label className="flex items-start gap-2.5">
              <input
                type="checkbox"
                checked={allowOperatorEditDrafts}
                onChange={(e) => setAllowOperatorEditDrafts(e.target.checked)}
                className="mt-0.5 accent-slate-900"
              />
              <span>
                <strong className="text-slate-900">Allow Operators to Edit Saved Drafts</strong> — Operators can refine Draft shifts prior to submission; submitted shifts remain locked.
              </span>
            </label>
            <label className="flex items-start gap-2.5">
              <input
                type="checkbox"
                checked={requireClosingRemarks}
                onChange={(e) => setRequireClosingRemarks(e.target.checked)}
                className="mt-0.5 accent-slate-900"
              />
              <span>
                <strong className="text-slate-900">Encourage Closing Remarks on Daily Reconciliation</strong> — Prompts staff to document cash variances at day close.
              </span>
            </label>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              Save General Settings
            </button>
          </div>
        </div>
      )}

      {/* Staff Roles & Audit Trail */}
      {activeTab === 'access' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
              <Shield className="w-4 h-4 text-slate-700" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold text-slate-900">
                Registered Staff &amp; Role Access Control ({users.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-200 text-xs">
              {users.map((u) => (
                <div key={u.uid} className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-slate-900">{u.displayName}</div>
                    <div className="text-slate-500">{u.email}</div>
                  </div>
                  <div className="flex items-center gap-3">
                    <select
                      aria-label={`Role for ${u.email}`}
                      value={u.role}
                      disabled={saving || u.uid === userProfile.uid}
                      onChange={(e) => {
                        const newRole = e.target.value as UserRole;
                        void runAction(async () => {
                          await updateUserRoleAndStatus(
                            u,
                            { role: newRole, active: u.active, displayName: u.displayName },
                            userProfile.uid,
                            userProfile.displayName
                          );
                          setUsers(await fetchStationUsers(stationId));
                        }, `Updated role for ${u.email} to ${newRole}.`);
                      }}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
                    >
                      <option value="operator">Operator</option>
                      <option value="super_admin">Super Admin</option>
                    </select>
                    <button
                      type="button"
                      disabled={saving || u.uid === userProfile.uid}
                      onClick={() =>
                        void runAction(async () => {
                          await updateUserRoleAndStatus(
                            u,
                            { role: u.role, active: !u.active, displayName: u.displayName },
                            userProfile.uid,
                            userProfile.displayName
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
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="font-display text-sm font-bold text-slate-900">
                Recent Audit Logs ({auditLogs.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-3">Actor</th>
                    <th className="py-2.5 px-3">Action</th>
                    <th className="py-2.5 px-4">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {auditLogs.slice(0, 50).map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 px-4 font-num whitespace-nowrap text-slate-500">
                        {formatTimestampIST(log.createdAt)}
                      </td>
                      <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                        {log.actorName}
                      </td>
                      <td className="py-2 px-3 font-num text-slate-600 whitespace-nowrap">
                        {log.action}
                      </td>
                      <td className="py-2 px-4 text-slate-700">{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
