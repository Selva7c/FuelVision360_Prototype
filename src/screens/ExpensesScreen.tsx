import React, { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Edit2, Plus, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { parseFriendlyError } from '../firebase';
import { deleteExpenseEntry, saveExpenseEntry } from '../services/firestoreService';
import type { ExpenseEntry, MasterDataBundle, UserProfile } from '../types/models';
import { aggregateExpenses } from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR } from '../utils/formatting';

interface ExpensesScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  expenses: ExpenseEntry[];
  userProfile: UserProfile;
  isSuperAdmin: boolean;
  onDataChanged: () => Promise<void>;
}

export const ExpensesScreen: React.FC<ExpensesScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  expenses,
  userProfile,
  isSuperAdmin,
  onDataChanged,
}) => {
  const activeCategories = useMemo(
    () => masterData.expenseCategories.filter((c) => c.active),
    [masterData.expenseCategories]
  );
  const activeModes = useMemo(
    () => masterData.paymentModes.filter((m) => m.active),
    [masterData.paymentModes]
  );

  const dayExpenses = useMemo(
    () => expenses.filter((e) => e.businessDate === businessDate),
    [expenses, businessDate]
  );

  const summary = useMemo(() => aggregateExpenses(dayExpenses), [dayExpenses]);

  const [editing, setEditing] = useState<ExpenseEntry | null>(null);
  const [categoryId, setCategoryId] = useState<string>(activeCategories[0]?.id || '');
  const [description, setDescription] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [paymentModeId, setPaymentModeId] = useState<string>(
    activeModes.find((m) => m.category === 'cash')?.id || activeModes[0]?.id || ''
  );
  const [vendorName, setVendorName] = useState<string>('');
  const [billNumber, setBillNumber] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ExpenseEntry | null>(null);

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
    setVendorName('');
    setBillNumber('');
    setRemarks('');
  };

  const startEdit = (entry: ExpenseEntry) => {
    setEditing(entry);
    setCategoryId(entry.categoryId);
    setDescription(entry.description);
    setAmount(String(entry.amount));
    setPaymentModeId(entry.paymentModeId);
    setVendorName(entry.vendorName || '');
    setBillNumber(entry.billNumber || '');
    setRemarks(entry.remarks || '');
    setFeedback(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!selectedCategory || !selectedMode) {
      setFeedback({
        type: 'error',
        text: 'Configure active Expense Categories and Payment Modes in Super Admin first.',
      });
      return;
    }

    if (!description.trim()) {
      setFeedback({ type: 'error', text: 'Expense description is required.' });
      return;
    }

    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setFeedback({ type: 'error', text: 'Enter a valid expense amount greater than 0.' });
      return;
    }

    setSaving(true);
    try {
      await saveExpenseEntry({
        existing: editing,
        stationId,
        businessDate,
        category: selectedCategory,
        description,
        amount: numAmount,
        paymentMode: selectedMode,
        vendorName,
        billNumber,
        remarks,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
      });
      await onDataChanged();
      setFeedback({
        type: 'success',
        text: editing
          ? 'Expense record updated in Firestore.'
          : `Expense of ${formatINR(numAmount)} saved to Firestore.`,
      });
      resetForm();
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    setFeedback(null);
    try {
      await deleteExpenseEntry(deleteTarget, userProfile.uid, userProfile.displayName);
      if (editing?.id === deleteTarget.id) resetForm();
      await onDataChanged();
      setFeedback({ type: 'success', text: 'Expense entry removed.' });
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
    } finally {
      setSaving(false);
      setDeleteTarget(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Total Daily Expenses</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">
            {formatINR(summary.totalExpenses)}
          </div>
          <div className="mt-1 text-xs text-slate-500">{dayExpenses.length} vouchers recorded</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Paid via Cash Drawer</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">
            {formatINR(summary.cashExpenses)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Deducted from expected cash in hand</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Paid via Digital / Credit</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">
            {formatINR(summary.digitalExpenses + summary.creditExpenses)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Non-cash operational disbursements</div>
        </div>
      </div>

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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              {editing ? 'Edit Expense Record' : `Record Expense — ${formatDateDDMMYYYY(businessDate)}`}
            </h2>
            {editing && (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
              >
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            )}
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="exp-cat" className="block text-xs font-medium text-slate-700 mb-1">
                Expense Category (Super Admin Managed)
              </label>
              <select
                id="exp-cat"
                value={selectedCategory?.id || ''}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              >
                {activeCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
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
                placeholder="e.g., Thermal receipt paper rolls (20 pack)"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="exp-amt" className="block text-xs font-medium text-slate-700 mb-1">
                  Amount (₹) *
                </label>
                <input
                  id="exp-amt"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
              </div>

              <div>
                <label htmlFor="exp-mode" className="block text-xs font-medium text-slate-700 mb-1">
                  Payment Mode
                </label>
                <select
                  id="exp-mode"
                  value={selectedMode?.id || ''}
                  onChange={(e) => setPaymentModeId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                >
                  {activeModes.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="exp-vendor" className="block text-xs font-medium text-slate-700 mb-1">
                  Vendor / Recipient
                </label>
                <input
                  id="exp-vendor"
                  type="text"
                  value={vendorName}
                  onChange={(e) => setVendorName(e.target.value)}
                  placeholder="Recipient or shop name"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
              </div>

              <div>
                <label htmlFor="exp-bill" className="block text-xs font-medium text-slate-700 mb-1">
                  Bill / Ref No. (Optional)
                </label>
                <input
                  id="exp-bill"
                  type="text"
                  value={billNumber}
                  onChange={(e) => setBillNumber(e.target.value)}
                  placeholder="Voucher / invoice no."
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
              </div>
            </div>

            <div>
              <label htmlFor="exp-remarks" className="block text-xs font-medium text-slate-700 mb-1">
                Remarks (Optional)
              </label>
              <input
                id="exp-remarks"
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Approved by station manager"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              {saving ? 'Saving...' : editing ? 'Update Expense' : 'Save Expense'}
            </button>
          </form>
        </div>

        {/* Expense Register */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Expense Register — {formatDateDDMMYYYY(businessDate)}
            </h3>
            <span className="font-num text-xs font-semibold text-slate-700">
              Total: {formatINR(summary.totalExpenses)}
            </span>
          </div>

          {dayExpenses.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No daily expenses recorded for {formatDateDDMMYYYY(businessDate)}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">Category &amp; Description</th>
                    <th className="py-2.5 px-3">Vendor / Bill</th>
                    <th className="py-2.5 px-3">Mode</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {dayExpenses.map((entry) => {
                    const locked = entry.status === 'locked' && !isSuperAdmin;
                    return (
                      <tr key={entry.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900">{entry.description}</div>
                          <div className="text-xs text-slate-500">{entry.categoryName}</div>
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-600">
                          <div>{entry.vendorName || '—'}</div>
                          {entry.billNumber && <div className="font-num text-slate-500">Ref: {entry.billNumber}</div>}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-700 whitespace-nowrap">
                          {entry.paymentModeName}
                        </td>
                        <td className="py-2.5 px-3 text-right font-num font-semibold text-slate-900 whitespace-nowrap">
                          {formatINR(entry.amount)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {!locked && (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => startEdit(entry)}
                                aria-label={`Edit expense ${entry.description}`}
                                className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(entry)}
                                aria-label={`Delete expense ${entry.description}`}
                                className="p-1.5 text-slate-500 hover:text-red-600 rounded"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Expense Entry?"
        description={
          deleteTarget
            ? `Remove expense "${deleteTarget.description}" (${formatINR(deleteTarget.amount)}) from ${formatDateDDMMYYYY(deleteTarget.businessDate)}?`
            : ''
        }
        confirmLabel="Delete Expense"
        variant="danger"
        busy={saving}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
};
