import React, { useMemo, useState } from 'react';
import {
  Banknote,
  BarChart3,
  BookOpen,
  CheckCircle2,
  CreditCard,
  Landmark,
  PieChart as PieChartIcon,
  Smartphone,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
  Edit2,
  Lock,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import { CHART_PALETTE, ChartCard, ColorfulStatCard, ScreenHeroBanner } from '../components/ScreenVisuals';
import { parseFriendlyError } from '../firebase';
import { hasPermission } from '../utils/calculations';
import {
  deleteCollectionEntry,
  reverseCollectionEntry,
  postCreditLedgerEntry,
  reverseCreditLedgerEntry,
  saveCollectionEntry,
  saveCreditCustomer,
} from '../services/firestoreService';
import type {
  CollectionEntry,
  CreditLedgerEntry,
  MasterDataBundle,
  RetailNozzleReading,
  SettlementStatus,
  UserProfile,
  UserRole,
} from '../types/models';
import {
  aggregateCollections,
  aggregateRetailReadings,
  calculateCustomerBalancesFromLedger,
  normalizeUtr,
} from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR } from '../utils/formatting';

interface CollectionsScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  collections: CollectionEntry[];
  readings: RetailNozzleReading[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
}

export const CollectionsScreen: React.FC<CollectionsScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  collections,
  readings,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('collections');
  const canSettle = hasPermission(effectiveRole, 'approve.settlement');
  const canReverse = hasPermission(effectiveRole, 'reversal.payment');

  const [colSearch, setColSearch] = useState('');
  const [colModeFilter, setColModeFilter] = useState<string>('all');
  const [colStatusFilter, setColStatusFilter] = useState<string>('all');

  const activeModes = useMemo(
    () => masterData.paymentModes.filter((m) => m.active),
    [masterData.paymentModes]
  );
  const activeStaff = useMemo(
    () => masterData.staff.filter((s) => s.isActive),
    [masterData.staff]
  );

  const dayEntries = useMemo(
    () => collections.filter((c) => c.businessDate === businessDate),
    [collections, businessDate]
  );

  const dayRetail = useMemo(
    () => aggregateRetailReadings(readings.filter((r) => r.businessDate === businessDate)),
    [readings, businessDate]
  );

  const summary = useMemo(() => aggregateCollections(dayEntries), [dayEntries]);

  const [editingEntry, setEditingEntry] = useState<CollectionEntry | null>(null);
  const [paymentModeId, setPaymentModeId] = useState<string>(activeModes[0]?.id || '');
  const [amount, setAmount] = useState<string>('');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [settlementStatus, setSettlementStatus] = useState<SettlementStatus>('na');
  const [bankSettlementRef, setBankSettlementRef] = useState<string>('');
  const [staffId, setStaffId] = useState<string>(activeStaff[0]?.staffId || '');
  const [remarks, setRemarks] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CollectionEntry | null>(null);
  const [settleTarget, setSettleTarget] = useState<CollectionEntry | null>(null);
  const [settleUtr, setSettleUtr] = useState('');
  const [reverseTarget, setReverseTarget] = useState<CollectionEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const selectedMode = useMemo(
    () =>
      activeModes.find((m) => m.id === paymentModeId) ??
      masterData.paymentModes.find((m) => m.id === paymentModeId) ??
      activeModes[0],
    [activeModes, masterData.paymentModes, paymentModeId]
  );

  const resetForm = () => {
    setEditingEntry(null);
    const first = activeModes[0];
    setPaymentModeId(first?.id || '');
    setAmount('');
    setReferenceNumber('');
    setSettlementStatus(first?.trackBankSettlement ? 'pending' : 'na');
    setBankSettlementRef('');
    setRemarks('');
  };

  const handleModeChange = (newId: string) => {
    setPaymentModeId(newId);
    const m = activeModes.find((mode) => mode.id === newId);
    if (m?.trackBankSettlement) {
      setSettlementStatus('pending');
    } else {
      setSettlementStatus('na');
      setBankSettlementRef('');
    }
  };

  const startEdit = (entry: CollectionEntry) => {
    setEditingEntry(entry);
    setPaymentModeId(entry.paymentModeId);
    setAmount(String(entry.amount));
    setReferenceNumber(entry.referenceNumber || '');
    setSettlementStatus(entry.settlementStatus);
    setBankSettlementRef(entry.bankSettlementRef || '');
    setStaffId(entry.staffId || '');
    setRemarks(entry.remarks || '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMode) {
      notify('error', 'Configure payment modes in Admin / Super Admin first.');
      return;
    }

    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      notify('error', 'Enter a valid collection amount greater than 0.');
      return;
    }

    if (selectedMode.requiresReference && !referenceNumber.trim()) {
      notify('error', `Reference / transaction / slip number is required for ${selectedMode.name}.`);
      return;
    }

    const staffRec = activeStaff.find((s) => s.staffId === staffId);
    setSaving(true);
    try {
      await saveCollectionEntry({
        existing: editingEntry,
        stationId,
        businessDate,
        paymentMode: selectedMode,
        amount: numAmt,
        referenceNumber,
        // Digital receipts always begin as PENDING on creation (never auto-settled on entry)
        settlementStatus: selectedMode.trackBankSettlement
          ? editingEntry
            ? settlementStatus
            : 'pending'
          : 'na',
        bankSettlementRef: selectedMode.trackBankSettlement ? bankSettlementRef : '',
        remarks,
        staffId: staffRec?.staffId,
        recordedByName: staffRec?.staffName || userProfile.displayName,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify(
        'success',
        editingEntry
          ? 'Collection entry updated in Firestore.'
          : `${selectedMode.name} entry of ${formatINR(numAmt)} recorded${selectedMode.trackBankSettlement ? ' as PENDING bank settlement' : ''}.`
      );
      resetForm();
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmSettlement = async () => {
    if (!settleTarget) return;
    const norm = normalizeUtr(settleUtr);
    if (!norm) {
      notify('error', 'Enter a valid Bank UTR / Settlement reference.');
      return;
    }
    const mode =
      masterData.paymentModes.find((m) => m.id === settleTarget.paymentModeId) ??
      activeModes[0];
    if (!mode) return;

    setSaving(true);
    try {
      await saveCollectionEntry({
        existing: settleTarget,
        stationId,
        businessDate: settleTarget.businessDate,
        paymentMode: mode,
        amount: settleTarget.amount,
        referenceNumber: settleTarget.referenceNumber || '',
        settlementStatus: 'settled',
        bankSettlementRef: norm,
        remarks: settleTarget.remarks || '',
        reason: `Bank UTR settlement sign-off (${norm})`,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify('success', `Payment settled with UTR ${norm} and locked.`);
      setSettleTarget(null);
      setSettleUtr('');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmReversal = async () => {
    if (!reverseTarget) return;
    setSaving(true);
    try {
      await reverseCollectionEntry({
        entry: reverseTarget,
        reason: reverseReason,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify('warning', `Payment reversed via an independent reversal record. Original payment preserved for audit.`);
      setReverseTarget(null);
      setReverseReason('');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await deleteCollectionEntry(deleteTarget, userProfile.uid, userProfile.displayName, effectiveRole);
      if (editingEntry?.id === deleteTarget.id) resetForm();
      await onDataChanged();
      notify('success', 'Unsettled collection entry removed.');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
      setDeleteTarget(null);
    }
  };

  const paymentMixData = useMemo(
    () =>
      [
        { name: 'Cash Drawer', value: Math.max(0, summary.cashTotal) },
        { name: 'UPI / Paytm', value: Math.max(0, summary.paytmUpiTotal) },
        { name: 'Card / POS', value: Math.max(0, summary.cardTotal) },
        { name: 'Credit Sales', value: Math.max(0, summary.creditReceivablesTotal) },
      ].filter((d) => d.value > 0),
    [summary]
  );

  const settlementBarData = useMemo(
    () => [
      { stage: 'Settled', amount: Math.max(0, summary.settledBankTotal), fill: '#10b981' },
      { stage: 'Submitted', amount: Math.max(0, summary.submittedBankSettlementTotal), fill: '#0284c7' },
      { stage: 'Pending', amount: Math.max(0, summary.pendingBankSettlementTotal), fill: '#f59e0b' },
    ],
    [summary]
  );

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Collections Hero Banner */}
      <ScreenHeroBanner
        title={`Daily Collections & UTR Bank Settlement — ${formatDateDDMMYYYY(businessDate)}`}
        icon={Wallet}
        tone="emerald"
        image="audit"
        imageAlt="Financial analytics and payment settlement workspace"
        subtitle={`Total Recorded: ${formatINR(summary.overallRecordedTotal)} · Retail Fuel Sales: ${formatINR(dayRetail.totalAmount)} · Digital Settled: ${formatINR(summary.settledBankTotal)}`}
      />

      {/* Separated Payment Custody KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        <ColorfulStatCard
          label="Cash Drawer Inflow"
          value={formatINR(summary.cashTotal)}
          subtext="Physical cash only"
          icon={Banknote}
          tone="teal"
        />
        <ColorfulStatCard
          label="UPI / Paytm Digital"
          value={formatINR(summary.paytmUpiTotal)}
          subtext="Separate from Card & Cash"
          icon={Smartphone}
          tone="sky"
        />
        <ColorfulStatCard
          label="Card / POS Terminals"
          value={formatINR(summary.cardTotal)}
          subtext="Never merged with Cash"
          icon={CreditCard}
          tone="indigo"
        />
        <ColorfulStatCard
          label="Credit Sales (Receivables)"
          value={formatINR(summary.creditReceivablesTotal)}
          subtext="Receivable only — not cash"
          icon={BookOpen}
          tone="amber"
        />
        <div className="bg-slate-900 dark:bg-slate-800 text-white border border-slate-800 dark:border-slate-700 rounded-xl p-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-300">Digital Bank Settlement</div>
            <div className="mt-1.5 font-num text-xl font-bold text-emerald-300">
              {formatINR(summary.settledBankTotal)}
            </div>
            <div className="mt-1 text-[11px] text-amber-300 font-num">
              Pending: {formatINR(summary.pendingBankSettlementTotal + summary.submittedBankSettlementTotal)} · Fuel: {formatINR(dayRetail.totalAmount)}
            </div>
          </div>
          <span className="w-9 h-9 rounded-lg bg-emerald-500/20 text-emerald-300 inline-flex items-center justify-center shrink-0" aria-hidden="true">
            <Landmark className="w-4 h-4" />
          </span>
        </div>
      </div>

      {/* Collections Visual Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Collection Mix by Payment Channel"
          subtitle="Cash vs UPI vs Card POS vs Credit sales split for this business date"
          icon={PieChartIcon}
          tone="emerald"
          heightClass="h-52"
          empty={paymentMixData.length === 0}
          emptyMessage="Record a collection entry below to visualize payment channel distribution."
        >
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={paymentMixData}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={44}
                outerRadius={74}
                paddingAngle={2}
              >
                {paymentMixData.map((entry, idx) => (
                  <Cell key={entry.name} fill={CHART_PALETTE[idx % CHART_PALETTE.length]} />
                ))}
              </Pie>
              <Tooltip
                formatter={(val) => formatINR(Number(val ?? 0))}
                contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
              />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Digital Bank Settlement Pipeline"
          subtitle="Track UTR-settled funds versus submitted and pending digital receipts"
          icon={BarChart3}
          tone="sky"
          heightClass="h-52"
          empty={settlementBarData.every((d) => d.amount <= 0)}
          emptyMessage="Digital UPI and Card collections appear here once logged for the day."
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={settlementBarData} margin={{ top: 8, right: 16, left: 6, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
              <XAxis dataKey="stage" tick={{ fontSize: 12, fill: '#64748b' }} />
              <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `₹${Math.round(Number(v) / 1000)}k`} />
              <Tooltip
                formatter={(val) => [formatINR(Number(val ?? 0)), 'Amount']}
                contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
              />
              <Bar dataKey="amount" radius={[6, 6, 0, 0]} maxBarSize={56}>
                {settlementBarData.map((entry) => (
                  <Cell key={entry.stage} fill={entry.fill} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      {/* Entry Form + Register */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              {editingEntry ? 'Edit Unsettled Collection' : `Record Collection — ${formatDateDDMMYYYY(businessDate)}`}
            </h2>
            {editingEntry && (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
              >
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            )}
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label htmlFor="col-mode" className="block text-xs font-medium text-slate-700 mb-1">
                Payment Mode
              </label>
              <select
                id="col-mode"
                value={selectedMode?.id || ''}
                onChange={(e) => handleModeChange(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              >
                {activeModes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.category === 'credit' ? 'Credit Receivable' : m.category === 'cash' ? 'Cash' : 'Digital'})
                  </option>
                ))}
              </select>
            </div>

            {activeStaff.length > 0 && (
              <div>
                <label htmlFor="col-staff" className="block text-xs font-medium text-slate-700 mb-1">
                  Collected By (Staff)
                </label>
                <select
                  id="col-staff"
                  value={staffId}
                  onChange={(e) => setStaffId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {activeStaff.map((s) => (
                    <option key={s.staffId} value={s.staffId}>
                      {s.staffName} ({s.staffCode})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="col-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Amount (₹) *
              </label>
              <input
                id="col-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label htmlFor="col-ref" className="block text-xs font-medium text-slate-700 mb-1">
                Receipt / Batch / Slip Ref {selectedMode?.requiresReference ? '*' : '(Optional)'}
              </label>
              <input
                id="col-ref"
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder={
                  selectedMode?.category === 'credit'
                    ? 'Customer name / indent slip no.'
                    : 'Paytm batch / POS terminal / UPI ref'
                }
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              />
            </div>

            {selectedMode?.trackBankSettlement && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-600">
                <strong className="text-slate-900">Lifecycle: PENDING → SUBMITTED → SETTLED</strong>
                <p className="mt-1">
                  New digital collections always start as <strong>PENDING</strong>. Authorized Supervisor/Owner sign-off with a unique normalized UTR is required to settle.
                </p>
              </div>
            )}

            <div>
              <label htmlFor="col-remarks" className="block text-xs font-medium text-slate-700 mb-1">
                Remarks (Optional)
              </label>
              <input
                id="col-remarks"
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Shift or party details"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-60"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              {saving ? 'Saving...' : editingEntry ? 'Update Entry' : 'Save Collection Entry'}
            </button>
          </form>
        </div>

        {/* Right Side: Register */}
        {(() => {
          const colQ = colSearch.trim().toLowerCase();
          const filteredDayEntries = dayEntries.filter((e) => {
            if (colModeFilter !== 'all' && e.paymentModeName !== colModeFilter) return false;
            const effectiveStatus =
              e.status === 'reversed' || e.settlementStatus === 'reversed'
                ? 'reversed'
                : e.modeCategory === 'digital'
                  ? e.settlementStatus
                  : e.modeCategory;
            if (colStatusFilter !== 'all' && effectiveStatus !== colStatusFilter) return false;
            if (!colQ) return true;
            return (
              (e.paymentModeName || '').toLowerCase().includes(colQ) ||
              (e.referenceNumber || '').toLowerCase().includes(colQ) ||
              (e.bankSettlementRef || '').toLowerCase().includes(colQ) ||
              (e.normalizedUtr || '').toLowerCase().includes(colQ) ||
              (e.reversalReason || '').toLowerCase().includes(colQ)
            );
          });
          const modeOptions = Array.from(new Set(dayEntries.map((e) => e.paymentModeName))).sort();
          return (
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Collection &amp; UTR Settlement Register ({filteredDayEntries.length} / {dayEntries.length})
                  </h3>
                  <span className="font-num text-xs font-semibold text-slate-700">
                    Net Active: {formatINR(summary.overallRecordedTotal)}
                  </span>
                </div>
                {dayEntries.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={colSearch}
                      onChange={(e) => setColSearch(e.target.value)}
                      placeholder="Filter ref, UTR, mode, notes..."
                      className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-48"
                    />
                    <select
                      value={colModeFilter}
                      onChange={(e) => setColModeFilter(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Modes</option>
                      {modeOptions.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                    <select
                      value={colStatusFilter}
                      onChange={(e) => setColStatusFilter(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Statuses</option>
                      <option value="cash">Cash Received</option>
                      <option value="pending">Digital Pending</option>
                      <option value="settled">Digital Settled</option>
                      <option value="credit">Credit Receivable</option>
                      <option value="reversed">Reversed</option>
                    </select>
                    {(colSearch || colModeFilter !== 'all' || colStatusFilter !== 'all') && (
                      <button
                        type="button"
                        onClick={() => {
                          setColSearch('');
                          setColModeFilter('all');
                          setColStatusFilter('all');
                        }}
                        className="px-2 py-1 text-xs text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}
              </div>

              {dayEntries.length === 0 ? (
                <div className="p-8 text-sm text-slate-500 text-center">
                  No collections recorded for {formatDateDDMMYYYY(businessDate)}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <th className="py-2.5 px-4">Mode &amp; Status</th>
                        <th className="py-2.5 px-3">Ref / UTR</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                        <th className="py-2.5 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-xs">
                      {filteredDayEntries.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-6 text-center text-slate-500">
                            No collections match the current filter.
                          </td>
                        </tr>
                      ) : (
                        filteredDayEntries.map((entry) => {
                    const isReversed = entry.status === 'reversed' || entry.settlementStatus === 'reversed';
                    const isSettled = entry.settlementStatus === 'settled';
                    const isLocked = isSettled || isReversed || entry.status === 'locked' || entry.locked;
                    return (
                      <tr key={entry.id} className={isReversed ? 'opacity-60 bg-red-50/30' : 'hover:bg-slate-50/70'}>
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                            {isLocked && <Lock className="w-3 h-3 text-emerald-700" />}
                            {entry.paymentModeName}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {isReversed
                              ? 'REVERSED (Audit Preserved)'
                              : entry.modeCategory === 'digital'
                              ? entry.settlementStatus.toUpperCase()
                              : entry.modeCategory === 'credit'
                              ? 'CREDIT RECEIVABLE'
                              : 'CASH RECEIVED'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div>{entry.referenceNumber || '—'}</div>
                          {entry.bankSettlementRef && (
                            <div className="text-emerald-700 font-num font-medium">UTR: {entry.bankSettlementRef}</div>
                          )}
                          {entry.reversalReason && (
                            <div className="text-red-700">Reversal: {entry.reversalReason}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-num font-semibold text-slate-900 whitespace-nowrap">
                          {formatINR(entry.amount)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {entry.modeCategory === 'digital' &&
                              !isSettled &&
                              !isReversed &&
                              canSettle && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSettleTarget(entry);
                                    setSettleUtr(entry.bankSettlementRef || '');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800"
                                >
                                  <CheckCircle2 className="w-3 h-3" /> Settle UTR
                                </button>
                              )}
                            {!isLocked && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => startEdit(entry)}
                                  aria-label={`Edit ${entry.paymentModeName}`}
                                  className="p-1 text-slate-500 hover:text-slate-900"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(entry)}
                                  aria-label={`Delete ${entry.paymentModeName}`}
                                  className="p-1 text-slate-500 hover:text-red-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                            {!isReversed && canReverse && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseTarget(entry);
                                  setReverseReason('');
                                }}
                                title="Create independent reversal record (never deletes original payment)"
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-700 bg-red-50 border border-red-200 rounded hover:bg-red-100"
                              >
                                <RotateCcw className="w-3 h-3" /> Reverse
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* UTR Settlement Modal */}
      {settleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Settle Digital Payment with UTR</h3>
            <p className="text-xs text-slate-600">
              Settling <strong>{settleTarget.paymentModeName}</strong> of{' '}
              <strong className="font-num">{formatINR(settleTarget.amount)}</strong> for{' '}
              <strong className="font-num">{formatDateDDMMYYYY(settleTarget.businessDate)}</strong>. UTR is normalized and checked atomically to prevent duplicate settlements.
            </p>
            <input
              type="text"
              value={settleUtr}
              onChange={(e) => setSettleUtr(e.target.value)}
              placeholder="Enter Bank UTR / Settlement Reference *"
              className="w-full px-3 py-2 text-sm font-num border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSettleTarget(null)}
                disabled={saving}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || !settleUtr.trim()}
                onClick={() => void handleConfirmSettlement()}
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50"
              >
                {saving ? 'Settling...' : 'Confirm Settlement'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Reversal Modal */}
      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Reverse Payment Record</h3>
            <p className="text-xs text-slate-600">
              Original payment ({formatINR(reverseTarget.amount)}) is never deleted. An independent reversal record and audit entry will be created.
            </p>
            <textarea
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Mandatory reason for reversal (min 5 characters)..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                disabled={saving}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || reverseReason.trim().length < 5}
                onClick={() => void handleConfirmReversal()}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 rounded-md hover:bg-red-700 disabled:opacity-50"
              >
                {saving ? 'Reversing...' : 'Record Reversal'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Unsettled Collection Entry?"
        description={
          deleteTarget
            ? `Remove unsettled ${deleteTarget.paymentModeName} entry of ${formatINR(deleteTarget.amount)}? Settled entries cannot be deleted.`
            : ''
        }
        confirmLabel="Delete Entry"
        variant="danger"
        busy={saving}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
};


// ===========================================================================
// Credit Ledger Screen
// ===========================================================================
interface CreditLedgerScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  creditLedger: CreditLedgerEntry[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
}

export const CreditLedgerScreen: React.FC<CreditLedgerScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  creditLedger,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('creditLedger');
  const canReverse = hasPermission(effectiveRole, 'reversal.credit');
  const canAuthorizeOverCollection = hasPermission(effectiveRole, 'adjustment.financial');

  const [custSearch, setCustSearch] = useState('');
  const [custBalFilter, setCustBalFilter] = useState<'all' | 'due' | 'settled'>('all');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<string>('all');

  // Customer balances derived strictly from immutable ledger entries (Section 8.2)
  const customerBalances = useMemo(
    () => calculateCustomerBalancesFromLedger(masterData.creditCustomers, creditLedger, businessDate),
    [masterData.creditCustomers, creditLedger, businessDate]
  );

  const dayEntries = useMemo(
    () => creditLedger.filter((e) => e.businessDate === businessDate),
    [creditLedger, businessDate]
  );

  const dayKpis = useMemo(() => {
    let sales = 0;
    let collections = 0;
    for (const e of dayEntries) {
      if (e.status === 'reversed') continue;
      if (e.entryType === 'credit_sale') sales += e.amount;
      if (e.entryType === 'credit_collection') collections += e.amount;
    }
    const totalOutstanding = customerBalances.reduce((acc, c) => acc + c.outstandingBalance, 0);
    return { sales, collections, totalOutstanding };
  }, [dayEntries, customerBalances]);

  // New Customer Form
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custVehicles, setCustVehicles] = useState('');

  // Ledger Entry Form
  const [selectedCustomerId, setSelectedCustomerId] = useState(
    masterData.creditCustomers[0]?.customerId || ''
  );
  const [entryType, setEntryType] = useState<'credit_sale' | 'credit_collection'>('credit_sale');
  const [receiptRef, setReceiptRef] = useState('');
  const [utrNumber, setUtrNumber] = useState('');
  const [settlementDate, setSettlementDate] = useState(businessDate);
  const [amount, setAmount] = useState('');
  const [remarks, setRemarks] = useState('');
  const [allowOverCollection, setAllowOverCollection] = useState(false);

  const [reverseTarget, setReverseTarget] = useState<CreditLedgerEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [saving, setSaving] = useState(false);

  const handleAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const id = await saveCreditCustomer({
        existingCustomers: masterData.creditCustomers,
        stationId,
        displayName: custName,
        phone: custPhone,
        vehicleNumbers: custVehicles,
        isActive: true,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setSelectedCustomerId(id);
      setCustName('');
      setCustPhone('');
      setCustVehicles('');
      notify('success', `Customer "${custName}" added with normalized identity.`);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handlePostEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const customer =
      masterData.creditCustomers.find((c) => c.customerId === selectedCustomerId) ??
      masterData.creditCustomers[0];
    if (!customer) {
      notify('error', 'Add a credit customer first.');
      return;
    }
    setSaving(true);
    try {
      await postCreditLedgerEntry({
        stationId,
        customer,
        businessDate,
        settlementDate: entryType === 'credit_collection' ? settlementDate : businessDate,
        entryType,
        receiptReference: receiptRef,
        utrNumber,
        amount: Number(amount),
        remarks,
        allowOverCollection: canAuthorizeOverCollection && allowOverCollection,
        existingEntries: creditLedger,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setReceiptRef('');
      setUtrNumber('');
      setAmount('');
      setRemarks('');
      setAllowOverCollection(false);
      notify('success', `${entryType === 'credit_sale' ? 'Credit sale' : 'Credit collection'} posted to immutable ledger.`);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmReverse = async () => {
    if (!reverseTarget) return;
    setSaving(true);
    try {
      await reverseCreditLedgerEntry({
        original: reverseTarget,
        reason: reverseReason,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setReverseTarget(null);
      setReverseReason('');
      notify('warning', 'Credit ledger entry reversed via independent reversal record.');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const topCreditChartData = useMemo(
    () =>
      [...customerBalances]
        .filter((c) => c.outstandingBalance > 0.01)
        .sort((a, b) => b.outstandingBalance - a.outstandingBalance)
        .slice(0, 8)
        .map((c) => ({
          name: c.displayName.length > 16 ? `${c.displayName.slice(0, 16)}…` : c.displayName,
          fullName: c.displayName,
          balance: c.outstandingBalance,
        })),
    [customerBalances]
  );

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Credit Ledger Hero Banner */}
      <ScreenHeroBanner
        title={`Customer Credit Ledger & Settlements — ${formatDateDDMMYYYY(businessDate)}`}
        icon={BookOpen}
        tone="violet"
        image="audit"
        imageAlt="Credit ledger and customer receivables desk"
        subtitle={`${customerBalances.length} registered fleet/credit customer(s) · Immutable running balances with UTR settlement tracking`}
      />

      {/* Business-Date KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <ColorfulStatCard
          label={`Credit Sales on ${formatDateDDMMYYYY(businessDate)}`}
          value={formatINR(dayKpis.sales)}
          subtext="New credit fuel invoices today"
          icon={TrendingUp}
          tone="amber"
        />
        <ColorfulStatCard
          label={`Credit Collections on ${formatDateDDMMYYYY(businessDate)}`}
          value={formatINR(dayKpis.collections)}
          subtext="Party repayments settled today"
          icon={CheckCircle2}
          tone="emerald"
        />
        <div className="bg-slate-900 dark:bg-slate-800 text-white border border-slate-800 dark:border-slate-700 rounded-xl p-4 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-slate-300">Total Outstanding (As of {formatDateDDMMYYYY(businessDate)})</div>
            <div className="mt-1.5 font-num text-xl font-bold text-white">{formatINR(dayKpis.totalOutstanding)}</div>
            <div className="mt-1 text-[11px] text-violet-300">Derived strictly from immutable ledger</div>
          </div>
          <span className="w-9 h-9 rounded-lg bg-violet-500/20 text-violet-300 inline-flex items-center justify-center shrink-0" aria-hidden="true">
            <Users className="w-4 h-4" />
          </span>
        </div>
      </div>

      {/* Top Outstanding Customer Balances Chart */}
      <ChartCard
        title="Top Outstanding Customer Balances (INR)"
        subtitle="Largest active receivable balances across registered credit accounts"
        icon={BarChart3}
        tone="violet"
        heightClass="h-52"
        empty={topCreditChartData.length === 0}
        emptyMessage="No customer accounts carry an outstanding balance as of this date."
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={topCreditChartData} margin={{ top: 8, right: 16, left: 6, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `₹${Math.round(Number(v) / 1000)}k`} />
            <Tooltip
              labelFormatter={(_, payload) => payload?.[0]?.payload?.fullName || ''}
              formatter={(val) => [formatINR(Number(val ?? 0)), 'Outstanding Balance']}
              contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
            />
            <Bar dataKey="balance" fill="#8b5cf6" radius={[6, 6, 0, 0]} maxBarSize={48} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Add Customer + Post Ledger Entry */}
        <div className="lg:col-span-5 space-y-5">
          <form onSubmit={handleAddCustomer} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-slate-700" />
              <h2 className="font-display text-sm font-semibold text-slate-900">Register Normalized Credit Customer</h2>
            </div>
            <p className="text-slate-500">
              Casing and whitespace are normalized (e.g., &ldquo;Balu &amp; co&rdquo; and &ldquo;Balu &amp; Co&rdquo; resolve to one customer identity).
            </p>
            <input
              type="text"
              required
              value={custName}
              onChange={(e) => setCustName(e.target.value)}
              placeholder="Customer / Fleet Display Name *"
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={custPhone}
                onChange={(e) => setCustPhone(e.target.value)}
                placeholder="Phone (Optional)"
                className="px-3 py-2 border border-slate-300 rounded-md"
              />
              <input
                type="text"
                value={custVehicles}
                onChange={(e) => setCustVehicles(e.target.value)}
                placeholder="Vehicle Nos."
                className="px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full px-3 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              Add Credit Customer
            </button>
          </form>

          <form onSubmit={handlePostEntry} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-slate-700" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Post Credit Entry — {formatDateDDMMYYYY(businessDate)}
              </h2>
            </div>
            <select
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            >
              {masterData.creditCustomers.map((c) => (
                <option key={c.customerId} value={c.customerId}>
                  {c.displayName} ({c.customerId})
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={entryType}
                onChange={(e) => setEntryType(e.target.value as 'credit_sale' | 'credit_collection')}
                className="px-3 py-2 border border-slate-300 rounded-md"
              >
                <option value="credit_sale">Credit Sale (Debit +)</option>
                <option value="credit_collection">Credit Collection (Credit −)</option>
              </select>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="Amount (₹) *"
                className="px-3 py-2 border border-slate-300 rounded-md font-num"
              />
            </div>
            <input
              type="text"
              required
              value={receiptRef}
              onChange={(e) => setReceiptRef(e.target.value)}
              placeholder="Unique Receipt / Indent Slip Reference *"
              className="w-full px-3 py-2 border border-slate-300 rounded-md font-num"
            />
            {entryType === 'credit_collection' && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={utrNumber}
                  onChange={(e) => setUtrNumber(e.target.value)}
                  placeholder="UTR / Cheque Ref (Optional)"
                  className="px-3 py-2 border border-slate-300 rounded-md font-num"
                />
                <input
                  type="date"
                  value={settlementDate}
                  onChange={(e) => setSettlementDate(e.target.value)}
                  title="Settlement Date (tracked separately from Business Date)"
                  className="px-3 py-2 border border-slate-300 rounded-md font-num"
                />
              </div>
            )}
            {entryType === 'credit_collection' && canAuthorizeOverCollection && (
              <label className="flex items-center gap-2 text-amber-800">
                <input
                  type="checkbox"
                  checked={allowOverCollection}
                  onChange={(e) => setAllowOverCollection(e.target.checked)}
                />
                Authorize advance / over-collection above current balance
              </label>
            )}
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Remarks / Vehicle number"
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
            <button
              type="submit"
              disabled={saving || masterData.creditCustomers.length === 0}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              Post Immutable Ledger Entry
            </button>
          </form>
        </div>

        {/* Right: Customer Balances + Ledger Entries */}
        {(() => {
          const cq = custSearch.trim().toLowerCase();
          const filteredCustomers = customerBalances.filter((c) => {
            if (custBalFilter === 'due' && c.outstandingBalance <= 0.005) return false;
            if (custBalFilter === 'settled' && c.outstandingBalance > 0.005) return false;
            if (!cq) return true;
            return (
              c.displayName.toLowerCase().includes(cq) ||
              c.customerId.toLowerCase().includes(cq)
            );
          });

          const lq = ledgerSearch.trim().toLowerCase();
          const filteredLedger = creditLedger.filter((e) => {
            if (ledgerTypeFilter !== 'all' && e.entryType !== ledgerTypeFilter) return false;
            if (!lq) return true;
            return (
              (e.customerName || '').toLowerCase().includes(lq) ||
              (e.receiptReference || '').toLowerCase().includes(lq) ||
              (e.normalizedUtr || '').toLowerCase().includes(lq) ||
              (e.businessDate || '').toLowerCase().includes(lq)
            );
          });

          return (
            <div className="lg:col-span-7 space-y-5">
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Customer Balances Derived From Ledger ({filteredCustomers.length} / {customerBalances.length})
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={custSearch}
                      onChange={(e) => setCustSearch(e.target.value)}
                      placeholder="Filter customer name..."
                      className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-44"
                    />
                    <select
                      value={custBalFilter}
                      onChange={(e) => setCustBalFilter(e.target.value as 'all' | 'due' | 'settled')}
                      className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Balances</option>
                      <option value="due">Outstanding &gt; ₹0</option>
                      <option value="settled">Settled (₹0)</option>
                    </select>
                  </div>
                </div>
                <div className="overflow-x-auto max-h-72 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200">
                      <tr className="text-slate-600 font-semibold">
                        <th className="py-2.5 px-4">Customer</th>
                        <th className="py-2.5 px-3 text-right">Credit Sales</th>
                        <th className="py-2.5 px-3 text-right">Collections</th>
                        <th className="py-2.5 px-4 text-right">Outstanding</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredCustomers.map((c) => (
                        <tr key={c.customerId} className="hover:bg-slate-50/70">
                          <td className="py-2 px-4">
                            <div className="font-semibold text-slate-900">{c.displayName}</div>
                            <div className="text-[11px] text-slate-500 font-num">{c.customerId}</div>
                          </td>
                          <td className="py-2 px-3 text-right font-num">{formatINR(c.totalCreditSales)}</td>
                          <td className="py-2 px-3 text-right font-num text-emerald-700">{formatINR(c.totalCreditCollections)}</td>
                          <td className="py-2 px-4 text-right font-num font-bold text-slate-900">{formatINR(c.outstandingBalance)}</td>
                        </tr>
                      ))}
                      {filteredCustomers.length === 0 && (
                        <tr>
                          <td colSpan={4} className="py-6 text-center text-slate-500">
                            {customerBalances.length === 0
                              ? 'No credit customers registered yet.'
                              : 'No customers match the current filter.'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Immutable Credit Ledger Register ({filteredLedger.length} / {creditLedger.length})
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={ledgerSearch}
                      onChange={(e) => setLedgerSearch(e.target.value)}
                      placeholder="Filter customer, ref, UTR..."
                      className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-44"
                    />
                    <select
                      value={ledgerTypeFilter}
                      onChange={(e) => setLedgerTypeFilter(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Entry Types</option>
                      <option value="credit_sale">Credit Sale</option>
                      <option value="credit_collection">Credit Collection</option>
                      <option value="reversal">Reversal</option>
                      <option value="adjustment">Adjustment</option>
                    </select>
                  </div>
                </div>
                <div className="overflow-x-auto max-h-96 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200">
                      <tr className="text-slate-600 font-semibold">
                        <th className="py-2.5 px-4">Business Date</th>
                        <th className="py-2.5 px-3">Customer / Ref</th>
                        <th className="py-2.5 px-3">Type</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                        <th className="py-2.5 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredLedger.slice(0, 60).map((e) => (
                        <tr key={e.id} className={e.status === 'reversed' ? 'opacity-60 bg-red-50/30' : 'hover:bg-slate-50/70'}>
                          <td className="py-2 px-4 font-num">
                            <div>{formatDateDDMMYYYY(e.businessDate)}</div>
                            {e.settlementDate && e.settlementDate !== e.businessDate && (
                              <div className="text-[10px] text-slate-500">Settled: {formatDateDDMMYYYY(e.settlementDate)}</div>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <div className="font-medium text-slate-900">{e.customerName}</div>
                            <div className="font-num text-[11px] text-slate-500">
                              Ref: {e.receiptReference}
                              {e.normalizedUtr ? ` · UTR: ${e.normalizedUtr}` : ''}
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <span className="font-semibold">{e.entryType.replace('_', ' ').toUpperCase()}</span>
                            {e.status === 'reversed' && <div className="text-[10px] text-red-700">REVERSED</div>}
                          </td>
                          <td className="py-2 px-3 text-right font-num font-semibold">{formatINR(e.amount)}</td>
                          <td className="py-2 px-4 text-right">
                            {e.status === 'posted' && e.entryType !== 'reversal' && canReverse && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseTarget(e);
                                  setReverseReason('');
                                }}
                                className="inline-flex items-center gap-1 text-red-700 underline"
                              >
                                <RotateCcw className="w-3 h-3" /> Reverse
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {filteredLedger.length === 0 && (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500">
                            No credit ledger entries match the current filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Reverse Credit Ledger Entry</h3>
            <p className="text-xs text-slate-600">
              Historical credit entries are never deleted. Enter a mandatory reason to post an audited reversal entry for {reverseTarget.receiptReference} ({formatINR(reverseTarget.amount)}).
            </p>
            <textarea
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Mandatory reversal reason (min 5 chars)..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || reverseReason.trim().length < 5}
                onClick={() => void handleConfirmReverse()}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 rounded-md disabled:opacity-50"
              >
                Confirm Reversal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
