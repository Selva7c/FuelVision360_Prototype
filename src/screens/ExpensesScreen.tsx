import React, { useMemo, useState } from 'react';
import { CheckCircle2, Edit2, Lock, Plus, RotateCcw, X } from 'lucide-react';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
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

      {businessDayClosed && (
        <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 text-xs text-amber-950 flex items-center gap-2">
          <Lock className="w-4 h-4 text-amber-700 shrink-0" />
          <span>
            Business day <strong>{formatDateDDMMYYYY(businessDate)}</strong> is{' '}
            <strong>{dayClosing?.status.toUpperCase()}</strong>. Ordinary expense edits are blocked; Owner/Admin/Super Admin adjustment workflow required.
          </span>
        </div>
      )}

      {/* Separated Custody Expense Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Approved Active Expenses</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">{formatINR(summary.totalExpenses)}</div>
          <div className="mt-1 text-xs text-slate-500">
            {dayExpenses.length} total records
            {summary.unapprovedCount > 0 && (
              <span className="ml-1.5 text-amber-700 font-semibold">
                · {summary.unapprovedCount} pending ({formatINR(summary.provisionalTotalExpenses)})
              </span>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Cash Drawer Deductions</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">{formatINR(summary.cashExpenses)}</div>
          <div className="mt-1 text-xs text-slate-500">Deducted from Drawer Expected Cash</div>
        </div>

        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
          <div className="text-xs font-semibold text-amber-900">Petty Cash Deductions</div>
          <div className="mt-1 font-num text-xl font-bold text-amber-950">{formatINR(summary.pettyCashExpenses)}</div>
          <div className="mt-1 text-xs text-amber-800 font-num">
            Float remaining: {formatINR(pettyCashFloat - summary.pettyCashExpenses)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Bank / Digital Payments</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">
            {formatINR(summary.bankExpenses + summary.digitalExpenses + summary.creditExpenses)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Non-drawer disbursements</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              {editing ? 'Edit Expense Record (Reason Required)' : `Record Expense — ${formatDateDDMMYYYY(businessDate)}`}
            </h2>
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
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Expense Register — {formatDateDDMMYYYY(businessDate)} ({filteredDayExpenses.length} / {dayExpenses.length})
                  </h3>
                  <span className="font-num text-xs font-semibold text-slate-700">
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
