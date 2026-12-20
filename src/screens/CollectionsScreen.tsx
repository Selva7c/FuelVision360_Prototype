import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { parseFriendlyError } from '../firebase';
import { deleteCollectionEntry, saveCollectionEntry } from '../services/firestoreService';
import type {
  CollectionEntry,
  MasterDataBundle,
  RetailNozzleReading,
  SettlementStatus,
  UserProfile,
} from '../types/models';
import { aggregateCollections, aggregateRetailReadings } from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR } from '../utils/formatting';

interface CollectionsScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  collections: CollectionEntry[];
  readings: RetailNozzleReading[];
  userProfile: UserProfile;
  isSuperAdmin: boolean;
  onDataChanged: () => Promise<void>;
}

export const CollectionsScreen: React.FC<CollectionsScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  collections,
  readings,
  userProfile,
  isSuperAdmin,
  onDataChanged,
}) => {
  const activeModes = useMemo(
    () => masterData.paymentModes.filter((m) => m.active),
    [masterData.paymentModes]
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
  const [remarks, setRemarks] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CollectionEntry | null>(null);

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
      setSettlementStatus((prev) => (prev === 'na' ? 'pending' : prev));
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
    setRemarks(entry.remarks || '');
    setFeedback(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!selectedMode) {
      setFeedback({ type: 'error', text: 'Configure payment modes in Super Admin first.' });
      return;
    }

    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      setFeedback({ type: 'error', text: 'Enter a valid collection amount greater than 0.' });
      return;
    }

    if (selectedMode.requiresReference && !referenceNumber.trim()) {
      setFeedback({
        type: 'error',
        text: `Reference / transaction / slip number is required for ${selectedMode.name}.`,
      });
      return;
    }

    setSaving(true);
    try {
      await saveCollectionEntry({
        existing: editingEntry,
        stationId,
        businessDate,
        paymentMode: selectedMode,
        amount: numAmt,
        referenceNumber,
        settlementStatus: selectedMode.trackBankSettlement ? settlementStatus : 'na',
        bankSettlementRef: selectedMode.trackBankSettlement ? bankSettlementRef : '',
        remarks,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
      });
      await onDataChanged();
      setFeedback({
        type: 'success',
        text: editingEntry
          ? 'Collection entry updated in Firestore.'
          : `${selectedMode.name} entry of ${formatINR(numAmt)} saved to Firestore.`,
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
      await deleteCollectionEntry(deleteTarget, userProfile.uid, userProfile.displayName);
      if (editingEntry?.id === deleteTarget.id) resetForm();
      await onDataChanged();
      setFeedback({ type: 'success', text: 'Collection entry removed.' });
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
    } finally {
      setSaving(false);
      setDeleteTarget(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top KPI Strip clearly separating Cash, Digital, and Credit Receivables */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Cash Received</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">
            {formatINR(summary.cashTotal)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Physical drawer inflow</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500">Digital Collections (UPI / Paytm / Card)</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">
            {formatINR(summary.digitalTotal)}
          </div>
          <div className="mt-1 text-xs text-slate-500 font-num">
            Settled: {formatINR(summary.settledBankTotal)} · Pending: {formatINR(summary.pendingBankSettlementTotal)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-amber-700">Credit Sales (Receivables)</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">
            {formatINR(summary.creditReceivablesTotal)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Receivable only — not cash received</div>
        </div>

        <div className="bg-slate-900 text-white rounded-lg p-4">
          <div className="text-xs font-medium text-slate-300">Total Accounted vs Day Fuel Sales</div>
          <div className="mt-1 font-num text-xl font-bold text-white">
            {formatINR(summary.overallRecordedTotal)}
          </div>
          <div className="mt-1 text-xs text-slate-300 font-num">
            Fuel Sales: {formatINR(dayRetail.totalAmount)}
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

      {/* Entry Form + Mode-Wise Summary Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              {editingEntry ? 'Edit Collection Entry' : `Record Collection — ${formatDateDDMMYYYY(businessDate)}`}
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

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="col-mode" className="block text-xs font-medium text-slate-700 mb-1">
                Payment Mode
              </label>
              <select
                id="col-mode"
                value={selectedMode?.id || ''}
                onChange={(e) => handleModeChange(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              >
                {activeModes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.category === 'credit' ? 'Credit Receivable' : m.category === 'cash' ? 'Cash' : 'Digital'})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="col-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Amount (₹)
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
                className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            <div>
              <label htmlFor="col-ref" className="block text-xs font-medium text-slate-700 mb-1">
                Reference / Transaction / Credit Slip No. {selectedMode?.requiresReference ? '*' : '(Optional)'}
              </label>
              <input
                id="col-ref"
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder={
                  selectedMode?.category === 'credit'
                    ? 'Customer name / indent slip no.'
                    : 'UTR / Paytm batch / POS terminal ref'
                }
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            {selectedMode?.trackBankSettlement && (
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-3">
                <div>
                  <label htmlFor="col-settlement" className="block text-xs font-medium text-slate-700 mb-1">
                    Bank Settlement Tracking (Non-Duplicating)
                  </label>
                  <select
                    id="col-settlement"
                    value={settlementStatus}
                    onChange={(e) => setSettlementStatus(e.target.value as SettlementStatus)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
                  >
                    <option value="pending">Collected at Pump — Pending Bank Settlement</option>
                    <option value="settled">Settled in Station Bank Account</option>
                  </select>
                  <p className="mt-1 text-xs text-slate-500">
                    Updating settlement status marks the same UPI/Card collection as settled in bank without counting it twice.
                  </p>
                </div>

                {settlementStatus === 'settled' && (
                  <div>
                    <label htmlFor="col-bank-ref" className="block text-xs font-medium text-slate-700 mb-1">
                      Bank Settlement Reference / UTR
                    </label>
                    <input
                      id="col-bank-ref"
                      type="text"
                      value={bankSettlementRef}
                      onChange={(e) => setBankSettlementRef(e.target.value)}
                      placeholder="Bank credit UTR / settlement ID"
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
                    />
                  </div>
                )}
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
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              {saving ? 'Saving...' : editingEntry ? 'Update Entry' : 'Save Collection Entry'}
            </button>
          </form>
        </div>

        {/* Right Side: Mode-wise Summary + Transaction Register */}
        <div className="lg:col-span-7 space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Payment-Mode-Wise Totals
              </h3>
            </div>
            {summary.byMode.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                No payment collections recorded for {formatDateDDMMYYYY(businessDate)} yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-4">Payment Mode</th>
                      <th className="py-2.5 px-3">Classification</th>
                      <th className="py-2.5 px-3 text-right">Entries</th>
                      <th className="py-2.5 px-4 text-right">Total Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {summary.byMode.map((m) => (
                      <tr key={m.paymentModeId}>
                        <td className="py-2.5 px-4 font-medium text-slate-900">{m.paymentModeName}</td>
                        <td className="py-2.5 px-3 text-xs text-slate-600">
                          {m.modeCategory === 'credit'
                            ? 'Receivable (Credit)'
                            : m.modeCategory === 'cash'
                            ? 'Cash Received'
                            : 'Digital Collection'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-num text-xs text-slate-600">{m.count}</td>
                        <td className="py-2.5 px-4 text-right font-num font-semibold text-slate-900">
                          {formatINR(m.totalAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50 border-t border-slate-200 font-semibold text-xs">
                      <td className="py-2.5 px-4 text-slate-700" colSpan={3}>
                        Received Collections (Cash + Digital)
                      </td>
                      <td className="py-2.5 px-4 text-right font-num text-slate-900">
                        {formatINR(summary.receivedCollectionsTotal)}
                      </td>
                    </tr>
                    <tr className="bg-slate-50 border-t border-slate-200 font-semibold text-xs">
                      <td className="py-2.5 px-4 text-slate-900" colSpan={3}>
                        Overall Recorded (Cash + Digital + Credit Receivables)
                      </td>
                      <td className="py-2.5 px-4 text-right font-num text-slate-900">
                        {formatINR(summary.overallRecordedTotal)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Collection Entries ({dayEntries.length})
              </h3>
            </div>
            {dayEntries.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                Use the form on the left to add Cash, Paytm, UPI, Card, or Credit entries.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-4">Mode</th>
                      <th className="py-2.5 px-3">Ref / Settlement</th>
                      <th className="py-2.5 px-3 text-right">Amount</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {dayEntries.map((entry) => {
                      const locked = entry.status === 'locked' && !isSuperAdmin;
                      return (
                        <tr key={entry.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4">
                            <div className="font-medium text-slate-900">{entry.paymentModeName}</div>
                            <div className="text-xs text-slate-500">
                              {entry.modeCategory === 'credit'
                                ? 'Credit Receivable'
                                : entry.modeCategory === 'digital'
                                ? entry.settlementStatus === 'settled'
                                  ? 'Bank Settled'
                                  : 'Pending Bank Settlement'
                                : 'Cash Received'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600">
                            <div>{entry.referenceNumber || '—'}</div>
                            {entry.bankSettlementRef && (
                              <div className="text-emerald-700 font-num">UTR: {entry.bankSettlementRef}</div>
                            )}
                            {entry.remarks && <div className="text-slate-500">{entry.remarks}</div>}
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
                                  aria-label={`Edit ${entry.paymentModeName} entry`}
                                  className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(entry)}
                                  aria-label={`Delete ${entry.paymentModeName} entry`}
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
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Collection Entry?"
        description={
          deleteTarget
            ? `Remove ${deleteTarget.paymentModeName} collection of ${formatINR(deleteTarget.amount)} for ${formatDateDDMMYYYY(deleteTarget.businessDate)}?`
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
