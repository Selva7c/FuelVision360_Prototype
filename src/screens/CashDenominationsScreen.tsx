import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Lock, Save, Send } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { parseFriendlyError } from '../firebase';
import { saveCashDenomination } from '../services/firestoreService';
import type {
  CashDenomination,
  CollectionEntry,
  DenominationCounts,
  ExpenseEntry,
  UserProfile,
} from '../types/models';
import {
  aggregateCollections,
  aggregateExpenses,
  calculateCashDenominations,
  DENOMINATION_SPEC,
  EMPTY_DENOMINATION_COUNTS,
} from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR, formatTimestampIST } from '../utils/formatting';

interface CashDenominationsScreenProps {
  stationId: string;
  businessDate: string;
  denominations: CashDenomination[];
  collections: CollectionEntry[];
  expenses: ExpenseEntry[];
  userProfile: UserProfile;
  isSuperAdmin: boolean;
  onDataChanged: () => Promise<void>;
}

export const CashDenominationsScreen: React.FC<CashDenominationsScreenProps> = ({
  stationId,
  businessDate,
  denominations,
  collections,
  expenses,
  userProfile,
  isSuperAdmin,
  onDataChanged,
}) => {
  const existingRecord = useMemo(
    () => denominations.find((d) => d.businessDate === businessDate) ?? null,
    [denominations, businessDate]
  );

  const dayCollections = useMemo(
    () => aggregateCollections(collections.filter((c) => c.businessDate === businessDate)),
    [collections, businessDate]
  );

  const dayExpenses = useMemo(
    () => aggregateExpenses(expenses.filter((e) => e.businessDate === businessDate)),
    [expenses, businessDate]
  );

  // Expected cash at station counter = Cash Collections minus Cash Expenses paid from cash drawer
  const expectedCash = useMemo(
    () => dayCollections.cashTotal - dayExpenses.cashExpenses,
    [dayCollections.cashTotal, dayExpenses.cashExpenses]
  );

  const [counts, setCounts] = useState<DenominationCounts>({ ...EMPTY_DENOMINATION_COUNTS });
  const [remarks, setRemarks] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setFeedback(null);
    if (existingRecord) {
      setCounts({ ...EMPTY_DENOMINATION_COUNTS, ...existingRecord.counts });
      setRemarks(existingRecord.remarks || '');
    } else {
      setCounts({ ...EMPTY_DENOMINATION_COUNTS });
      setRemarks('');
    }
  }, [businessDate, existingRecord]);

  const isLocked = Boolean(existingRecord?.status === 'submitted' && !isSuperAdmin);

  const summary = useMemo(
    () => calculateCashDenominations(counts, expectedCash),
    [counts, expectedCash]
  );

  const handleQtyChange = (key: keyof DenominationCounts, raw: string) => {
    const parsed = raw === '' ? 0 : Math.max(0, Math.floor(Number(raw) || 0));
    setCounts((prev) => ({ ...prev, [key]: parsed }));
  };

  const handleSave = async (status: 'draft' | 'submitted') => {
    setSaving(true);
    setFeedback(null);
    try {
      await saveCashDenomination({
        existing: existingRecord,
        stationId,
        businessDate,
        counts,
        physicalCashTotal: summary.physicalCashTotal,
        expectedCashSnapshot: summary.expectedCash,
        differenceSnapshot: summary.difference,
        remarks,
        status,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
      });
      await onDataChanged();
      setFeedback({
        type: 'success',
        text:
          status === 'submitted'
            ? 'Cash denomination tally submitted to Firestore.'
            : 'Cash denomination draft saved to Firestore.',
      });
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
    } finally {
      setSaving(false);
      setConfirmSubmit(false);
    }
  };

  return (
    <div className="space-y-6">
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

      {isLocked && (
        <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 flex items-start gap-2.5 text-sm text-amber-900">
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <span>
            Cash denomination sheet for {formatDateDDMMYYYY(businessDate)} has been submitted and is locked for Operator edits.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Denomination Input Table */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Physical Cash Count — {formatDateDDMMYYYY(businessDate)}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Enter note and coin quantities. Denomination Total = Value × Quantity.
              </p>
            </div>
            {existingRecord && (
              <span className="text-xs font-medium text-slate-600">
                Status: <strong className="text-slate-900">{existingRecord.status.toUpperCase()}</strong>
              </span>
            )}
          </div>

          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-3 px-5">Denomination</th>
                <th className="py-3 px-4 text-center">Quantity (Notes / Coins)</th>
                <th className="py-3 px-5 text-right">Amount (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {DENOMINATION_SPEC.map((spec) => {
                const qty = counts[spec.key] || 0;
                const lineTotal = qty * spec.value;
                return (
                  <tr key={spec.key} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-5 font-num font-semibold text-slate-900">{spec.label}</td>
                    <td className="py-2.5 px-4">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        disabled={isLocked}
                        aria-label={`Quantity of ${spec.label} notes`}
                        value={qty === 0 ? '' : String(qty)}
                        placeholder="0"
                        onChange={(e) => handleQtyChange(spec.key, e.target.value)}
                        className="w-32 mx-auto block text-right font-num text-sm px-3 py-1.5 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2.5 px-5 text-right font-num font-medium text-slate-900">
                      {formatINR(lineTotal)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="bg-slate-900 text-white font-semibold">
                <td className="py-3.5 px-5">Grand Total Physical Cash</td>
                <td className="py-3.5 px-4 text-center font-num text-xs text-slate-300">
                  {summary.totalNotesAndCoins} pcs
                </td>
                <td className="py-3.5 px-5 text-right font-num text-base">
                  {formatINR(summary.physicalCashTotal)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Reconciliation Comparison Panel */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Expected vs Physical Cash Comparison
            </h3>

            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Cash Collections Recorded</dt>
                <dd className="font-num font-medium text-slate-900">
                  {formatINR(dayCollections.cashTotal)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Less: Cash Expenses Paid</dt>
                <dd className="font-num font-medium text-slate-900">
                  {formatINR(dayExpenses.cashExpenses)}
                </dd>
              </div>
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
                <dt className="font-medium text-slate-900">Expected Cash in Hand</dt>
                <dd className="font-num font-bold text-slate-900">
                  {formatINR(summary.expectedCash)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="font-medium text-slate-900">Actual Physical Cash Counted</dt>
                <dd className="font-num font-bold text-slate-900">
                  {formatINR(summary.physicalCashTotal)}
                </dd>
              </div>
            </dl>

            <div
              className={`p-4 rounded-md border ${
                summary.statusLabel === 'Matched'
                  ? 'bg-emerald-50 border-emerald-200'
                  : 'bg-amber-50 border-amber-200'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">Cash Difference</span>
                <span
                  className={`text-xs font-semibold ${
                    summary.statusLabel === 'Matched'
                      ? 'text-emerald-800'
                      : summary.statusLabel === 'Short Cash'
                      ? 'text-red-700'
                      : 'text-amber-800'
                  }`}
                >
                  {summary.statusLabel}
                </span>
              </div>
              <div className="mt-1 font-num text-xl font-bold text-slate-900">
                {summary.difference > 0 ? `+${formatINR(summary.difference)}` : formatINR(summary.difference)}
              </div>
              <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                Cash difference reflects physical cash overage or shortage relative to expected drawer cash and is tracked for cash custody reconciliation — not accounting profit or loss.
              </p>
            </div>

            <div>
              <label htmlFor="cash-remarks" className="block text-xs font-medium text-slate-700 mb-1">
                Cashier Remarks (Optional)
              </label>
              <textarea
                id="cash-remarks"
                rows={3}
                disabled={isLocked}
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Note any cash deposit reference, safe handover, or explanation for variance"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-100"
              />
            </div>

            {existingRecord && (
              <div className="text-xs text-slate-500">
                Last saved: {formatTimestampIST(existingRecord.updatedAt)}
              </div>
            )}

            {!isLocked && (
              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => void handleSave('draft')}
                  disabled={saving}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  Save Draft
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmSubmit(true)}
                  disabled={saving}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  Submit Tally
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmSubmit}
        title="Submit Physical Cash Tally?"
        description={`Confirm physical cash count of ${formatINR(summary.physicalCashTotal)} against expected cash ${formatINR(summary.expectedCash)} (${summary.statusLabel}: ${formatINR(summary.difference)}) for ${formatDateDDMMYYYY(businessDate)}?`}
        confirmLabel="Submit Tally"
        busy={saving}
        onCancel={() => setConfirmSubmit(false)}
        onConfirm={() => void handleSave('submitted')}
      />
    </div>
  );
};
