import React, { useMemo } from 'react';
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
import { ArrowRight, BookOpen, Database, Fuel, Receipt, Wallet } from 'lucide-react';
import type {
  AdminTabVisibilityMap,
  AppScreenId,
  CashDenomination,
  CollectionEntry,
  CreditCustomer,
  CreditLedgerEntry,
  DailyClosing,
  ExpenseEntry,
  FuelTank,
  ModuleConfig,
  Nozzle,
  RetailNozzleReading,
  RetailTransaction,
  RoleModuleAccessMap,
  StockAdjustment,
  TankDip,
  TankerReceipt,
  UserRole,
} from '../types/models';
import {
  buildDailySummary,
  calculateCustomerBalancesFromLedger,
  calculateTankBookAndVariance,
  canAccessScreen,
  DEFAULT_PETTY_CASH_FLOAT,
  isApprovedFinancialReading,
  isStationModuleEnabled,
} from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR, formatIndianNumber, roundTo } from '../utils/formatting';

interface DashboardScreenProps {
  businessDate: string;
  modules: ModuleConfig;
  effectiveRole?: UserRole;
  roleModuleAccess?: RoleModuleAccessMap;
  adminTabVisibility?: AdminTabVisibilityMap;
  pettyCashFloat?: number;
  tanks?: FuelTank[];
  nozzles?: Nozzle[];
  creditCustomers?: CreditCustomer[];
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  tankerReceipts?: TankerReceipt[];
  tankDips?: TankDip[];
  stockAdjustments?: StockAdjustment[];
  collections: CollectionEntry[];
  creditLedger?: CreditLedgerEntry[];
  expenses: ExpenseEntry[];
  denominations: CashDenomination[];
  closings: DailyClosing[];
  onNavigate: (screen: AppScreenId) => void;
}

const MODE_COLORS = ['#0f172a', '#0284c7', '#059669', '#d97706', '#64748b'];

export const DashboardScreen: React.FC<DashboardScreenProps> = ({
  businessDate,
  modules,
  effectiveRole,
  roleModuleAccess,
  adminTabVisibility,
  pettyCashFloat = DEFAULT_PETTY_CASH_FLOAT,
  tanks = [],
  nozzles = [],
  creditCustomers = [],
  transactions,
  readings,
  tankerReceipts = [],
  tankDips = [],
  stockAdjustments = [],
  collections,
  creditLedger = [],
  expenses,
  denominations,
  closings,
  onNavigate,
}) => {
  const isModuleVisible = (key: keyof ModuleConfig): boolean => {
    if (!isStationModuleEnabled(modules, key)) return false;
    if (!effectiveRole) return true;
    return canAccessScreen(effectiveRole, key, roleModuleAccess, adminTabVisibility, modules);
  };

  const retailVisible = isModuleVisible('retail');
  const tankStockVisible = isModuleVisible('tankStock');
  const collectionsVisible = isModuleVisible('collections');
  const creditLedgerVisible = isModuleVisible('creditLedger');
  const expensesVisible = isModuleVisible('expenses');
  const dailySummaryVisible = isModuleVisible('dailySummary');

  const daySummary = useMemo(() => {
    return buildDailySummary({
      businessDate,
      transactions: transactions.filter((t) => t.businessDate === businessDate),
      readings: readings.filter((r) => r.businessDate === businessDate),
      collections: collections.filter((c) => c.businessDate === businessDate),
      creditLedger: creditLedger.filter((c) => c.businessDate === businessDate),
      expenses: expenses.filter((e) => e.businessDate === businessDate),
      denomination: denominations.find((d) => d.businessDate === businessDate) ?? null,
      closing: closings.find((c) => c.businessDate === businessDate) ?? null,
      pettyCashFloat,
    });
  }, [businessDate, transactions, readings, collections, creditLedger, expenses, denominations, closings, pettyCashFloat]);

  const tankBookOverview = useMemo(() => {
    const activeTanks = tanks.filter((t) => t.active !== false);
    let msBook = 0;
    let hsdBook = 0;
    let dipLoggedToday = false;
    for (const tank of activeTanks) {
      const calc = calculateTankBookAndVariance({
        tank,
        businessDate,
        tankerReceipts,
        readings,
        stockAdjustments,
        tankDips,
        nozzles,
        allProductTanks: activeTanks,
      });
      if (tank.productCode === 'MS') msBook = roundTo(msBook + calc.closingBookStock, 2);
      else hsdBook = roundTo(hsdBook + calc.closingBookStock, 2);
      if (calc.physicalDipLitres !== null) dipLoggedToday = true;
    }
    return { activeCount: activeTanks.length, msBook, hsdBook, dipLoggedToday };
  }, [tanks, nozzles, tankerReceipts, readings, stockAdjustments, tankDips, businessDate]);

  const creditOverview = useMemo(() => {
    const balances = calculateCustomerBalancesFromLedger(creditCustomers, creditLedger, businessDate);
    const totalOutstanding = roundTo(
      balances.reduce((acc, b) => acc + Math.max(0, b.outstandingBalance), 0),
      2
    );
    const activeWithBalance = balances.filter((b) => b.outstandingBalance > 0.01).length;
    return { totalOutstanding, activeWithBalance, totalCustomers: balances.length };
  }, [creditCustomers, creditLedger, businessDate]);

  // Chart 1: MS vs HSD for selected date
  const msVsHsdData = useMemo(
    () => [
      {
        fuel: 'MS (Petrol)',
        amount: daySummary.retail.msAmount,
        litres: daySummary.retail.msLitres,
      },
      {
        fuel: 'HSD (Diesel)',
        amount: daySummary.retail.hsdAmount,
        litres: daySummary.retail.hsdLitres,
      },
    ],
    [daySummary.retail]
  );

  // Chart 2: Payment-mode breakdown for selected date
  const paymentChartData = useMemo(() => {
    return daySummary.collections.byMode
      .filter((m) => m.totalAmount > 0)
      .map((m) => ({
        name: m.paymentModeName,
        value: m.totalAmount,
        category: m.modeCategory,
      }));
  }, [daySummary.collections.byMode]);

  // Chart 3: Recent daily sales trend from APPROVED Firestore readings only (excludes drafts/unapproved)
  const recentDailySales = useMemo(() => {
    const byDate = new Map<string, { date: string; ms: number; hsd: number; total: number }>();
    for (const r of readings) {
      if (!r.businessDate || !isApprovedFinancialReading(r)) continue;
      const existing = byDate.get(r.businessDate) ?? {
        date: r.businessDate,
        ms: 0,
        hsd: 0,
        total: 0,
      };
      if (r.productCode === 'MS') existing.ms = roundTo(existing.ms + r.salesAmount, 2);
      else existing.hsd = roundTo(existing.hsd + r.salesAmount, 2);
      existing.total = roundTo(existing.ms + existing.hsd, 2);
      byDate.set(r.businessDate, existing);
    }
    return Array.from(byDate.values())
      .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')))
      .slice(-10)
      .map((d) => ({
        label: formatDateDDMMYYYY(d.date).slice(0, 5),
        fullDate: formatDateDDMMYYYY(d.date),
        MS: d.ms,
        HSD: d.hsd,
        Total: d.total,
      }));
  }, [readings]);

  const hasDayData =
    daySummary.retail.totalAmount > 0 ||
    daySummary.collections.overallRecordedTotal > 0 ||
    daySummary.expenses.totalExpenses > 0;

  return (
    <div className="space-y-6">
      {/* Header Summary Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">
            Daily Operations Overview — {formatDateDDMMYYYY(businessDate)}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
            <span>
              Reconciliation:{' '}
              <strong
                className={
                  daySummary.reconciliationLabel === 'Matched'
                    ? 'text-emerald-700'
                    : daySummary.reconciliationLabel === 'Variance'
                    ? 'text-red-700'
                    : 'text-amber-700'
                }
              >
                {daySummary.reconciliationLabel}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Closing Status: <strong className="text-slate-900">{daySummary.closingStatus.toUpperCase()}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Shifts Saved: <strong className="font-num text-slate-900">{daySummary.shiftCount}</strong>
            </span>
            {daySummary.provisional.hasProvisionalRecords && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">
                  Pending Approval: {daySummary.provisional.unapprovedReadingCount} reading(s), {daySummary.provisional.unapprovedExpenseCount} expense(s) (excluded from official totals)
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {retailVisible && (
            <button
              type="button"
              onClick={() => onNavigate('retail')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Fuel className="w-3.5 h-3.5" aria-hidden="true" />
              Enter Nozzle Readings
            </button>
          )}
          {collectionsVisible && (
            <button
              type="button"
              onClick={() => onNavigate('collections')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Wallet className="w-3.5 h-3.5" aria-hidden="true" />
              Collections
            </button>
          )}
          {dailySummaryVisible && (
            <button
              type="button"
              onClick={() => onNavigate('dailySummary')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Daily Summary
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Primary KPI Grid (Fuel Sales + Expenses — hidden fail-closed when backing module is disabled) */}
      {(retailVisible || expensesVisible) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {retailVisible && (
            <>
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-medium text-emerald-700">Total MS (Petrol) Sales</div>
                <div className="mt-1 font-num text-xl font-bold text-slate-900">
                  {formatINR(daySummary.retail.msAmount)}
                </div>
                <div className="mt-1 font-num text-xs text-slate-500">
                  {formatIndianNumber(daySummary.retail.msLitres, 2)} Litres
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-medium text-amber-700">Total HSD (Diesel) Sales</div>
                <div className="mt-1 font-num text-xl font-bold text-slate-900">
                  {formatINR(daySummary.retail.hsdAmount)}
                </div>
                <div className="mt-1 font-num text-xs text-slate-500">
                  {formatIndianNumber(daySummary.retail.hsdLitres, 2)} Litres
                </div>
              </div>

              <div className="bg-slate-900 text-white rounded-lg p-4">
                <div className="text-xs font-medium text-slate-300">Combined Fuel Sales</div>
                <div className="mt-1 font-num text-xl font-bold text-white">
                  {formatINR(daySummary.retail.totalAmount)}
                </div>
                <div className="mt-1 font-num text-xs text-amber-300">
                  {formatIndianNumber(daySummary.retail.totalLitres, 2)} Litres total
                </div>
              </div>
            </>
          )}

          {expensesVisible && (
            <div className="bg-white border border-slate-200 rounded-lg p-4" data-testid="dashboard-card-expenses">
              <div className="text-xs font-medium text-slate-500">Total Expenses</div>
              <div className="mt-1 font-num text-xl font-bold text-slate-900">
                {formatINR(daySummary.expenses.totalExpenses)}
              </div>
              <div className="mt-1 font-num text-xs text-slate-500">
                Cash Drawer: {formatINR(daySummary.expenses.cashExpenses)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Collections & Receivables Breakdown Strip */}
      {(collectionsVisible || creditLedgerVisible) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {collectionsVisible && (
            <>
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-medium text-slate-500">Cash Collections</div>
                <div className="mt-1 font-num text-lg font-bold text-slate-900">
                  {formatINR(daySummary.collections.cashTotal)}
                </div>
                <div className="mt-1 text-xs text-slate-500 font-num">
                  Expected: {formatINR(daySummary.expectedCashInHand)}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-medium text-slate-500">Paytm / UPI / Bank</div>
                <div className="mt-1 font-num text-lg font-bold text-slate-900">
                  {formatINR(daySummary.collections.paytmUpiTotal)}
                </div>
                <div className="mt-1 text-xs text-slate-500 font-num">
                  Pending Settlement: {formatINR(daySummary.collections.pendingBankSettlementTotal)}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-medium text-slate-500">Card / POS Collections</div>
                <div className="mt-1 font-num text-lg font-bold text-slate-900">
                  {formatINR(daySummary.collections.cardTotal)}
                </div>
                <div className="mt-1 text-xs text-slate-500">Terminal swipe settlements</div>
              </div>
            </>
          )}

          {creditLedgerVisible && (
            <div className="bg-white border border-slate-200 rounded-lg p-4" data-testid="dashboard-card-credit-sales">
              <div className="text-xs font-medium text-amber-700">Today&apos;s Credit Sales</div>
              <div className="mt-1 font-num text-lg font-bold text-slate-900">
                {formatINR(daySummary.collections.creditReceivablesTotal)}
              </div>
              <div className="mt-1 text-xs text-slate-500 font-num">
                Credit Receipts Today: {formatINR(daySummary.creditCollectionsReceived)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Fuel Stock & Customer Credit Operational Strip */}
      {(tankStockVisible || creditLedgerVisible) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {tankStockVisible && (
            <div
              className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3"
              data-testid="dashboard-card-tank-stock"
            >
              <div>
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                  <Database className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                  Fuel Stock Book Position ({tankBookOverview.activeCount} active tanks)
                </div>
                <div className="mt-1 font-num text-base font-bold text-slate-900">
                  MS: {formatIndianNumber(tankBookOverview.msBook, 2)} L &nbsp; HSD:{' '}
                  {formatIndianNumber(tankBookOverview.hsdBook, 2)} L
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {tankBookOverview.dipLoggedToday
                    ? `Physical dip logged for ${formatDateDDMMYYYY(businessDate)}.`
                    : 'No tank dip reading logged for this date yet.'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('tankStock')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
              >
                Tank Stock &amp; Dip
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {creditLedgerVisible && (
            <div
              className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3"
              data-testid="dashboard-card-credit-ledger"
            >
              <div>
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                  <BookOpen className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                  Total Outstanding Customer Credit
                </div>
                <div className="mt-1 font-num text-base font-bold text-slate-900">
                  {formatINR(creditOverview.totalOutstanding)}
                </div>
                <div className="mt-1 text-xs text-slate-500 font-num">
                  {creditOverview.activeWithBalance} active party(ies) with balance out of{' '}
                  {creditOverview.totalCustomers}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('creditLedger')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
              >
                Credit Ledger
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Charts Section */}
      {(retailVisible || collectionsVisible) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Chart 1: MS vs HSD Sales */}
          {retailVisible && (
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
              <div className="mb-4">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  MS vs HSD Sales ({formatDateDDMMYYYY(businessDate)})
                </h3>
                <p className="text-xs text-slate-500">Sales revenue comparison in INR</p>
              </div>
              {!hasDayData || daySummary.retail.totalAmount === 0 ? (
                <div className="h-60 flex flex-col items-center justify-center text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-md p-6">
                  <p>No nozzle sales saved for {formatDateDDMMYYYY(businessDate)}.</p>
                  <button
                    type="button"
                    onClick={() => onNavigate('retail')}
                    className="mt-3 text-xs font-medium text-slate-900 underline"
                  >
                    Log Retail MS &amp; HSD Entry
                  </button>
                </div>
              ) : (
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={msVsHsdData} margin={{ top: 8, right: 16, left: 10, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="fuel" tick={{ fontSize: 12, fill: '#475569' }} />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickFormatter={(v) => `₹${Math.round(Number(v) / 1000)}k`}
                      />
                      <Tooltip
                        formatter={(val) => [formatINR(Number(val ?? 0)), 'Sales Amount']}
                        contentStyle={{
                          borderRadius: '6px',
                          border: '1px solid #e2e8f0',
                          fontSize: '12px',
                        }}
                      />
                      <Bar dataKey="amount" radius={[4, 4, 0, 0]} maxBarSize={72}>
                        <Cell fill="#059669" />
                        <Cell fill="#d97706" />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          )}

          {/* Chart 2: Payment-Mode Breakdown */}
          {collectionsVisible && (
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
              <div className="mb-4">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Payment-Mode Breakdown ({formatDateDDMMYYYY(businessDate)})
                </h3>
                <p className="text-xs text-slate-500">Cash, digital collections, and credit receivables</p>
              </div>
              {paymentChartData.length === 0 ? (
                <div className="h-60 flex flex-col items-center justify-center text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-md p-6">
                  <p>No payment collections recorded for {formatDateDDMMYYYY(businessDate)}.</p>
                  <button
                    type="button"
                    onClick={() => onNavigate('collections')}
                    className="mt-3 text-xs font-medium text-slate-900 underline"
                  >
                    Record Daily Collections
                  </button>
                </div>
              ) : (
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={paymentChartData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={52}
                        outerRadius={84}
                        paddingAngle={2}
                      >
                        {paymentChartData.map((entry, idx) => (
                          <Cell key={entry.name} fill={MODE_COLORS[idx % MODE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(val) => formatINR(Number(val ?? 0))}
                        contentStyle={{
                          borderRadius: '6px',
                          border: '1px solid #e2e8f0',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          )}

          {/* Chart 3: Recent Daily Sales Trend */}
          {retailVisible && (
            <div className="lg:col-span-12 bg-white border border-slate-200 rounded-lg p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Recent Daily Fuel Sales Trend
                  </h3>
                  <p className="text-xs text-slate-500">
                    Up to last 10 operating dates with saved Firestore nozzle readings
                  </p>
                </div>
                {expensesVisible && (
                  <button
                    type="button"
                    onClick={() => onNavigate('expenses')}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    <Receipt className="w-3.5 h-3.5" aria-hidden="true" />
                    View Expenses
                  </button>
                )}
              </div>

              {recentDailySales.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-md p-6 text-center">
                  Save your first Retail MS &amp; HSD shift entry to populate the daily sales history chart.
                </div>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={recentDailySales} margin={{ top: 8, right: 16, left: 10, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#475569' }} />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickFormatter={(v) => `₹${Math.round(Number(v) / 1000)}k`}
                      />
                      <Tooltip
                        labelFormatter={(_, payload) => payload?.[0]?.payload?.fullDate || ''}
                        formatter={(val, name) => [formatINR(Number(val ?? 0)), `${String(name ?? '')} Sales`]}
                        contentStyle={{
                          borderRadius: '6px',
                          border: '1px solid #e2e8f0',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      <Bar dataKey="MS" stackId="fuel" fill="#059669" radius={[0, 0, 0, 0]} maxBarSize={44} />
                      <Bar dataKey="HSD" stackId="fuel" fill="#d97706" radius={[4, 4, 0, 0]} maxBarSize={44} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
