import React, { useMemo, useState } from 'react';
import { BookOpen, Plus, RotateCcw, UserPlus } from 'lucide-react';
import { ScreenToastBar } from '../components/ScreenToastBar';
import { useScreenToast } from '../context/ToastContext';
import { parseFriendlyError } from '../firebase';
import { hasPermission } from '../security/rbac';
import {
  postCreditLedgerEntry,
  reverseCreditLedgerEntry,
  saveCreditCustomer,
} from '../services/extendedModulesService';
import type {
  CreditLedgerEntry,
  MasterDataBundle,
  UserProfile,
  UserRole,
} from '../types/models';
import { calculateCustomerBalancesFromLedger } from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR } from '../utils/formatting';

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

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Business-Date KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-amber-700">Credit Sales on {formatDateDDMMYYYY(businessDate)}</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">{formatINR(dayKpis.sales)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-emerald-700">Credit Collections on {formatDateDDMMYYYY(businessDate)}</div>
          <div className="mt-1 font-num text-xl font-bold text-slate-900">{formatINR(dayKpis.collections)}</div>
        </div>
        <div className="bg-slate-900 text-white rounded-lg p-4">
          <div className="text-xs font-medium text-slate-300">Total Outstanding (As of {formatDateDDMMYYYY(businessDate)})</div>
          <div className="mt-1 font-num text-xl font-bold text-white">{formatINR(dayKpis.totalOutstanding)}</div>
          <div className="mt-0.5 text-[11px] text-slate-300">Derived strictly from immutable ledger</div>
        </div>
      </div>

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
        <div className="lg:col-span-7 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Customer Balances Derived From Ledger ({customerBalances.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Customer</th>
                    <th className="py-2.5 px-3 text-right">Credit Sales</th>
                    <th className="py-2.5 px-3 text-right">Collections</th>
                    <th className="py-2.5 px-4 text-right">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {customerBalances.map((c) => (
                    <tr key={c.customerId}>
                      <td className="py-2 px-4">
                        <div className="font-semibold text-slate-900">{c.displayName}</div>
                        <div className="text-[11px] text-slate-500 font-num">{c.customerId}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-num">{formatINR(c.totalCreditSales)}</td>
                      <td className="py-2 px-3 text-right font-num text-emerald-700">{formatINR(c.totalCreditCollections)}</td>
                      <td className="py-2 px-4 text-right font-num font-bold text-slate-900">{formatINR(c.outstandingBalance)}</td>
                    </tr>
                  ))}
                  {customerBalances.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500">
                        No credit customers registered yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Immutable Credit Ledger Register ({creditLedger.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Business Date</th>
                    <th className="py-2.5 px-3">Customer / Ref</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {creditLedger.slice(0, 40).map((e) => (
                    <tr key={e.id} className={e.status === 'reversed' ? 'opacity-60 bg-red-50/30' : ''}>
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
                </tbody>
              </table>
            </div>
          </div>
        </div>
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
