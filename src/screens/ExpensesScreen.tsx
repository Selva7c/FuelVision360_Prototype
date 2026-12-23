import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Building2,
  CheckCircle2,
  Coins,
  Edit2,
  Lock,
  PieChart as PieChartIcon,
  Plus,
  Receipt,
  RotateCcw,
  Wallet,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import {
  ChartCard,
  CHART_PALETTE,
  ColorfulStatCard,
  IconBadge,
  ScreenHeroBanner,
} from '../components/ScreenVisuals';
import { parseFriendlyError } from '../firebase';
import { hasPermission } from '../utils/calculations';
import {
  reverseOrCancelExpense,
  saveExpenseEntry,
} from '../services/firestoreService';
import type {
  DailyClosing,
  ExpenseCustodySource,
  ExpenseEntry,
  MasterDataBundle,
  UserProfile,
  UserRole,
} from '../types/models';
import { aggregateExpenses, DEFAULT_PETTY_CASH_FLOAT } from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR } from '../utils/formatting';

interface ExpensesScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  expenses: ExpenseEntry[];
  closings: DailyClosing[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
}

const CUSTODY_LABELS: Record<ExpenseCustodySource, string> = {
  cash_drawer: 'Cash Drawer',
  petty_cash: 'Petty Cash Float (₹5,000)',
  bank: 'Bank Account',
  digital: 'Digital / UPI',
};

export const ExpensesScreen: React.FC<ExpensesScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  expenses,
  closings,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('expenses');
  const canApprove = hasPermission(effectiveRole, 'approve.expense');
  const canReverse = hasPermission(effectiveRole, 'reversal.expense');

  const [expSearch, setExpSearch] = useState('');
  const [expCatFilter, setExpCatFilter] = useState<string>('all');
  const [expStatusFilter, setExpStatusFilter] = useState<string>('all');

  const activeCategories = useMemo(
    () => masterData.expenseCategories.filter((c) => c.active),
    [masterData.expenseCategories]
  );
  const activeModes = useMemo(
    () => masterData.paymentModes.filter((m) => m.active),
    [masterData.paymentModes]
  );

  const dayClosing = useMemo(
    () => closings.find((c) => c.businessDate === businessDate) ?? null,
    [closings, businessDate]
  );
  const businessDayClosed = Boolean(
    dayClosing && (dayClosing.status === 'closed' || dayClosing.status === 'verified')
  );

  const dayExpenses = useMemo(
    () => expenses.filter((e) => e.businessDate === businessDate),
    [expenses, businessDate]
  );

  const summary = useMemo(() => aggregateExpenses(dayExpenses), [dayExpenses]);
  const pettyCashFloat = masterData.config?.pettyCashFloatAmount ?? DEFAULT_PETTY_CASH_FLOAT;

  const categoryChartData = useMemo(() => {
    const totals = new Map<string, number>();
    for (const exp of dayExpenses) {
      if (exp.status === 'reversed' || exp.status === 'cancelled') continue;
      const name = exp.categoryName || 'Uncategorized';
      totals.set(name, (totals.get(name) || 0) + Number(exp.amount || 0));
    }
    return Array.from(totals.entries())
      .map(([name, value]) => ({ name, value: Number(value.toFixed(2)) }))
      .filter((row) => row.value > 0)
      .sort((a, b) => b.value - a.value);
  }, [dayExpenses]);

  const custodyChartData = useMemo(() => {
    const rows = [
      { name: 'Cash Drawer', amount: Number(summary.cashExpenses.toFixed(2)), color: '#f43f5e' },
      { name: 'Petty Cash', amount: Number(summary.pettyCashExpenses.toFixed(2)), color: '#f59e0b' },
      { name: 'Bank', amount: Number(summary.bankExpenses.toFixed(2)), color: '#0284c7' },
      { name: 'Digital / UPI', amount: Number(summary.digitalExpenses.toFixed(2)), color: '#8b5cf6' },
    ];
    return rows.some((r) => r.amount > 0) ? rows : [];
  }, [summary]);

  const [editing, setEditing] = useState<ExpenseEntry | null>(null);
  const [categoryId, setCategoryId] = useState<string>(activeCategories[0]?.id || '');
  const [description, setDescription] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [paymentModeId, setPaymentModeId] = useState<string>(
    activeModes.find((m) => m.category === 'cash')?.id || activeModes[0]?.id || ''
  );
  const [custodySource, setCustodySource] = useState<ExpenseCustodySource>('cash_drawer');
  const [isAdvance, setIsAdvance] = useState<boolean>(false);
  const [vendorName, setVendorName] = useState<string>('');
  const [billNumber, setBillNumber] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');
  const [editReason, setEditReason] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const [reverseTarget, setReverseTarget] = useState<ExpenseEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const selectedCategory = useMemo(
    () =>
      activeCategories.find((c) => c.id === categoryId) ??
      masterData.expenseCategories.find((c) => c.id === categoryId) ??
      activeCategories[0],
    [activeCategories, masterData.expenseCategories, categoryId]
  );

  const selectedMode = useMemo(
    () =>
      activeModes.find((m) => m.id === paymentModeId) ??
      masterData.paymentModes.find((m) => m.id === paymentModeId) ??
      activeModes[0],
    [activeModes, masterData.paymentModes, paymentModeId]
  );

  const resetForm = () => {
    setEditing(null);
    setCategoryId(activeCategories[0]?.id || '');
    setDescription('');
    setAmount('');
    setPaymentModeId(activeModes.find((m) => m.category === 'cash')?.id || activeModes[0]?.id || '');
    setCustodySource('cash_drawer');
    setIsAdvance(false);
    setVendorName('');
    setBillNumber('');
    setRemarks('');
    setEditReason('');
  };

  const startEdit = (entry: ExpenseEntry) => {
    setEditing(entry);
    setCategoryId(entry.categoryId);
    setDescription(entry.description);
    setAmount(String(entry.amount));
    setPaymentModeId(entry.paymentModeId);
    setCustodySource(entry.custodySource || (entry.modeCategory === 'cash' ? 'cash_drawer' : 'digital'));
    setIsAdvance(Boolean(entry.isAdvance));
    setVendorName(entry.vendorName || '');
    setBillNumber(entry.billNumber || '');
    setRemarks(entry.remarks || '');
    setEditReason('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCategory || !selectedMode) {
      notify('error', 'Configure active Expense Categories and Payment Modes first.');
      return;
    }
    if (!description.trim()) {
      notify('error', 'Expense description is required.');
      return;
    }
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      notify('error', 'Enter a valid expense amount greater than 0.');
      return;
    }
    if (editing && editReason.trim().length < 3) {
      notify('error', 'A mandatory reason is required for every expense edit.');
      return;
    }

    setSaving(true);
    try {
      await saveExpenseEntry({
        existing: editing,
        existingDayExpenses: dayExpenses,
        businessDayClosed,
        stationId,
        businessDate,
        category: selectedCategory,
        description,
        amount: numAmount,
        paymentMode: selectedMode,
        custodySource,
        isAdvance,
        vendorName,
        billNumber,
        remarks,
        targetStatus: editing ? editing.status : 'submitted',
        editReason: editReason.trim() || undefined,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify(
        'success',
        editing
          ? 'Expense record updated with audit trail.'
          : `Expense of ${formatINR(numAmount)} (${CUSTODY_LABELS[custodySource]}) recorded.`
      );
      resetForm();
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleApproveExpense = async (entry: ExpenseEntry) => {
    const cat = masterData.expenseCategories.find((c) => c.id === entry.categoryId) ?? activeCategories[0];
    const mode = masterData.paymentModes.find((m) => m.id === entry.paymentModeId) ?? activeModes[0];
    if (!cat || !mode) return;
    setSaving(true);
    try {
      await saveExpenseEntry({
        existing: entry,
        existingDayExpenses: dayExpenses,
        businessDayClosed,
        stationId,
        businessDate: entry.businessDate,
        category: cat,
        description: entry.description,
        amount: entry.amount,
        paymentMode: mode,
        custodySource: entry.custodySource || 'cash_drawer',
        vendorName: entry.vendorName || '',
        billNumber: entry.billNumber || '',
        remarks: entry.remarks || '',
        targetStatus: 'approved',
        editReason: 'Supervisor/Owner approval',
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify('success', `Expense "${entry.description}" APPROVED and locked.`);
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
      await reverseOrCancelExpense({
        entry: reverseTarget,
        reason: reverseReason.trim(),
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
        businessDayClosed,
      });
      await onDataChanged();
      if (editing?.id === reverseTarget.id) resetForm();
      setReverseTarget(null);
      setReverseReason('');
      notify('warning', 'Expense cancelled/reversed with complete audit trail. Approved vouchers are never physically deleted.');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      <ScreenHeroBanner
        title={`Daily Expenses & Disbursements — ${formatDateDDMMYYYY(businessDate)}`}
        subtitle="Track operating expenses, staff advances, and custody-separated disbursements across Cash Drawer, Petty Cash Float, Bank, and UPI."
        icon={Receipt}
        tone="rose"
        image="audit"
        imageAlt="Fuel station financial ledger and expense review"
      />

      {businessDayClosed && (
        <div className="p-3.5 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-xs text-amber-950 dark:text-amber-200 flex items-center gap-2">
          <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
          <span>
            Business day <strong>{formatDateDDMMYYYY(businessDate)}</strong> is{' '}
            <strong>{dayClosing?.status.toUpperCase()}</strong>. Ordinary expense edits are blocked; Owner/Admin/Super Admin adjustment workflow required.
          </span>
        </div>
      )}

      {/* Separated Custody Expense Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <ColorfulStatCard
          label="Approved Active Expenses"
          value={formatINR(summary.totalExpenses)}
          icon={Receipt}
          tone="rose"
          subtext={
            <>
              {dayExpenses.length} total records
              {summary.unapprovedCount > 0 && (
                <span className="ml-1.5 text-amber-700 dark:text-amber-400 font-semibold">
                  · {summary.unapprovedCount} pending ({formatINR(summary.provisionalTotalExpenses)})
                </span>
              )}
            </>
          }
        />

        <ColorfulStatCard
          label="Cash Drawer Deductions"
          value={formatINR(summary.cashExpenses)}
          icon={Wallet}
          tone="amber"
          subtext="Deducted from Drawer Expected Cash"
        />

        <ColorfulStatCard
          label="Petty Cash Deductions"
          value={formatINR(summary.pettyCashExpenses)}
          icon={Coins}
          tone="teal"
          subtext={
            <span className="font-num">
              Float remaining: {formatINR(pettyCashFloat - summary.pettyCashExpenses)}
            </span>
          }
        />

        <ColorfulStatCard
          label="Bank / Digital Payments"
          value={formatINR(summary.bankExpenses + summary.digitalExpenses + summary.creditExpenses)}
          icon={Building2}
          tone="sky"
          subtext="Non-drawer disbursements"
        />
      </div>

      {/* Expense Analytics Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <ChartCard
          title="Expenses by Category"
          subtitle={`Active vouchers on ${formatDateDDMMYYYY(businessDate)}`}
          icon={PieChartIcon}
          tone="rose"
          empty={categoryChartData.length === 0}
          emptyMessage="Record an expense to see category share breakdown."
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 h-full items-center">
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={categoryChartData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={44}
                    outerRadius={76}
                    paddingAngle={2}
                  >
                    {categoryChartData.map((_, idx) => (
                      <Cell key={idx} fill={CHART_PALETTE[idx % CHART_PALETTE.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(val) => formatINR(Number(val ?? 0))} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-2 max-h-52 overflow-y-auto pr-1 text-xs">
              {categoryChartData.map((row, idx) => (
                <div key={row.name} className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: CHART_PALETTE[idx % CHART_PALETTE.length] }}
                    />
                    <span className="text-slate-700 dark:text-slate-300 truncate">{row.name}</span>
                  </span>
                  <span className="font-num font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                    {formatINR(row.value)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </ChartCard>

        <ChartCard
          title="Disbursements by Custody Source"
          subtitle="Approved outflow separated by funding account"
          icon={BarChart3}
          tone="sky"
          empty={custodyChartData.length === 0}
          emptyMessage="Approve or record expenses to visualize custody funding split."
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={custodyChartData} margin={{ top: 10, right: 12, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
              <Tooltip formatter={(val) => [formatINR(Number(val ?? 0)), 'Disbursed']} />
              <Bar dataKey="amount" radius={[6, 6, 0, 0]} maxBarSize={48}>
                {custodyChartData.map((row) => (
                  <Cell key={row.name} fill={row.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <IconBadge icon={Plus} tone="rose" size="sm" />
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                {editing ? 'Edit Expense Record (Reason Required)' : `Record Expense — ${formatDateDDMMYYYY(businessDate)}`}
              </h2>
            </div>
            {editing && (
              <button type="button" onClick={resetForm} className="inline-flex items-center gap-1 text-xs text-slate-500">
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            )}
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label htmlFor="exp-cat" className="block text-xs font-medium text-slate-700 mb-1">
                Expense Category
              </label>
              <select
                id="exp-cat"
                value={selectedCategory?.id || ''}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              >
                {activeCategories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="exp-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Description *
              </label>
              <input
                id="exp-desc"
                type="text"
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="e.g., Thermal receipt paper rolls"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="exp-amt" className="block text-xs font-medium text-slate-700 mb-1">Amount (₹) *</label>
                <input
                  id="exp-amt"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label htmlFor="exp-custody" className="block text-xs font-medium text-slate-700 mb-1">Custody Source *</label>
                <select
                  id="exp-custody"
                  value={custodySource}
                  onChange={(e) => setCustodySource(e.target.value as ExpenseCustodySource)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="cash_drawer">Cash Drawer</option>
                  <option value="petty_cash">Petty Cash Float (₹5,000)</option>
                  <option value="bank">Bank Payment</option>
                  <option value="digital">Digital / UPI</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="exp-vendor" className="block text-xs font-medium text-slate-700 mb-1">Vendor / Payee</label>
                <input
                  id="exp-vendor"
                  type="text"
                  value={vendorName}
                  onChange={(e) => setVendorName(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="exp-bill" className="block text-xs font-medium text-slate-700 mb-1">Voucher / Bill No.</label>
                <input
                  id="exp-bill"
                  type="text"
                  value={billNumber}
                  onChange={(e) => setBillNumber(e.target.value)}
                  placeholder="Normalized duplicate check"
                  className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isAdvance}
                onChange={(e) => setIsAdvance(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>
                <strong>Staff / Party Advance (Workbook B32)</strong> — tracked separately from regular operating expenses in E42 cash reconciliation
              </span>
            </label>

            {editing && (
              <div>
                <label htmlFor="exp-edit-reason" className="block text-xs font-semibold text-amber-800 mb-1">
                  Mandatory Reason for Edit *
                </label>
                <input
                  id="exp-edit-reason"
                  type="text"
                  required
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Explain why this expense voucher is being modified"
                  className="w-full px-3 py-2 text-sm border border-amber-300 rounded-md"
                />
              </div>
            )}

            <div>
              <label htmlFor="exp-remarks" className="block text-xs font-medium text-slate-700 mb-1">Remarks</label>
              <input
                id="exp-remarks"
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              {saving ? 'Saving...' : editing ? 'Update Expense (Audited)' : 'Save Expense'}
            </button>
          </form>
        </div>

        {/* Expense Register */}
        {(() => {
          const eq = expSearch.trim().toLowerCase();
          const filteredDayExpenses = dayExpenses.filter((e) => {
            if (expCatFilter !== 'all' && e.categoryName !== expCatFilter) return false;
            if (expStatusFilter !== 'all' && e.status !== expStatusFilter) return false;
            if (!eq) return true;
            return (
              (e.description || '').toLowerCase().includes(eq) ||
              (e.categoryName || '').toLowerCase().includes(eq) ||
              (e.billNumber || '').toLowerCase().includes(eq) ||
              (e.custodySource || '').toLowerCase().includes(eq)
            );
          });
          const catOptions = Array.from(new Set(dayExpenses.map((e) => e.categoryName))).sort();
          return (
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2.5">
                    <IconBadge icon={Receipt} tone="amber" size="sm" />
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Expense Register — {formatDateDDMMYYYY(businessDate)} ({filteredDayExpenses.length} / {dayExpenses.length})
                    </h3>
                  </div>
                  <span className="font-num text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Active Total: {formatINR(summary.totalExpenses)}
                  </span>
                </div>
                {dayExpenses.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={expSearch}
                      onChange={(e) => setExpSearch(e.target.value)}
                      placeholder="Filter description, bill no, custody..."
                      className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-48"
                    />
                    <select
                      value={expCatFilter}
                      onChange={(e) => setExpCatFilter(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Categories</option>
                      {catOptions.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                    <select
                      value={expStatusFilter}
                      onChange={(e) => setExpStatusFilter(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="all">All Statuses</option>
                      <option value="draft">Draft</option>
                      <option value="submitted">Submitted</option>
                      <option value="approved">Approved</option>
                      <option value="reversed">Reversed</option>
                    </select>
                    {(expSearch || expCatFilter !== 'all' || expStatusFilter !== 'all') && (
                      <button
                        type="button"
                        onClick={() => {
                          setExpSearch('');
                          setExpCatFilter('all');
                          setExpStatusFilter('all');
                        }}
                        className="px-2 py-1 text-xs text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}
              </div>

              {dayExpenses.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No daily expenses recorded for {formatDateDDMMYYYY(businessDate)}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                        <th className="py-2.5 px-4">Category &amp; Description</th>
                        <th className="py-2.5 px-3">Custody &amp; Bill</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                        <th className="py-2.5 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredDayExpenses.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500">
                            No expenses match the current filter.
                          </td>
                        </tr>
                      ) : (
                        filteredDayExpenses.map((entry) => {
                    const isReversed = entry.status === 'reversed' || entry.status === 'cancelled';
                    const isApproved = entry.status === 'approved' || entry.status === 'locked';
                    return (
                      <tr key={entry.id} className={isReversed ? 'opacity-60 bg-red-50/30' : 'hover:bg-slate-50/70'}>
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900">{entry.description}</div>
                          <div className="text-[11px] text-slate-500">{entry.categoryName}</div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div>{CUSTODY_LABELS[entry.custodySource || 'cash_drawer']}</div>
                          {entry.billNumber && <div className="font-num text-[11px]">Bill: {entry.billNumber}</div>}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`font-semibold ${isApproved ? 'text-emerald-700' : isReversed ? 'text-red-700' : 'text-amber-700'}`}>
                            {entry.status.toUpperCase()}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-num font-semibold text-slate-900 whitespace-nowrap">
                          {formatINR(entry.amount)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {!isApproved && !isReversed && canApprove && (
                              <button
                                type="button"
                                onClick={() => void handleApproveExpense(entry)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded"
                              >
                                <CheckCircle2 className="w-3 h-3" /> Approve
                              </button>
                            )}
                            {!isApproved && !isReversed && (
                              <button
                                type="button"
                                onClick={() => startEdit(entry)}
                                aria-label={`Edit ${entry.description}`}
                                className="p-1 text-slate-500 hover:text-slate-900"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {!isReversed && (!isApproved || canReverse) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseTarget(entry);
                                  setReverseReason('');
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-700 bg-red-50 border border-red-200 rounded"
                              >
                                <RotateCcw className="w-3 h-3" /> {isApproved ? 'Reverse' : 'Cancel'}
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

      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">
              {reverseTarget.status === 'approved' || reverseTarget.status === 'locked'
                ? 'Reverse Approved Expense (Audited)'
                : 'Cancel Expense Voucher'}
            </h3>
            <p className="text-xs text-slate-600">
              Approved expenses are never physically deleted. Enter a mandatory reason (min 5 chars) to record a reversal/cancellation for &ldquo;{reverseTarget.description}&rdquo; ({formatINR(reverseTarget.amount)}).
            </p>
            <textarea
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Mandatory reason..."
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
                Confirm {reverseTarget.status === 'approved' ? 'Reversal' : 'Cancellation'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
