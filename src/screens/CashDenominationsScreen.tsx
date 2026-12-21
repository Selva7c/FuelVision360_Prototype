import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Lock, RotateCcw, Save, Send } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import { parseFriendlyError } from '../firebase';
import { canApproveSubmittedRecord, hasPermission } from '../utils/calculations';
import { saveCashDenomination } from '../services/firestoreService';
import type {
  CashDenomination,
  CollectionEntry,
  DenominationCounts,
  DenominationStatus,
  ExpenseEntry,
  UserProfile,
  UserRole,
} from '../types/models';
import {
  aggregateCollections,
  aggregateExpenses,
  calculateCashDenominations,
  DEFAULT_PETTY_CASH_FLOAT,
  DENOMINATION_SPEC,
  EMPTY_DENOMINATION_COUNTS,
  isRecordHardLocked,
} from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR, formatTimestampIST } from '../utils/formatting';

interface CashDenominationsScreenProps {
  stationId: string;
  businessDate: string;
  pettyCashFloat?: number;
  denominations: CashDenomination[];
  collections: CollectionEntry[];
  expenses: ExpenseEntry[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
}

export const CashDenominationsScreen: React.FC<CashDenominationsScreenProps> = ({
  stationId,
  businessDate,
  pettyCashFloat = DEFAULT_PETTY_CASH_FLOAT,
  denominations,
  collections,
  expenses,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('cashDenominations');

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

  // Expected Cash Drawer = Retail Cash Collections - Cash Drawer Expenses ONLY
  // Petty Cash Float (₹5,000) is NEVER automatically included or double-counted in drawer cash!
  const expectedCash = useMemo(
    () => dayCollections.cashTotal - dayExpenses.cashExpenses,
    [dayCollections.cashTotal, dayExpenses.cashExpenses]
  );
  const pettyCashRemaining = useMemo(
    () => pettyCashFloat - dayExpenses.pettyCashExpenses,
    [pettyCashFloat, dayExpenses.pettyCashExpenses]
  );

  const [counts, setCounts] = useState<DenominationCounts>({ ...EMPTY_DENOMINATION_COUNTS });
  const [remarks, setRemarks] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [confirmMode, setConfirmMode] = useState<'submit' | 'approve' | 'return' | null>(null);
  const [returnReason, setReturnReason] = useState('');

  useEffect(() => {
    if (existingRecord) {
      setCounts({ ...EMPTY_DENOMINATION_COUNTS, ...existingRecord.counts });
      setRemarks(existingRecord.remarks || '');
    } else {
      setCounts({ ...EMPTY_DENOMINATION_COUNTS });
      setRemarks('');
    }
  }, [businessDate, existingRecord]);

  const isApprovedLocked = useMemo(() => isRecordHardLocked(existingRecord), [existingRecord]);
  const isSubmittedReadOnly = existingRecord?.status === 'submitted';
  const isReadOnly = isApprovedLocked || isSubmittedReadOnly;

  const canApprove = useMemo(() => {
    if (!existingRecord || existingRecord.status !== 'submitted') return false;
    return canApproveSubmittedRecord(
      effectiveRole,
      userProfile.uid,
      existingRecord.createdBy,
      'approve.cashDenomination'
    );
  }, [existingRecord, effectiveRole, userProfile.uid]);

  const summary = useMemo(
    () => calculateCashDenominations(counts, expectedCash, pettyCashFloat),
    [counts, expectedCash, pettyCashFloat]
  );

  const handleQtyChange = (key: keyof DenominationCounts, raw: string) => {
    if (isReadOnly) return;
    if (key === 'looseCoinsAmount') {
      const parsed = raw === '' ? 0 : Math.max(0, Math.round((Number(raw) || 0) * 100) / 100);
      setCounts((prev) => ({ ...prev, looseCoinsAmount: parsed }));
      return;
    }
    const parsed = raw === '' ? 0 : Math.max(0, Math.floor(Number(raw) || 0));
    setCounts((prev) => ({ ...prev, [key]: parsed }));
  };

  const handleSave = async (status: DenominationStatus, reason?: string) => {
    setSaving(true);
    try {
      await saveCashDenomination({
        existing: existingRecord,
        stationId,
        businessDate,
        counts,
        physicalCashTotal: summary.physicalCashTotal,
        expectedCashSnapshot: summary.expectedCash,
        differenceSnapshot: summary.difference,
        pettyCashFloatSnapshot: pettyCashFloat,
        remarks,
        status,
        reason,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify(
        'success',
        status === 'approved'
          ? 'Cash denomination tally APPROVED and hard-locked.'
          : status === 'submitted'
          ? 'Cash denomination tally SUBMITTED for approval.'
          : 'Cash denomination DRAFT saved.'
      );
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
      setConfirmMode(null);
      setReturnReason('');
    }
  };

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* 5 Separate Custody Balances Strip (Section 9.3) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-slate-500">1. Cash Drawer (Expected)</div>
          <div className="mt-1 font-num text-base font-bold text-slate-900">{formatINR(expectedCash)}</div>
          <div className="text-[11px] text-slate-500">Excludes Petty Cash float</div>
        </div>
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5">
          <div className="text-[11px] font-semibold text-amber-900">2. Petty Cash Float (Separate)</div>
          <div className="mt-1 font-num text-base font-bold text-amber-950">{formatINR(pettyCashRemaining)}</div>
          <div className="text-[11px] text-amber-800 font-num">
            Float {formatINR(pettyCashFloat)} − Expenses {formatINR(dayExpenses.pettyCashExpenses)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-sky-700">3. Digital Collections (UPI)</div>
          <div className="mt-1 font-num text-base font-bold text-slate-900">{formatINR(dayCollections.paytmUpiTotal)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-indigo-700">4. Card / POS Collections</div>
          <div className="mt-1 font-num text-base font-bold text-slate-900">{formatINR(dayCollections.cardTotal)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-amber-700">5. Credit Receivables</div>
          <div className="mt-1 font-num text-base font-bold text-slate-900">{formatINR(dayCollections.creditReceivablesTotal)}</div>
        </div>
      </div>

      {isReadOnly && (
        <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
          <div className="flex items-start gap-2">
            <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <span>
              Cash denomination sheet for <strong>{formatDateDDMMYYYY(businessDate)}</strong> is{' '}
              <strong>{existingRecord?.status.toUpperCase()}</strong> and read-only.
            </span>
          </div>
          <div className="flex items-center gap-2">
            {isSubmittedReadOnly && hasPermission(effectiveRole, 'return.forCorrection') && (
              <button
                type="button"
                onClick={() => setConfirmMode('return')}
                className="inline-flex items-center gap-1 px-2.5 py-1 font-semibold bg-white border border-amber-300 rounded text-amber-900"
              >
                <RotateCcw className="w-3 h-3" /> Return to Draft
              </button>
            )}
            {canApprove && (
              <button
                type="button"
                onClick={() => setConfirmMode('approve')}
                className="inline-flex items-center gap-1 px-3 py-1 font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Approve &amp; Lock Tally
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Physical Drawer Cash Count — {formatDateDDMMYYYY(businessDate)}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Denomination × Quantity + Loose Coins (₹.pp paise-exact) · Lifecycle: DRAFT → SUBMITTED → APPROVED · Excludes Petty Cash float.
              </p>
            </div>
            {existingRecord && (
              <span className="text-xs font-semibold text-slate-700">
                {existingRecord.status.toUpperCase()} (v{existingRecord.recordVersion ?? 1})
              </span>
            )}
          </div>

          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-3 px-5">Denomination</th>
                <th className="py-3 px-4 text-center">Quantity / Direct Amount</th>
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
                        disabled={isReadOnly}
                        aria-label={`Quantity of ${spec.label} notes`}
                        value={qty === 0 ? '' : String(qty)}
                        placeholder="0"
                        onChange={(e) => handleQtyChange(spec.key, e.target.value)}
                        className="w-32 mx-auto block text-right font-num text-sm px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2.5 px-5 text-right font-num font-medium text-slate-900">
                      {formatINR(lineTotal)}
                    </td>
                  </tr>
                );
              })}
              <tr className="bg-amber-50/40 hover:bg-amber-50/70">
                <td className="py-2.5 px-5">
                  <div className="font-semibold text-slate-900 text-sm">Loose Coins / Direct Cash (₹.pp)</div>
                  <div className="text-[11px] text-slate-500">Workbook COIN row (supports exact rupees &amp; paise, e.g., 16253.12)</div>
                </td>
                <td className="py-2.5 px-4">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    disabled={isReadOnly}
                    aria-label="Loose Coins or Direct Cash Amount in Rupees and Paise"
                    value={!counts.looseCoinsAmount ? '' : String(counts.looseCoinsAmount)}
                    placeholder="0.00"
                    onChange={(e) => handleQtyChange('looseCoinsAmount', e.target.value)}
                    className="w-32 mx-auto block text-right font-num text-sm px-3 py-1.5 bg-white border border-amber-300 rounded-md disabled:bg-slate-100"
                  />
                </td>
                <td className="py-2.5 px-5 text-right font-num font-semibold text-slate-900">
                  {formatINR(counts.looseCoinsAmount || 0)}
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr className="bg-slate-900 text-white font-semibold">
                <td className="py-3.5 px-5">Total Physical Drawer Cash</td>
                <td className="py-3.5 px-4 text-center font-num text-xs text-slate-300">
                  {summary.totalNotesAndCoins} pcs{summary.looseCoinsAmount > 0 ? ' + coins' : ''}
                </td>
                <td className="py-3.5 px-5 text-right font-num text-base">
                  {formatINR(summary.physicalCashTotal)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Reconciliation Comparison Panel */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Expected vs Physical Cash Reconciliation
          </h3>

          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <dt className="text-slate-600">Retail Cash Collections</dt>
              <dd className="font-num font-medium text-slate-900">{formatINR(dayCollections.cashTotal)}</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-600">Less: Cash Drawer Expenses</dt>
              <dd className="font-num font-medium text-slate-900">{formatINR(dayExpenses.cashExpenses)}</dd>
            </div>
            <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
              <dt className="font-medium text-slate-900">Expected Cash</dt>
              <dd className="font-num font-bold text-slate-900">{formatINR(summary.expectedCash)}</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="font-medium text-slate-900">Actual Cash (Physical Tally)</dt>
              <dd className="font-num font-bold text-slate-900">{formatINR(summary.physicalCashTotal)}</dd>
            </div>
          </dl>

          <div
            className={`p-4 rounded-md border ${
              summary.statusLabel === 'Matched'
                ? 'bg-emerald-50 border-emerald-200'
                : 'bg-amber-50 border-amber-200'
            }`}
          >
            <div className="text-xs font-semibold text-slate-800">{summary.reconciliationDisplayLabel}</div>
            <div
              className={`mt-1 font-num text-xl font-bold ${
                summary.statusLabel === 'Matched'
                  ? 'text-emerald-800'
                  : summary.statusLabel === 'Short Cash'
                  ? 'text-red-700'
                  : 'text-amber-800'
              }`}
            >
              {summary.difference > 0 ? `+${formatINR(summary.difference)}` : formatINR(summary.difference)}
            </div>
            <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
              Cash Reconciliation Difference = Actual Cash − Expected Cash. Never treated automatically as expense, profit, or collection.
            </p>
          </div>

          <div>
            <label htmlFor="cash-remarks" className="block text-xs font-medium text-slate-700 mb-1">
              Cashier Remarks (Optional)
            </label>
            <textarea
              id="cash-remarks"
              rows={2}
              disabled={isReadOnly}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Safe handover / variance note"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
            />
          </div>

          {existingRecord && (
            <div className="text-xs text-slate-500">
              Last saved: {formatTimestampIST(existingRecord.updatedAt)}
            </div>
          )}

          {!isReadOnly && (
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => void handleSave('draft')}
                disabled={saving}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                Save Draft
              </button>
              <button
                type="button"
                onClick={() => setConfirmMode('submit')}
                disabled={saving}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                Submit Tally
              </button>
            </div>
          )}
        </div>
      </div>

      {confirmMode === 'return' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Return Cash Tally for Correction</h3>
            <textarea
              rows={3}
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder="Mandatory reason for returning tally to DRAFT..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmMode(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || returnReason.trim().length < 3}
                onClick={() => void handleSave('draft', returnReason.trim())}
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 rounded-md disabled:opacity-50"
              >
                Return to Draft
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmMode === 'submit' || confirmMode === 'approve'}
        title={confirmMode === 'approve' ? 'Approve & Hard-Lock Cash Tally?' : 'Submit Physical Cash Tally?'}
        description={`Confirm physical drawer cash of ${formatINR(summary.physicalCashTotal)} vs expected ${formatINR(summary.expectedCash)} (${summary.reconciliationDisplayLabel}: ${formatINR(summary.difference)}) for ${formatDateDDMMYYYY(businessDate)}?`}
        confirmLabel={confirmMode === 'approve' ? 'Approve & Lock' : 'Submit Tally'}
        busy={saving}
        onCancel={() => setConfirmMode(null)}
        onConfirm={() => void handleSave(confirmMode === 'approve' ? 'approved' : 'submitted')}
      />
    </div>
  );
};
