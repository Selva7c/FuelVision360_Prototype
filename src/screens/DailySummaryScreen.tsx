import React, { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  BarChart3,
  ClipboardCheck,
  Coins,
  CreditCard,
  Droplets,
  Fuel,
  History,
  Lock,
  Receipt,
  Scale,
  Send,
  ShieldCheck,
  Smartphone,
  Unlock,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import {
  ChartCard,
  ColorfulStatCard,
  IconBadge,
  ScreenHeroBanner,
} from '../components/ScreenVisuals';
import { parseFriendlyError } from '../firebase';
import { hasPermission } from '../utils/calculations';
import { saveDailyClosingRecord, savePettyCashMovement } from '../services/firestoreService';
import type {
  CashDenomination,
  CollectionEntry,
  CreditLedgerEntry,
  DailyClosing,
  DailyClosingStatus,
  ExpenseEntry,
  Lubricant2TMeterReading,
  LubricantTransaction,
  PettyCashMovement,
  RetailNozzleReading,
  RetailTransaction,
  UserProfile,
  UserRole,
} from '../types/models';
import { buildDailySummary, DEFAULT_PETTY_CASH_FLOAT } from '../utils/calculations';
import {
  formatDateDDMMYYYY,
  formatINR,
  formatIndianNumber,
  formatTimestampIST,
} from '../utils/formatting';

interface DailySummaryScreenProps {
  stationId: string;
  businessDate: string;
  pettyCashFloat?: number;
  onSelectBusinessDate: (date: string) => void;
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  collections: CollectionEntry[];
  creditLedger: CreditLedgerEntry[];
  expenses: ExpenseEntry[];
  denominations: CashDenomination[];
  closings: DailyClosing[];
  lubricantTransactions: LubricantTransaction[];
  lubricant2TReadings: Lubricant2TMeterReading[];
  pettyCashMovements?: import('../types/models').PettyCashMovement[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
}

export const DailySummaryScreen: React.FC<DailySummaryScreenProps> = ({
  stationId,
  businessDate,
  pettyCashFloat = DEFAULT_PETTY_CASH_FLOAT,
  onSelectBusinessDate,
  transactions,
  readings,
  collections,
  creditLedger,
  expenses,
  denominations,
  closings,
  lubricantTransactions,
  lubricant2TReadings,
  pettyCashMovements,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('dailySummary');
  const [closingsSearch, setClosingsSearch] = useState('');
  const [closingsStatusFilter, setClosingsStatusFilter] = useState<string>('all');
  const canSubmit = hasPermission(effectiveRole, 'submit.dailyClosing');
  const canClose = hasPermission(effectiveRole, 'approve.dailyClose');
  const canVerify = hasPermission(effectiveRole, 'approve.dailyVerify');
  const canReopen = hasPermission(effectiveRole, 'reopen.closedBusinessDay');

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
      creditLedger,
      lubricantTransactions,
      lubricant2TReadings,
      pettyCashMovements,
      pettyCashFloat,
    });
  }, [
    businessDate,
    transactions,
    readings,
    collections,
    expenses,
    denominations,
    existingClosing,
    creditLedger,
    lubricantTransactions,
    lubricant2TReadings,
    pettyCashMovements,
    pettyCashFloat,
  ]);

  const dailyFinancialChartData = useMemo(() => {
    const rows = [
      { label: 'Fuel Sales', amount: Number(consolidated.retail.totalAmount.toFixed(2)), color: '#0284c7' },
      { label: 'Cash In', amount: Number(consolidated.collections.cashTotal.toFixed(2)), color: '#10b981' },
      { label: 'UPI / POS', amount: Number(consolidated.collections.digitalTotal.toFixed(2)), color: '#6366f1' },
      { label: 'Credit', amount: Number(consolidated.collections.creditReceivablesTotal.toFixed(2)), color: '#8b5cf6' },
      { label: 'Expenses', amount: Number(consolidated.expenses.totalExpenses.toFixed(2)), color: '#f43f5e' },
      { label: 'Exp. Cash', amount: Number(Math.max(0, consolidated.expectedCashInHand).toFixed(2)), color: '#f59e0b' },
      { label: 'Phys. Cash', amount: Number(consolidated.actualPhysicalCash.toFixed(2)), color: '#14b8a6' },
    ];
    return rows.some((r) => r.amount > 0) ? rows : [];
  }, [consolidated]);

  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmTargetStatus, setConfirmTargetStatus] = useState<DailyClosingStatus | null>(null);
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [pettyMoveType, setPettyMoveType] = useState<PettyCashMovement['movementType']>('replenishment');
  const [pettyMoveAmount, setPettyMoveAmount] = useState('');
  const [pettyMoveReason, setPettyMoveReason] = useState('');
  const [savingPettyMove, setSavingPettyMove] = useState(false);

  const canManagePettyCash = hasPermission(effectiveRole, 'approve.expense') || hasPermission(effectiveRole, 'submit.dailyClosing');

  const handleSavePettyMove = async () => {
    const amt = Number(pettyMoveAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('error', 'Enter a positive petty cash movement amount.');
      return;
    }
    if (pettyMoveReason.trim().length < 3) {
      notify('error', 'Enter a reason (at least 3 characters) for the petty cash movement.');
      return;
    }
    setSavingPettyMove(true);
    try {
      await savePettyCashMovement({
        stationId,
        businessDate,
        movementType: pettyMoveType,
        amount: amt,
        reason: pettyMoveReason.trim(),
        status: 'submitted',
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      setPettyMoveAmount('');
      setPettyMoveReason('');
      await onDataChanged();
      notify('success', `Submitted petty cash ${pettyMoveType.replace(/_/g, ' ')} of ${formatINR(amt)} for approval.`);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSavingPettyMove(false);
    }
  };

  useEffect(() => {
    setRemarks(existingClosing?.remarks || '');
  }, [businessDate, existingClosing]);

  const isClosedOrVerified = Boolean(
    existingClosing && (existingClosing.status === 'closed' || existingClosing.status === 'verified')
  );

  const handleSaveClosing = async (targetStatus: DailyClosingStatus, reason?: string) => {
    setSaving(true);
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
        upiCollections: consolidated.collections.paytmUpiTotal,
        cardPosCollections: consolidated.collections.cardTotal,
        creditSales: consolidated.collections.creditReceivablesTotal,
        creditCollections: consolidated.creditCollectionsReceived,
        receiptsTotal: consolidated.receiptsTotal,
        advancesTotal: consolidated.advancesTotal,
        lubricantsCash: consolidated.lubricantsCash,
        lubricantsSales: consolidated.lubricantsSales,
        totalCollections: consolidated.collections.overallRecordedTotal,
        totalExpenses: consolidated.expenses.totalExpenses,
        cashDrawerExpenses: consolidated.expenses.cashExpenses,
        pettyCashExpenses: consolidated.expenses.pettyCashExpenses,
        bankDigitalExpenses: consolidated.expenses.bankExpenses + consolidated.expenses.digitalExpenses,
        pettyCashFloat,
        pettyCashClosing: consolidated.pettyCashLedger.closingBalance,
        expectedCash: consolidated.expectedCashInHand,
        actualCash: consolidated.actualPhysicalCash,
        cashDifference: consolidated.cashDifference,
        remarks,
        reason,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify(
        'success',
        reason
          ? `Business day ${formatDateDDMMYYYY(businessDate)} reopened with full audit trail.`
          : `Daily closing statement for ${formatDateDDMMYYYY(businessDate)} saved as ${targetStatus.toUpperCase()}.`
      );
      setReopenModalOpen(false);
      setReopenReason('');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
      setConfirmTargetStatus(null);
    }
  };

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Hero Banner */}
      <ScreenHeroBanner
        title={`Consolidated Daily Closing Statement — ${formatDateDDMMYYYY(businessDate)}`}
        subtitle="Single authoritative financial reconciliation (APPROVED / POSTED records only) · Lifecycle: OPEN → SUBMITTED → CLOSED → VERIFIED"
        icon={ClipboardCheck}
        tone="blue"
        image="audit"
        imageAlt="Daily fuel station closing reconciliation overview"
        actions={
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="px-3 py-1.5 rounded-lg bg-slate-950/60 border border-white/15 text-slate-200">
              <span className="text-slate-300">Day Status: </span>
              <strong
                className={
                  consolidated.closingStatus === 'verified'
                    ? 'text-emerald-300'
                    : consolidated.closingStatus === 'closed'
                    ? 'text-sky-300'
                    : 'text-amber-300'
                }
              >
                {consolidated.closingStatus.toUpperCase()}
              </strong>
            </div>
            <div className="px-3 py-1.5 rounded-lg bg-slate-950/60 border border-white/15 text-slate-200">
              <span className="text-slate-300">Reconciliation: </span>
              <strong
                className={
                  consolidated.reconciliationLabel === 'Matched'
                    ? 'text-emerald-300'
                    : consolidated.reconciliationLabel === 'Variance'
                    ? 'text-rose-300'
                    : 'text-amber-300'
                }
              >
                {consolidated.reconciliationLabel}
              </strong>
            </div>
          </div>
        }
      />

      {consolidated.provisional.hasProvisionalRecords && (
        <div className="p-4 rounded-md border border-amber-300 bg-amber-50 text-xs text-amber-950 space-y-1">
          <div className="font-semibold">
            Provisional / Pending-Approval Records Excluded from Official Totals
          </div>
          <div>
            Pending Retail Readings: <strong className="font-num">{consolidated.provisional.unapprovedReadingCount}</strong> (
            <span className="font-num">{formatINR(consolidated.provisional.retail.totalAmount)}</span>) · Pending Expenses:{' '}
            <strong className="font-num">{consolidated.provisional.unapprovedExpenseCount}</strong> (
            <span className="font-num">{formatINR(consolidated.provisional.expenses.totalExpenses)}</span>) · Cash Denomination:{' '}
            <strong>{consolidated.denominationApproved ? 'Approved' : 'Unapproved / Not Approved Yet (Excluded from Official Physical Cash)'}</strong>.
            Approve all pending operational entries before closing the business day.
          </div>
        </div>
      )}

      {isClosedOrVerified && (
        <div className="p-4 rounded-md border border-emerald-200 bg-emerald-50 flex flex-wrap items-center justify-between gap-3 text-xs text-emerald-950">
          <div className="flex items-start gap-2">
            <Lock className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>
              Business date <strong>{formatDateDDMMYYYY(businessDate)}</strong> is{' '}
              <strong>{existingClosing?.status.toUpperCase()}</strong> and protected from ordinary editing.
            </span>
          </div>
          <div className="flex items-center gap-2">
            {existingClosing?.status === 'closed' && canVerify && (
              <button
                type="button"
                onClick={() => setConfirmTargetStatus('verified')}
                className="inline-flex items-center gap-1 px-3 py-1.5 font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800"
              >
                <ShieldCheck className="w-3.5 h-3.5" /> Mark Verified
              </button>
            )}
            {canReopen && (
              <button
                type="button"
                onClick={() => setReopenModalOpen(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 font-semibold text-amber-900 bg-amber-100 border border-amber-300 rounded hover:bg-amber-200"
              >
                <Unlock className="w-3.5 h-3.5" /> Reopen Business Day (Audited)
              </button>
            )}
          </div>
        </div>
      )}

      {/* Separated Custody Balances Summary (Retail Cash vs Lubes Cash vs Petty Cash vs Digital vs Credit) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <ColorfulStatCard
          label="Retail Cash Drawer"
          value={formatINR(consolidated.custody.cashDrawerExpected)}
          icon={Banknote}
          tone="emerald"
          subtext="Retail cash − Drawer expenses"
        />
        <ColorfulStatCard
          label="Petty Cash Float (Separate)"
          value={formatINR(consolidated.pettyCashLedger.closingBalance)}
          icon={Coins}
          tone="amber"
          subtext={
            <span className="font-num">
              Open {formatINR(consolidated.pettyCashLedger.openingFloat)}
              {consolidated.pettyCashLedger.approvedReplenishments > 0 ? ` +${formatINR(consolidated.pettyCashLedger.approvedReplenishments)}` : ''}
              {consolidated.pettyCashLedger.approvedReturnsToDrawer > 0 ? ` −${formatINR(consolidated.pettyCashLedger.approvedReturnsToDrawer)}` : ''}
            </span>
          }
        />
        <ColorfulStatCard
          label="Lubricants Cash (Separate)"
          value={formatINR(consolidated.custody.lubricantsCashSeparate)}
          icon={Droplets}
          tone="cyan"
          subtext="Never merged into Retail cash"
        />
        <ColorfulStatCard
          label="UPI / Card POS"
          value={formatINR(consolidated.collections.digitalTotal)}
          icon={Smartphone}
          tone="indigo"
          subtext={
            <span className="font-num">
              UPI {formatINR(consolidated.collections.paytmUpiTotal)} · POS {formatINR(consolidated.collections.cardTotal)}
            </span>
          }
        />
        <ColorfulStatCard
          label="Credit Issued / Collected"
          value={formatINR(consolidated.collections.creditReceivablesTotal)}
          icon={CreditCard}
          tone="violet"
          subtext={
            <span className="text-emerald-700 dark:text-emerald-400 font-num">
              Collected: {formatINR(consolidated.creditCollectionsReceived)}
            </span>
          }
        />
      </div>

      {/* Daily Financial Flow Visual Chart */}
      <ChartCard
        title="Daily Financial Overview & Cash Reconciliation"
        subtitle={`Approved revenue, inflows, deductions, and physical cash comparison for ${formatDateDDMMYYYY(businessDate)}`}
        icon={BarChart3}
        tone="blue"
        empty={dailyFinancialChartData.length === 0}
        emptyMessage="Approve nozzle sales, collections, or denomination counts to view the daily financial bar chart."
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={dailyFinancialChartData} margin={{ top: 10, right: 12, left: 4, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
            <Tooltip formatter={(val) => [formatINR(Number(val ?? 0)), 'Amount']} />
            <Bar dataKey="amount" radius={[6, 6, 0, 0]} maxBarSize={46}>
              {dailyFinancialChartData.map((row) => (
                <Cell key={row.label} fill={row.color} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      {/* Petty Cash Movement & Replenishment Panel (Correction 15) */}
      {canManagePettyCash && !isClosedOrVerified && (
        <div className="bg-amber-50/60 border border-amber-200 rounded-lg p-4 flex flex-wrap items-end gap-3 text-xs">
          <div className="flex-1 min-w-[160px]">
            <label className="block font-semibold text-amber-950 mb-1">Petty Cash Movement</label>
            <select
              value={pettyMoveType}
              onChange={(e) => setPettyMoveType(e.target.value as PettyCashMovement['movementType'])}
              className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded text-xs"
            >
              <option value="replenishment">Replenishment (+ Float)</option>
              <option value="return_to_drawer">Return to Drawer (− Float)</option>
              <option value="opening_float">Opening Float Set (+ Float)</option>
            </select>
          </div>
          <div className="w-32">
            <label className="block font-semibold text-amber-950 mb-1">Amount (₹)</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={pettyMoveAmount}
              onChange={(e) => setPettyMoveAmount(e.target.value)}
              placeholder="e.g. 2000"
              className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded font-num text-xs"
            />
          </div>
          <div className="flex-[2] min-w-[200px]">
            <label className="block font-semibold text-amber-950 mb-1">Reason / Voucher Ref</label>
            <input
              type="text"
              value={pettyMoveReason}
              onChange={(e) => setPettyMoveReason(e.target.value)}
              placeholder="e.g. Owner replenished petty float from bank"
              className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded text-xs"
            />
          </div>
          <button
            type="button"
            disabled={savingPettyMove}
            onClick={() => void handleSavePettyMove()}
            className="px-3.5 py-1.5 bg-amber-800 text-white font-semibold rounded hover:bg-amber-900 disabled:opacity-50"
          >
            {savingPettyMove ? 'Recording…' : 'Record Movement'}
          </button>
        </div>
      )}

      {/* 4 Authoritative Statement Sections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center gap-2.5">
            <IconBadge icon={Fuel} tone="amber" size="sm" />
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">1. Fuel Sales (Nozzle Meter Totals)</h3>
          </div>
          <div className="p-5">
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600 dark:text-slate-400">MS (Petrol) — <span className="font-num">{formatIndianNumber(consolidated.retail.msLitres, 2)} L</span></dt>
                <dd className="font-num font-semibold text-slate-900 dark:text-slate-100">{formatINR(consolidated.retail.msAmount)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600 dark:text-slate-400">HSD (Diesel) — <span className="font-num">{formatIndianNumber(consolidated.retail.hsdLitres, 2)} L</span></dt>
                <dd className="font-num font-semibold text-slate-900 dark:text-slate-100">{formatINR(consolidated.retail.hsdAmount)}</dd>
              </div>
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-base">
                <dt className="font-semibold text-slate-900 dark:text-slate-100">Total Fuel Sales ({formatIndianNumber(consolidated.retail.totalLitres, 2)} L)</dt>
                <dd className="font-num font-bold text-slate-900 dark:text-slate-100">{formatINR(consolidated.retail.totalAmount)}</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center gap-2.5">
            <IconBadge icon={Wallet} tone="emerald" size="sm" />
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">2. Collections &amp; Credit Receivables</h3>
          </div>
          <div className="p-5">
            <dl className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600 dark:text-slate-400">Retail Cash Collections</dt>
                <dd className="font-num font-medium text-slate-900 dark:text-slate-100">{formatINR(consolidated.collections.cashTotal)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600 dark:text-slate-400">UPI / Digital Wallet Collections</dt>
                <dd className="font-num font-medium text-slate-900 dark:text-slate-100">{formatINR(consolidated.collections.paytmUpiTotal)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600 dark:text-slate-400">Card / POS Collections</dt>
                <dd className="font-num font-medium text-slate-900 dark:text-slate-100">{formatINR(consolidated.collections.cardTotal)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-amber-800 dark:text-amber-400 font-medium">Credit Sales (Receivables — Not Cash)</dt>
                <dd className="font-num font-semibold text-amber-800 dark:text-amber-400">{formatINR(consolidated.collections.creditReceivablesTotal)}</dd>
              </div>
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
                <dt className="text-slate-500 dark:text-slate-400">Fuel Sales − (Cash + Digital + Credit)</dt>
                <dd className="font-num font-semibold text-slate-800 dark:text-slate-200">{formatINR(consolidated.salesVsAccountedDifference)}</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center gap-2.5">
            <IconBadge icon={Receipt} tone="rose" size="sm" />
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">3. Operational Expenses (Custody-Separated)</h3>
          </div>
          <div className="p-5">
            <dl className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600 dark:text-slate-400">Paid from Cash Drawer</dt>
                <dd className="font-num font-medium text-slate-900 dark:text-slate-100">{formatINR(consolidated.expenses.cashExpenses)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-amber-800 dark:text-amber-400">Paid from Petty Cash Float (Separate)</dt>
                <dd className="font-num font-medium text-amber-800 dark:text-amber-400">{formatINR(consolidated.expenses.pettyCashExpenses)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600 dark:text-slate-400">Paid via Bank / Digital / Credit</dt>
                <dd className="font-num font-medium text-slate-900 dark:text-slate-100">
                  {formatINR(consolidated.expenses.bankExpenses + consolidated.expenses.digitalExpenses + consolidated.expenses.creditExpenses)}
                </dd>
              </div>
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-base">
                <dt className="font-semibold text-slate-900 dark:text-slate-100">Total Expenses</dt>
                <dd className="font-num font-bold text-slate-900 dark:text-slate-100">{formatINR(consolidated.expenses.totalExpenses)}</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center gap-2.5">
            <IconBadge icon={Scale} tone="sky" size="sm" />
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              4. Cash Reconciliation (Workbook E42 Formula &amp; Actual − Expected)
            </h3>
          </div>
          <div className="p-5">
            <dl className="space-y-2 text-sm">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <dt>+ Fuel Sales (MS + HSD)</dt>
                <dd className="font-num">{formatINR(consolidated.expectedCashFormulaBreakdown.fuelSales)}</dd>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600">
                <dt>+ Receipts (Other / Credit Cash Receipts)</dt>
                <dd className="font-num">{formatINR(consolidated.expectedCashFormulaBreakdown.receipts)}</dd>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600">
                <dt>− Digital Collections (UPI + Card/POS)</dt>
                <dd className="font-num">({formatINR(consolidated.expectedCashFormulaBreakdown.digitalCollections)})</dd>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600">
                <dt>− Advances (B32)</dt>
                <dd className="font-num">({formatINR(consolidated.expectedCashFormulaBreakdown.advances)})</dd>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600">
                <dt>− Credit Sales (B49)</dt>
                <dd className="font-num">({formatINR(consolidated.expectedCashFormulaBreakdown.creditSales)})</dd>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600">
                <dt>− Cash Drawer Expenses (E29)</dt>
                <dd className="font-num">({formatINR(consolidated.expectedCashFormulaBreakdown.cashExpenses)})</dd>
              </div>
              <div className="pt-2 border-t border-slate-200 flex items-center justify-between">
                <dt className="text-slate-800 font-medium">Expected Cash (E42)</dt>
                <dd className="font-num font-semibold text-slate-900">{formatINR(consolidated.expectedCashInHand)}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Actual Cash (Physical Denomination + Loose Coins)</dt>
                <dd className="font-num font-semibold text-slate-900">
                  {consolidated.hasDenominationRecord ? formatINR(consolidated.actualPhysicalCash) : 'Not Counted Yet'}
                </dd>
              </div>
              <div className="pt-2.5 border-t border-slate-200 flex items-center justify-between">
                <dt className="font-semibold text-slate-900 text-xs">{consolidated.cashDifferenceLabel}</dt>
                <dd
                  className={`font-num text-base font-bold ${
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

      {/* Preserved Verified Snapshot Notice (if previously verified & reopened) */}
      {existingClosing?.verifiedSnapshot && (
        <div className="p-3.5 rounded-md border border-indigo-200 bg-indigo-50 text-xs text-indigo-950 flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>Preserved Verified Snapshot (v{existingClosing.verifiedSnapshot.recordVersion}):</strong>{' '}
            Verified by {existingClosing.verifiedSnapshot.verifiedByName || existingClosing.verifiedSnapshot.verifiedBy} ·
            Expected {formatINR(existingClosing.verifiedSnapshot.expectedCash)} · Actual{' '}
            {formatINR(existingClosing.verifiedSnapshot.actualCash)} · Diff{' '}
            {formatINR(existingClosing.verifiedSnapshot.cashDifference)}
          </div>
          {Array.isArray(existingClosing.verifiedSnapshotHistory) && existingClosing.verifiedSnapshotHistory.length > 0 && (
            <span className="font-semibold">{existingClosing.verifiedSnapshotHistory.length} snapshot(s) archived</span>
          )}
        </div>
      )}

      {/* Daily Closing Controls — Strict Sequential Lifecycle (OPEN -> SUBMITTED -> CLOSED -> VERIFIED) */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">Business-Day Closure Sign-Off</h3>
            <p className="text-[11px] text-slate-500">
              Strict sequential workflow enforced on frontend, Cloud Function, and Firestore Rules: OPEN → SUBMITTED → CLOSED → VERIFIED.
            </p>
          </div>
          {existingClosing && (
            <span className="text-xs text-slate-500">
              Last Updated: {formatTimestampIST(existingClosing.updatedAt)} (v{existingClosing.recordVersion ?? 1})
            </span>
          )}
        </div>
        <textarea
          rows={2}
          disabled={isClosedOrVerified}
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          placeholder="Record cash deposit reference, variance explanation, or supervisor sign-off remarks"
          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
        />
        {!isClosedOrVerified && (
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            {consolidated.closingStatus === 'open' && (
              <>
                <button
                  type="button"
                  onClick={() => void handleSaveClosing('open')}
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Save Open
                </button>
                {canSubmit && (
                  <button
                    type="button"
                    onClick={() => setConfirmTargetStatus('submitted')}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-700 rounded-md hover:bg-sky-800"
                  >
                    <Send className="w-3.5 h-3.5" /> Submit Business Day
                  </button>
                )}
              </>
            )}
            {consolidated.closingStatus === 'submitted' && (
              <>
                {canClose && (
                  <button
                    type="button"
                    onClick={() => setConfirmTargetStatus('open')}
                    disabled={saving}
                    className="px-4 py-2 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-300 rounded-md hover:bg-amber-100"
                  >
                    Return to Open
                  </button>
                )}
                {canClose && (
                  <button
                    type="button"
                    onClick={() => setConfirmTargetStatus('closed')}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" /> Close Business Day
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Saved Daily Closings History */}
      {(() => {
        const cq = closingsSearch.trim().toLowerCase();
        const filteredClosings = closings.filter((c) => {
          if (closingsStatusFilter !== 'all' && c.status !== closingsStatusFilter) return false;
          if (!cq) return true;
          return (
            c.businessDate.toLowerCase().includes(cq) ||
            formatDateDDMMYYYY(c.businessDate).toLowerCase().includes(cq) ||
            (c.remarks || '').toLowerCase().includes(cq)
          );
        });
        return (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <IconBadge icon={History} tone="indigo" size="sm" />
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Saved Daily Closings History ({filteredClosings.length} / {closings.length})
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={closingsSearch}
                  onChange={(e) => setClosingsSearch(e.target.value)}
                  placeholder="Filter date or remarks..."
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-44"
                />
                <select
                  value={closingsStatusFilter}
                  onChange={(e) => setClosingsStatusFilter(e.target.value)}
                  className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="all">All Statuses</option>
                  <option value="open">Open</option>
                  <option value="submitted">Submitted</option>
                  <option value="closed">Closed</option>
                  <option value="verified">Verified</option>
                </select>
                {(closingsSearch || closingsStatusFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setClosingsSearch('');
                      setClosingsStatusFilter('all');
                    }}
                    className="px-2 py-1 text-xs text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[780px] text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Business Date</th>
                    <th className="py-2.5 px-3 text-right">Fuel Sales</th>
                    <th className="py-2.5 px-3 text-right">Cash + Digital</th>
                    <th className="py-2.5 px-3 text-right">Credit</th>
                    <th className="py-2.5 px-3 text-right">Expenses</th>
                    <th className="py-2.5 px-3 text-right">Cash Diff</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-4 text-right">Open</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredClosings.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-500">
                        No closing records match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredClosings.slice(0, 60).map((c) => (
                      <tr key={c.id} className={c.businessDate === businessDate ? 'bg-slate-50' : 'hover:bg-slate-50/70'}>
                        <td className="py-2 px-4 font-num font-medium text-slate-900">{formatDateDDMMYYYY(c.businessDate)}</td>
                        <td className="py-2 px-3 text-right font-num">{formatINR(c.totalFuelSales)}</td>
                        <td className="py-2 px-3 text-right font-num">{formatINR(c.cashCollections + c.digitalCollections)}</td>
                        <td className="py-2 px-3 text-right font-num">{formatINR(c.creditSales)}</td>
                        <td className="py-2 px-3 text-right font-num">{formatINR(c.totalExpenses)}</td>
                        <td className={`py-2 px-3 text-right font-num font-semibold ${Math.abs(c.cashDifference) < 0.01 ? 'text-emerald-700' : 'text-red-700'}`}>
                          {formatINR(c.cashDifference)}
                        </td>
                        <td className="py-2 px-3 font-semibold">{c.status.toUpperCase()}</td>
                        <td className="py-2 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => onSelectBusinessDate(c.businessDate)}
                            className="underline text-slate-700 hover:text-slate-900"
                          >
                            Open Date
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* Reopen Modal */}
      {reopenModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Reopen Closed/Verified Business Day</h3>
            <p className="text-xs text-slate-600">
              Reopening {formatDateDDMMYYYY(businessDate)} requires Owner/Admin/Super Admin authorization and a mandatory audit reason (min 5 chars).
            </p>
            <textarea
              rows={3}
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Mandatory reason for reopening business day..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReopenModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || reopenReason.trim().length < 5}
                onClick={() => void handleSaveClosing('open', reopenReason.trim())}
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 rounded-md disabled:opacity-50"
              >
                Confirm Reopen
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmTargetStatus !== null}
        title={`Transition Business Day to ${confirmTargetStatus?.toUpperCase()}?`}
        description={`Save consolidated statement for ${formatDateDDMMYYYY(businessDate)} (Fuel Sales: ${formatINR(consolidated.retail.totalAmount)}, ${consolidated.cashDifferenceLabel}: ${formatINR(consolidated.cashDifference)}) as ${confirmTargetStatus?.toUpperCase()}?`}
        confirmLabel={`Mark ${confirmTargetStatus?.toUpperCase()}`}
        busy={saving}
        onCancel={() => setConfirmTargetStatus(null)}
        onConfirm={() => {
          if (confirmTargetStatus) void handleSaveClosing(confirmTargetStatus);
        }}
      />
    </div>
  );
};
