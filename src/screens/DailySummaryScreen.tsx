import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { parseFriendlyError } from '../firebase';
import { saveDailyClosingRecord } from '../services/firestoreService';
import type {
  CashDenomination,
  CollectionEntry,
  DailyClosing,
  DailyClosingStatus,
  ExpenseEntry,
  RetailNozzleReading,
  RetailTransaction,
  UserProfile,
} from '../types/models';
import { buildDailySummary } from '../utils/calculations';
import {
  formatDateDDMMYYYY,
  formatINR,
  formatIndianNumber,
  formatTimestampIST,
} from '../utils/formatting';

interface DailySummaryScreenProps {
  stationId: string;
  businessDate: string;
  onSelectBusinessDate: (date: string) => void;
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  collections: CollectionEntry[];
  expenses: ExpenseEntry[];
  denominations: CashDenomination[];
  closings: DailyClosing[];
  userProfile: UserProfile;
  isSuperAdmin: boolean;
  onDataChanged: () => Promise<void>;
}

export const DailySummaryScreen: React.FC<DailySummaryScreenProps> = ({
  stationId,
  businessDate,
  onSelectBusinessDate,
  transactions,
  readings,
  collections,
  expenses,
  denominations,
  closings,
  userProfile,
  isSuperAdmin,
  onDataChanged,
}) => {
  const existingClosing = useMemo(
    () => closings.find((c) => c.businessDate === businessDate) ?? null,
    [closings, businessDate]
  );

  const consolidated = useMemo(() => {
    return buildDailySummary({
      businessDate,
      transactions: transactions.filter((t) => t.businessDate === businessDate),
      readings: readings.filter((r) => r.businessDate === businessDate),
      collections: collections.filter((c) => c.businessDate === businessDate),
      expenses: expenses.filter((e) => e.businessDate === businessDate),
      denomination: denominations.find((d) => d.businessDate === businessDate) ?? null,
      closing: existingClosing,
    });
  }, [
    businessDate,
    transactions,
    readings,
    collections,
    expenses,
    denominations,
    existingClosing,
  ]);

  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmTargetStatus, setConfirmTargetStatus] = useState<DailyClosingStatus | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setFeedback(null);
    setRemarks(existingClosing?.remarks || '');
  }, [businessDate, existingClosing]);

  const isLocked = Boolean(
    existingClosing &&
      (existingClosing.status === 'closed' || existingClosing.status === 'verified') &&
      !isSuperAdmin
  );

  const handleSaveClosing = async (targetStatus: DailyClosingStatus) => {
    setSaving(true);
    setFeedback(null);
    try {
      await saveDailyClosingRecord({
        existing: existingClosing,
        stationId,
        businessDate,
        status: targetStatus,
        msLitres: consolidated.retail.msLitres,
        msAmount: consolidated.retail.msAmount,
        hsdLitres: consolidated.retail.hsdLitres,
        hsdAmount: consolidated.retail.hsdAmount,
        totalFuelSales: consolidated.retail.totalAmount,
        cashCollections: consolidated.collections.cashTotal,
        digitalCollections: consolidated.collections.digitalTotal,
        creditSales: consolidated.collections.creditReceivablesTotal,
        totalCollections: consolidated.collections.overallRecordedTotal,
        totalExpenses: consolidated.expenses.totalExpenses,
        expectedCash: consolidated.expectedCashInHand,
        actualCash: consolidated.actualPhysicalCash,
        cashDifference: consolidated.cashDifference,
        remarks,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
      });
      await onDataChanged();
      setFeedback({
        type: 'success',
        text: `Daily closing statement for ${formatDateDDMMYYYY(businessDate)} saved as ${targetStatus.toUpperCase()}.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
    } finally {
      setSaving(false);
      setConfirmTargetStatus(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Status Strip */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">
            Consolidated Daily Closing Statement — {formatDateDDMMYYYY(businessDate)}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Calculated directly from saved Firestore retail readings, payment collections, cash denominations, and daily expenses.
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <div>
            <span className="text-slate-500">Closing Status: </span>
            <strong
              className={
                consolidated.closingStatus === 'verified'
                  ? 'text-emerald-700'
                  : consolidated.closingStatus === 'closed'
                  ? 'text-slate-900'
                  : 'text-amber-700'
              }
            >
              {consolidated.closingStatus.toUpperCase()}
            </strong>
          </div>
          <span aria-hidden="true" className="text-slate-300">|</span>
          <div>
            <span className="text-slate-500">Reconciliation: </span>
            <strong
              className={
                consolidated.reconciliationLabel === 'Matched'
                  ? 'text-emerald-700'
                  : consolidated.reconciliationLabel === 'Variance'
                  ? 'text-red-700'
                  : 'text-amber-700'
              }
            >
              {consolidated.reconciliationLabel}
            </strong>
          </div>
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

      {isLocked && (
        <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 flex items-start gap-2.5 text-sm text-amber-900">
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <span>
            This business date is marked <strong>{existingClosing?.status.toUpperCase()}</strong>. Only Super Admin can modify or re-verify closed statements.
          </span>
        </div>
      )}

      {/* Statement Grid: 4 Distinct Accounting Categories (Sales, Collections/Receivables, Expenses, Cash Custody) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 1. Fuel Sales */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              1. Fuel Sales (Nozzle Meter Totals)
            </h3>
          </div>
          <div className="p-5">
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">
                  MS (Petrol) — <span className="font-num">{formatIndianNumber(consolidated.retail.msLitres, 2)} L</span>
                </dt>
                <dd className="font-num font-semibold text-slate-900">
                  {formatINR(consolidated.retail.msAmount)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">
                  HSD (Diesel) — <span className="font-num">{formatIndianNumber(consolidated.retail.hsdLitres, 2)} L</span>
                </dt>
                <dd className="font-num font-semibold text-slate-900">
                  {formatINR(consolidated.retail.hsdAmount)}
                </dd>
              </div>
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-base">
                <dt className="font-semibold text-slate-900">
                  Total Fuel Sales ({formatIndianNumber(consolidated.retail.totalLitres, 2)} L)
                </dt>
                <dd className="font-num font-bold text-slate-900">
                  {formatINR(consolidated.retail.totalAmount)}
                </dd>
              </div>
            </dl>
          </div>
        </section>

        {/* 2. Collections & Receivables */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              2. Collections &amp; Credit Receivables
            </h3>
          </div>
          <div className="p-5">
            <dl className="space-y-2.5 text-sm">
              {consolidated.collections.byMode.length === 0 ? (
                <div className="text-slate-500 text-xs">No payment entries recorded for this date.</div>
              ) : (
                consolidated.collections.byMode.map((m) => (
                  <div key={m.paymentModeId} className="flex items-center justify-between">
                    <dt className="text-slate-600">
                      {m.paymentModeName}{' '}
                      <span className="text-xs text-slate-400">
                        ({m.modeCategory === 'credit' ? 'Receivable' : m.modeCategory})
                      </span>
                    </dt>
                    <dd className="font-num font-medium text-slate-900">{formatINR(m.totalAmount)}</dd>
                  </div>
                ))
              )}

              <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
                <dt className="text-slate-700 font-medium">Received Collections (Cash + Digital)</dt>
                <dd className="font-num font-semibold text-slate-900">
                  {formatINR(consolidated.collections.receivedCollectionsTotal)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-amber-800 font-medium">Credit Sales (Receivables — Not Cash)</dt>
                <dd className="font-num font-semibold text-amber-800">
                  {formatINR(consolidated.collections.creditReceivablesTotal)}
                </dd>
              </div>
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
                <dt className="text-xs text-slate-500">Fuel Sales − (Collections + Credit)</dt>
                <dd className="font-num text-xs font-semibold text-slate-700">
                  {formatINR(consolidated.salesVsAccountedDifference)}
                </dd>
              </div>
            </dl>
          </div>
        </section>

        {/* 3. Operational Expenses */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              3. Daily Operational Expenses
            </h3>
          </div>
          <div className="p-5 space-y-3 text-sm">
            <dl className="space-y-2.5">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Paid from Cash Drawer</dt>
                <dd className="font-num font-medium text-slate-900">
                  {formatINR(consolidated.expenses.cashExpenses)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Paid via Digital / Credit</dt>
                <dd className="font-num font-medium text-slate-900">
                  {formatINR(consolidated.expenses.digitalExpenses + consolidated.expenses.creditExpenses)}
                </dd>
              </div>
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-base">
                <dt className="font-semibold text-slate-900">Total Expenses</dt>
                <dd className="font-num font-bold text-slate-900">
                  {formatINR(consolidated.expenses.totalExpenses)}
                </dd>
              </div>
            </dl>
            <p className="text-xs text-slate-500 leading-relaxed pt-1">
              Note: Sales minus collections or expenses does not represent accounting profit. Fuel purchase cost, stock evaporation/dip variance, and taxes are outside daily shift cash reconciliation.
            </p>
          </div>
        </section>

        {/* 4. Cash Custody Reconciliation */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              4. Cash Custody &amp; Reconciliation
            </h3>
          </div>
          <div className="p-5 space-y-3 text-sm">
            <dl className="space-y-2.5">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Cash Collections Received</dt>
                <dd className="font-num font-medium text-slate-900">
                  {formatINR(consolidated.collections.cashTotal)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Less: Cash Expenses Paid</dt>
                <dd className="font-num font-medium text-slate-900">
                  {formatINR(consolidated.expenses.cashExpenses)}
                </dd>
              </div>
              <div className="flex items-center justify-between font-medium text-slate-900">
                <dt>Expected Cash in Hand</dt>
                <dd className="font-num font-semibold">{formatINR(consolidated.expectedCashInHand)}</dd>
              </div>
              <div className="flex items-center justify-between font-medium text-slate-900">
                <dt>Actual Cash (Denomination Tally)</dt>
                <dd className="font-num font-semibold">
                  {consolidated.hasDenominationRecord
                    ? formatINR(consolidated.actualPhysicalCash)
                    : 'Not Counted Yet'}
                </dd>
              </div>
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-base">
                <dt className="font-semibold text-slate-900">Reconciliation Difference</dt>
                <dd
                  className={`font-num font-bold ${
                    !consolidated.hasDenominationRecord
                      ? 'text-amber-700'
                      : Math.abs(consolidated.cashDifference) < 0.01
                      ? 'text-emerald-700'
                      : 'text-red-700'
                  }`}
                >
                  {consolidated.hasDenominationRecord
                    ? consolidated.cashDifference > 0
                      ? `+${formatINR(consolidated.cashDifference)}`
                      : formatINR(consolidated.cashDifference)
                    : 'Pending'}
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </div>

      {/* Closing Sign-off Controls */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Daily Closing Sign-Off
          </h3>
          {existingClosing && (
            <span className="text-xs text-slate-500">
              Last Updated: {formatTimestampIST(existingClosing.updatedAt)}
            </span>
          )}
        </div>

        <div>
          <label htmlFor="closing-remarks" className="block text-xs font-medium text-slate-700 mb-1">
            Closing Remarks / Reconciliation Notes
          </label>
          <textarea
            id="closing-remarks"
            rows={2}
            disabled={isLocked}
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            placeholder="Record cash deposit status, unresolved variance notes, or supervisor sign-off remarks"
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-100"
          />
        </div>

        {!isLocked && (
          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => void handleSaveClosing('open')}
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Save as Open
            </button>
            <button
              type="button"
              onClick={() => setConfirmTargetStatus('closed')}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <ClipboardCheck className="w-3.5 h-3.5" aria-hidden="true" />
              Close Business Day
            </button>
            {isSuperAdmin && (
              <button
                type="button"
                onClick={() => setConfirmTargetStatus('verified')}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 transition-colors whitespace-nowrap"
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                Mark Audit Verified
              </button>
            )}
          </div>
        )}
      </div>

      {/* Previous Business Dates Closing History */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Saved Daily Closings History ({closings.length})
          </h3>
        </div>
        {closings.length === 0 ? (
          <div className="p-6 text-sm text-slate-500 text-center">
            No daily closings saved yet. Complete the day&apos;s entries and click &ldquo;Close Business Day&rdquo;.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[780px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-4">Business Date</th>
                  <th className="py-2.5 px-3 text-right">Total Fuel Sales</th>
                  <th className="py-2.5 px-3 text-right">Cash + Digital</th>
                  <th className="py-2.5 px-3 text-right">Credit</th>
                  <th className="py-2.5 px-3 text-right">Expenses</th>
                  <th className="py-2.5 px-3 text-right">Cash Diff</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-4 text-right">View</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {closings.slice(0, 31).map((c) => (
                  <tr
                    key={c.id}
                    className={c.businessDate === businessDate ? 'bg-slate-50' : 'hover:bg-slate-50/70'}
                  >
                    <td className="py-2.5 px-4 font-num font-medium text-slate-900">
                      {formatDateDDMMYYYY(c.businessDate)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-num">{formatINR(c.totalFuelSales)}</td>
                    <td className="py-2.5 px-3 text-right font-num">
                      {formatINR(c.cashCollections + c.digitalCollections)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-num">{formatINR(c.creditSales)}</td>
                    <td className="py-2.5 px-3 text-right font-num">{formatINR(c.totalExpenses)}</td>
                    <td
                      className={`py-2.5 px-3 text-right font-num font-medium ${
                        Math.abs(c.cashDifference) < 0.01 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {formatINR(c.cashDifference)}
                    </td>
                    <td className="py-2.5 px-3 text-xs font-semibold text-slate-700">
                      {c.status.toUpperCase()}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onSelectBusinessDate(c.businessDate)}
                        className="text-xs font-medium text-slate-700 hover:text-slate-900 underline"
                      >
                        Open Date
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmTargetStatus !== null}
        title={
          confirmTargetStatus === 'verified'
            ? 'Mark Daily Closing as Audit Verified?'
            : 'Close Business Day?'
        }
        description={`Save consolidated statement for ${formatDateDDMMYYYY(businessDate)} (Fuel Sales: ${formatINR(consolidated.retail.totalAmount)}, Cash Difference: ${formatINR(consolidated.cashDifference)}) as ${confirmTargetStatus?.toUpperCase()}?`}
        confirmLabel={confirmTargetStatus === 'verified' ? 'Verify & Lock' : 'Close Day'}
        busy={saving}
        onCancel={() => setConfirmTargetStatus(null)}
        onConfirm={() => {
          if (confirmTargetStatus) void handleSaveClosing(confirmTargetStatus);
        }}
      />
    </div>
  );
};
