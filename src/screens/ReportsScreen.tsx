import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  FileText,
  Printer,
} from 'lucide-react';
import type {
  CashDenomination,
  CollectionEntry,
  DailyClosing,
  ExpenseEntry,
  MasterDataBundle,
  RetailNozzleReading,
  RetailTransaction,
} from '../types/models';
import { buildPeriodAuditReport } from '../utils/calculations';
import {
  exportToCSV,
  exportToExcel,
  exportToPDF,
  type ExportTablePayload,
} from '../utils/exportReports';
import {
  formatDateDDMMYYYY,
  formatINR,
  formatIndianNumber,
  formatTimestampIST,
  getMonthDateRange,
  getTodayISO,
} from '../utils/formatting';

type ReportTypeId =
  | 'daily_sales'
  | 'monthly_ms'
  | 'monthly_hsd'
  | 'combined_fuel'
  | 'day_wise_register'
  | 'nozzle_wise_register'
  | 'payment_mode_collections'
  | 'cash_denomination'
  | 'expense_register'
  | 'daily_closing_reconciliation'
  | 'monthly_summary';

const REPORT_CATALOG: Array<{ id: ReportTypeId; label: string }> = [
  { id: 'monthly_summary', label: '11. Monthly Summary Report' },
  { id: 'daily_sales', label: '1. Daily Sales Report' },
  { id: 'monthly_ms', label: '2. Monthly MS Sales Report' },
  { id: 'monthly_hsd', label: '3. Monthly HSD Sales Report' },
  { id: 'combined_fuel', label: '4. Combined Fuel Sales Report' },
  { id: 'day_wise_register', label: '5. Day-Wise Sales Register' },
  { id: 'nozzle_wise_register', label: '6. Nozzle-Wise Sales Register' },
  { id: 'payment_mode_collections', label: '7. Payment-Mode Collection Report' },
  { id: 'cash_denomination', label: '8. Cash Denomination Report' },
  { id: 'expense_register', label: '9. Expense Register' },
  { id: 'daily_closing_reconciliation', label: '10. Daily Closing & Reconciliation' },
];

type PeriodMode = 'date' | 'month' | 'year' | 'custom';

interface ReportsScreenProps {
  masterData: MasterDataBundle;
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  collections: CollectionEntry[];
  expenses: ExpenseEntry[];
  denominations: CashDenomination[];
  closings: DailyClosing[];
}

export const ReportsScreen: React.FC<ReportsScreenProps> = ({
  masterData,
  transactions,
  readings,
  collections,
  expenses,
  denominations,
  closings,
}) => {
  const today = getTodayISO();
  const [todayYear, todayMonth] = today.split('-').map(Number);

  const [reportType, setReportType] = useState<ReportTypeId>('monthly_summary');
  const [periodMode, setPeriodMode] = useState<PeriodMode>('month');
  const [singleDate, setSingleDate] = useState<string>(today);
  const [selectedMonth, setSelectedMonth] = useState<number>(todayMonth);
  const [selectedYear, setSelectedYear] = useState<number>(todayYear);
  const [customStart, setCustomStart] = useState<string>(`${todayYear}-${String(todayMonth).padStart(2, '0')}-01`);
  const [customEnd, setCustomEnd] = useState<string>(today);

  const { startDate, endDate } = useMemo(() => {
    if (periodMode === 'date') {
      return { startDate: singleDate, endDate: singleDate };
    }
    if (periodMode === 'month') {
      return getMonthDateRange(selectedYear, selectedMonth);
    }
    if (periodMode === 'year') {
      return { startDate: `${selectedYear}-01-01`, endDate: `${selectedYear}-12-31` };
    }
    return {
      startDate: customStart <= customEnd ? customStart : customEnd,
      endDate: customEnd >= customStart ? customEnd : customStart,
    };
  }, [periodMode, singleDate, selectedMonth, selectedYear, customStart, customEnd]);

  const auditReport = useMemo(() => {
    return buildPeriodAuditReport({
      startDate,
      endDate,
      transactions,
      readings,
      collections,
      expenses,
      denominations,
      closings,
    });
  }, [startDate, endDate, transactions, readings, collections, expenses, denominations, closings]);

  const periodReadings = useMemo(
    () =>
      readings
        .filter((r) => r.businessDate >= startDate && r.businessDate <= endDate)
        .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.nozzleNumber.localeCompare(b.nozzleNumber)),
    [readings, startDate, endDate]
  );

  const periodExpenses = useMemo(
    () =>
      expenses
        .filter((e) => e.businessDate >= startDate && e.businessDate <= endDate)
        .sort((a, b) => a.businessDate.localeCompare(b.businessDate)),
    [expenses, startDate, endDate]
  );

  const periodDenominations = useMemo(
    () =>
      denominations
        .filter((d) => d.businessDate >= startDate && d.businessDate <= endDate)
        .sort((a, b) => a.businessDate.localeCompare(b.businessDate)),
    [denominations, startDate, endDate]
  );

  const generatedTimestamp = useMemo(() => formatTimestampIST(new Date()), [reportType, startDate, endDate]);
  const stationName = masterData.station?.name || 'FuelVision 360 Station';
  const stationAddress = masterData.station?.address || '';
  const reportingPeriodLabel = `${formatDateDDMMYYYY(startDate)} to ${formatDateDDMMYYYY(endDate)}`;

  // Build table structure for the active report type (shared between UI table and Excel/PDF/CSV exports)
  const activeTable = useMemo((): {
    title: string;
    columns: string[];
    rows: Array<Array<string | number>>;
    summaryLines: Array<{ label: string; value: string }>;
    fileSlug: string;
  } => {
    const activeDays = auditReport.dayRows.filter((d) => d.completeness !== 'missing');
    const baseSummary = [
      { label: 'Reporting Period', value: reportingPeriodLabel },
      { label: 'Operating Days / Calendar Days', value: `${auditReport.operatingDays} / ${auditReport.totalCalendarDays}` },
      { label: 'Total MS Sales', value: `${formatIndianNumber(auditReport.totals.msLitres, 2)} L (${formatINR(auditReport.totals.msAmount)})` },
      { label: 'Total HSD Sales', value: `${formatIndianNumber(auditReport.totals.hsdLitres, 2)} L (${formatINR(auditReport.totals.hsdAmount)})` },
      { label: 'Combined Fuel Sales', value: `${formatIndianNumber(auditReport.totals.totalLitres, 2)} L (${formatINR(auditReport.totals.totalSales)})` },
      { label: 'Cash Collections', value: formatINR(auditReport.totals.cashCollections) },
      { label: 'Digital Collections', value: formatINR(auditReport.totals.digitalCollections) },
      { label: 'Credit Sales (Receivables)', value: formatINR(auditReport.totals.creditSales) },
      { label: 'Total Expenses', value: formatINR(auditReport.totals.totalExpenses) },
      { label: 'Net Cash Reconciliation Difference', value: formatINR(auditReport.totals.netCashDifference) },
    ];

    switch (reportType) {
      case 'daily_sales':
      case 'combined_fuel':
      case 'day_wise_register':
        return {
          title:
            reportType === 'daily_sales'
              ? 'Daily Sales Report'
              : reportType === 'combined_fuel'
              ? 'Combined Fuel Sales Report (MS & HSD)'
              : 'Day-Wise Sales Register',
          fileSlug: `${reportType}_${startDate}_to_${endDate}`,
          summaryLines: baseSummary,
          columns: [
            'Business Date',
            'MS Litres',
            'MS Amount (₹)',
            'HSD Litres',
            'HSD Amount (₹)',
            'Combined Litres',
            'Combined Sales (₹)',
            'Record Status',
          ],
          rows: auditReport.dayRows.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            formatIndianNumber(d.msLitres, 2),
            formatINR(d.msAmount, false),
            formatIndianNumber(d.hsdLitres, 2),
            formatINR(d.hsdAmount, false),
            formatIndianNumber(d.totalLitres, 2),
            formatINR(d.totalSales, false),
            d.completeness === 'missing'
              ? 'Missing'
              : d.completeness === 'incomplete'
              ? `Incomplete (${d.missingNotes.join('; ')})`
              : 'Complete',
          ]),
        };

      case 'monthly_ms':
        return {
          title: 'Monthly MS (Petrol) Sales Report',
          fileSlug: `monthly_ms_sales_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Reporting Period', value: reportingPeriodLabel },
            { label: 'Operating Days', value: String(auditReport.operatingDays) },
            { label: 'Total MS Litres', value: `${formatIndianNumber(auditReport.totals.msLitres, 2)} L` },
            { label: 'Total MS Amount', value: formatINR(auditReport.totals.msAmount) },
            { label: 'Average Daily MS Litres', value: `${formatIndianNumber(auditReport.averages.dailyMsLitres, 2)} L` },
          ],
          columns: ['Business Date', 'MS Net Litres', 'MS Sales Amount (₹)', 'Avg Realized Rate (₹/L)', 'Completeness'],
          rows: activeDays.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            formatIndianNumber(d.msLitres, 2),
            formatINR(d.msAmount, false),
            d.msLitres > 0 ? formatINR(d.msAmount / d.msLitres, false) : '0.00',
            d.completeness.toUpperCase(),
          ]),
        };

      case 'monthly_hsd':
        return {
          title: 'Monthly HSD (Diesel) Sales Report',
          fileSlug: `monthly_hsd_sales_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Reporting Period', value: reportingPeriodLabel },
            { label: 'Operating Days', value: String(auditReport.operatingDays) },
            { label: 'Total HSD Litres', value: `${formatIndianNumber(auditReport.totals.hsdLitres, 2)} L` },
            { label: 'Total HSD Amount', value: formatINR(auditReport.totals.hsdAmount) },
            { label: 'Average Daily HSD Litres', value: `${formatIndianNumber(auditReport.averages.dailyHsdLitres, 2)} L` },
          ],
          columns: ['Business Date', 'HSD Net Litres', 'HSD Sales Amount (₹)', 'Avg Realized Rate (₹/L)', 'Completeness'],
          rows: activeDays.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            formatIndianNumber(d.hsdLitres, 2),
            formatINR(d.hsdAmount, false),
            d.hsdLitres > 0 ? formatINR(d.hsdAmount / d.hsdLitres, false) : '0.00',
            d.completeness.toUpperCase(),
          ]),
        };

      case 'nozzle_wise_register':
        return {
          title: 'Nozzle-Wise Sales Register',
          fileSlug: `nozzle_wise_register_${startDate}_to_${endDate}`,
          summaryLines: baseSummary.slice(0, 5),
          columns: [
            'Date',
            'Dispenser',
            'Nozzle',
            'Product',
            'Opening',
            'Closing',
            'Testing (L)',
            'Net Litres',
            'Rate (₹)',
            'Sales (₹)',
            'Status',
          ],
          rows: periodReadings.map((r) => [
            formatDateDDMMYYYY(r.businessDate),
            r.dispenserName,
            r.nozzleNumber,
            r.productCode,
            formatIndianNumber(r.openingReading, 2),
            formatIndianNumber(r.closingReading, 2),
            formatIndianNumber(r.testingQty, 2),
            formatIndianNumber(r.netLitres, 2),
            formatINR(r.sellingRate, false),
            formatINR(r.salesAmount, false),
            r.status.toUpperCase(),
          ]),
        };

      case 'payment_mode_collections':
        return {
          title: 'Payment-Mode-Wise Collection Report',
          fileSlug: `payment_mode_collections_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Reporting Period', value: reportingPeriodLabel },
            { label: 'Cash Received', value: formatINR(auditReport.totals.cashCollections) },
            { label: 'Digital Collections', value: formatINR(auditReport.totals.digitalCollections) },
            { label: 'Credit Receivables (Not Cash)', value: formatINR(auditReport.totals.creditSales) },
            { label: 'Overall Recorded Total', value: formatINR(auditReport.totals.totalCollections) },
          ],
          columns: [
            'Payment Mode',
            'Classification',
            'Transaction Count',
            'Bank Settled (₹)',
            'Pending Settlement (₹)',
            'Total Amount (₹)',
          ],
          rows: auditReport.collectionsByMode.map((m) => [
            m.paymentModeName,
            m.modeCategory === 'credit' ? 'Credit Receivable' : m.modeCategory.toUpperCase(),
            m.count,
            m.modeCategory === 'digital' ? formatINR(m.settledAmount, false) : '—',
            m.modeCategory === 'digital' ? formatINR(m.pendingSettlementAmount, false) : '—',
            formatINR(m.totalAmount, false),
          ]),
        };

      case 'cash_denomination':
        return {
          title: 'Cash Denomination Audit Report',
          fileSlug: `cash_denominations_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Reporting Period', value: reportingPeriodLabel },
            { label: 'Sheets Recorded', value: String(periodDenominations.length) },
            { label: 'Total Physical Cash Counted', value: formatINR(auditReport.totals.actualCash) },
            { label: 'Total Expected Cash', value: formatINR(auditReport.totals.expectedCash) },
            { label: 'Cumulative Cash Difference', value: formatINR(auditReport.totals.netCashDifference) },
          ],
          columns: [
            'Date',
            '₹500',
            '₹200',
            '₹100',
            '₹50',
            '₹20',
            '₹10',
            'Coins (₹5/2/1)',
            'Physical Total (₹)',
            'Expected (₹)',
            'Difference (₹)',
            'Status',
          ],
          rows: periodDenominations.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            d.counts.d500,
            d.counts.d200,
            d.counts.d100,
            d.counts.d50,
            d.counts.d20,
            d.counts.d10,
            `${d.counts.d5}/${d.counts.d2}/${d.counts.d1}`,
            formatINR(d.physicalCashTotal, false),
            formatINR(d.expectedCashSnapshot, false),
            formatINR(d.differenceSnapshot, false),
            d.status.toUpperCase(),
          ]),
        };

      case 'expense_register':
        return {
          title: 'Expense Register',
          fileSlug: `expense_register_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Reporting Period', value: reportingPeriodLabel },
            { label: 'Total Expense Vouchers', value: String(periodExpenses.length) },
            { label: 'Total Expenses', value: formatINR(auditReport.totals.totalExpenses) },
            { label: 'Average Daily Expense', value: formatINR(auditReport.averages.dailyExpenses) },
          ],
          columns: ['Date', 'Category', 'Description', 'Vendor / Recipient', 'Bill Ref', 'Mode', 'Amount (₹)'],
          rows: periodExpenses.map((e) => [
            formatDateDDMMYYYY(e.businessDate),
            e.categoryName,
            e.description,
            e.vendorName || '—',
            e.billNumber || '—',
            e.paymentModeName,
            formatINR(e.amount, false),
          ]),
        };

      case 'daily_closing_reconciliation':
      case 'monthly_summary':
      default:
        return {
          title:
            reportType === 'monthly_summary'
              ? 'Monthly Audit & Operations Summary Report'
              : 'Daily Closing & Reconciliation Report',
          fileSlug: `${reportType}_${startDate}_to_${endDate}`,
          summaryLines: [
            ...baseSummary,
            { label: 'Average Daily Sales (Operating Days)', value: formatINR(auditReport.averages.dailyTotalSales) },
            { label: 'Average Daily Expenses', value: formatINR(auditReport.averages.dailyExpenses) },
          ],
          columns: [
            'Date',
            'MS (₹)',
            'HSD (₹)',
            'Total Sales (₹)',
            'Cash (₹)',
            'Digital (₹)',
            'Credit (₹)',
            'Expenses (₹)',
            'Expected Cash (₹)',
            'Actual Cash (₹)',
            'Cash Diff (₹)',
            'Closing',
          ],
          rows: auditReport.dayRows.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            formatINR(d.msAmount, false),
            formatINR(d.hsdAmount, false),
            formatINR(d.totalSales, false),
            formatINR(d.cashCollections, false),
            formatINR(d.digitalCollections, false),
            formatINR(d.creditSales, false),
            formatINR(d.totalExpenses, false),
            formatINR(d.expectedCash, false),
            formatINR(d.actualCash, false),
            formatINR(d.cashDifference, false),
            d.completeness === 'missing' ? 'MISSING' : d.closingStatus.toUpperCase(),
          ]),
        };
    }
  }, [reportType, auditReport, periodReadings, periodExpenses, periodDenominations, startDate, endDate, reportingPeriodLabel]);

  const buildExportPayload = (): ExportTablePayload => ({
    title: activeTable.title,
    stationName,
    stationAddress,
    reportingPeriod: reportingPeriodLabel,
    generatedAt: generatedTimestamp,
    summaryLines: activeTable.summaryLines,
    columns: activeTable.columns,
    rows: activeTable.rows,
    footerNote:
      masterData.config?.reportFooterNote ||
      'Generated from saved FuelVision 360 Firestore daily records. Historical records are read-only during reporting.',
    fileBaseName: activeTable.fileSlug,
  });

  const yearOptions = [todayYear - 2, todayYear - 1, todayYear, todayYear + 1];
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  return (
    <div className="space-y-6">
      {/* Filter & Export Controls Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 no-print">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Accounts &amp; Audit Reports
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Reproducible daily, monthly, and custom-period reports generated directly from saved Firestore daily transactions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportToExcel(buildExportPayload())}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 transition-colors whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              Excel (.xlsx)
            </button>
            <button
              type="button"
              onClick={() => exportToPDF(buildExportPayload())}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              PDF
            </button>
            <button
              type="button"
              onClick={() => exportToCSV(buildExportPayload())}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              CSV
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              Print
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 pt-4 border-t border-slate-200">
          <div className="md:col-span-5">
            <label htmlFor="report-select" className="block text-xs font-medium text-slate-700 mb-1">
              Report Type (11 Standard Audit Reports)
            </label>
            <select
              id="report-select"
              value={reportType}
              onChange={(e) => setReportType(e.target.value as ReportTypeId)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
            >
              {REPORT_CATALOG.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <label htmlFor="period-mode" className="block text-xs font-medium text-slate-700 mb-1">
              Period Filter Mode
            </label>
            <select
              id="period-mode"
              value={periodMode}
              onChange={(e) => setPeriodMode(e.target.value as PeriodMode)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
            >
              <option value="month">Month &amp; Year</option>
              <option value="date">Single Business Date</option>
              <option value="year">Full Calendar Year</option>
              <option value="custom">Custom Date Range</option>
            </select>
          </div>

          <div className="md:col-span-4 flex items-end gap-2">
            {periodMode === 'date' && (
              <div className="w-full">
                <label htmlFor="rep-single-date" className="block text-xs font-medium text-slate-700 mb-1">
                  Business Date
                </label>
                <input
                  id="rep-single-date"
                  type="date"
                  value={singleDate}
                  onChange={(e) => e.target.value && setSingleDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
                />
              </div>
            )}

            {periodMode === 'month' && (
              <>
                <div className="flex-1">
                  <label htmlFor="rep-month" className="block text-xs font-medium text-slate-700 mb-1">
                    Month
                  </label>
                  <select
                    id="rep-month"
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                  >
                    {monthNames.map((m, idx) => (
                      <option key={m} value={idx + 1}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="w-28">
                  <label htmlFor="rep-year" className="block text-xs font-medium text-slate-700 mb-1">
                    Year
                  </label>
                  <select
                    id="rep-year"
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
                  >
                    {yearOptions.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {periodMode === 'year' && (
              <div className="w-full">
                <label htmlFor="rep-year-only" className="block text-xs font-medium text-slate-700 mb-1">
                  Year
                </label>
                <select
                  id="rep-year-only"
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {periodMode === 'custom' && (
              <>
                <div className="flex-1">
                  <label htmlFor="rep-start" className="block text-xs font-medium text-slate-700 mb-1">
                    From
                  </label>
                  <input
                    id="rep-start"
                    type="date"
                    value={customStart}
                    onChange={(e) => e.target.value && setCustomStart(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-num bg-white border border-slate-300 rounded-md"
                  />
                </div>
                <div className="flex-1">
                  <label htmlFor="rep-end" className="block text-xs font-medium text-slate-700 mb-1">
                    To
                  </label>
                  <input
                    id="rep-end"
                    type="date"
                    value={customEnd}
                    onChange={(e) => e.target.value && setCustomEnd(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-num bg-white border border-slate-300 rounded-md"
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Printable Audit Sheet */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {/* Audit Metadata Header */}
        <div className="p-6 border-b border-slate-200 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="font-display text-lg font-bold text-slate-900">{stationName}</div>
            {stationAddress && <div className="text-xs text-slate-500 mt-0.5">{stationAddress}</div>}
            <div className="mt-2 font-display text-base font-semibold text-slate-800">
              {activeTable.title}
            </div>
          </div>
          <div className="text-xs text-slate-600 space-y-1 text-left sm:text-right">
            <div>
              Reporting Period: <strong className="font-num text-slate-900">{reportingPeriodLabel}</strong>
            </div>
            <div>
              Operating Days: <strong className="font-num text-slate-900">{auditReport.operatingDays}</strong> of{' '}
              <span className="font-num">{auditReport.totalCalendarDays}</span> calendar days
            </div>
            <div>
              Generated: <span className="font-num text-slate-800">{generatedTimestamp}</span>
            </div>
          </div>
        </div>

        {/* Missing / Incomplete Daily Records Audit Alert */}
        {(auditReport.missingDates.length > 0 || auditReport.incompleteDates.length > 0) && (
          <div className="px-6 py-3.5 bg-amber-50 border-b border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <div className="space-y-1">
              <div className="font-semibold">Audit Completeness Notice</div>
              {auditReport.missingDates.length > 0 && (
                <div>
                  <strong>{auditReport.missingDates.length} missing day(s)</strong> with no saved records:{' '}
                  <span className="font-num">
                    {auditReport.missingDates.slice(0, 8).map(formatDateDDMMYYYY).join(', ')}
                    {auditReport.missingDates.length > 8 ? ` (+${auditReport.missingDates.length - 8} more)` : ''}
                  </span>
                </div>
              )}
              {auditReport.incompleteDates.length > 0 && (
                <div>
                  <strong>{auditReport.incompleteDates.length} incomplete day(s)</strong> (missing readings, collections, cash count, or unclosed):{' '}
                  <span className="font-num">
                    {auditReport.incompleteDates.slice(0, 8).map(formatDateDDMMYYYY).join(', ')}
                    {auditReport.incompleteDates.length > 8 ? ` (+${auditReport.incompleteDates.length - 8} more)` : ''}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Period Totals & Averages KPI Strip */}
        <div className="p-6 border-b border-slate-200 grid grid-cols-2 md:grid-cols-4 gap-4 bg-slate-50/50">
          <div>
            <div className="text-xs text-slate-500">MS Sales Total</div>
            <div className="font-num text-sm font-bold text-slate-900 mt-0.5">
              {formatINR(auditReport.totals.msAmount)}
            </div>
            <div className="font-num text-xs text-slate-500">
              {formatIndianNumber(auditReport.totals.msLitres, 2)} L · Avg {formatIndianNumber(auditReport.averages.dailyMsLitres, 1)} L/day
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">HSD Sales Total</div>
            <div className="font-num text-sm font-bold text-slate-900 mt-0.5">
              {formatINR(auditReport.totals.hsdAmount)}
            </div>
            <div className="font-num text-xs text-slate-500">
              {formatIndianNumber(auditReport.totals.hsdLitres, 2)} L · Avg {formatIndianNumber(auditReport.averages.dailyHsdLitres, 1)} L/day
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Combined Fuel Sales</div>
            <div className="font-num text-sm font-bold text-slate-900 mt-0.5">
              {formatINR(auditReport.totals.totalSales)}
            </div>
            <div className="font-num text-xs text-slate-500">
              Avg {formatINR(auditReport.averages.dailyTotalSales)} / operating day
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Expenses · Cash Diff</div>
            <div className="font-num text-sm font-bold text-slate-900 mt-0.5">
              {formatINR(auditReport.totals.totalExpenses)}
            </div>
            <div className="font-num text-xs text-slate-500">
              Cash Diff: {formatINR(auditReport.totals.netCashDifference)} · Credit: {formatINR(auditReport.totals.creditSales)}
            </div>
          </div>
        </div>

        {/* Report Data Table */}
        <div className="overflow-x-auto">
          {activeTable.rows.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No saved Firestore records found for the selected reporting period ({reportingPeriodLabel}).
            </div>
          ) : (
            <table className="w-full text-left border-collapse min-w-[760px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  {activeTable.columns.map((col, idx) => (
                    <th
                      key={col}
                      className={`py-2.5 px-3 ${idx === 0 ? 'pl-5' : ''} ${
                        col.includes('(₹)') || col.includes('Litres') || col.includes('Count') || col.startsWith('₹')
                          ? 'text-right'
                          : ''
                      }`}
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {activeTable.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-50/70">
                    {row.map((cell, cIdx) => {
                      const col = activeTable.columns[cIdx] || '';
                      const isNumeric =
                        col.includes('(₹)') ||
                        col.includes('Litres') ||
                        col.includes('Opening') ||
                        col.includes('Closing') ||
                        col.includes('Testing') ||
                        col.includes('Count') ||
                        col.startsWith('₹');
                      return (
                        <td
                          key={cIdx}
                          className={`py-2.5 px-3 ${cIdx === 0 ? 'pl-5 font-medium text-slate-900' : 'text-slate-700'} ${
                            isNumeric ? 'text-right font-num' : ''
                          } whitespace-nowrap`}
                        >
                          {cell}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            {masterData.config?.reportFooterNote ||
              'Generated from saved Firestore daily records. Historical records remain unaltered.'}
          </span>
          <span className="font-num">FuelVision 360 Audit Output</span>
        </div>
      </div>
    </div>
  );
};
