import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  FileText,
  Printer,
  ShieldAlert,
} from 'lucide-react';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import {
  evaluateReportExportEligibility,
  REPORT_APPROVAL_LABELS,
} from '../utils/exportReports';
import { ROLE_LABELS } from '../utils/calculations';
import { fetchAuditLogsWithMeta, logAuditEvent } from '../services/firestoreService';
import type {
  AuditLog,
  CashDenomination,
  CollectionEntry,
  CreditLedgerEntry,
  DailyClosing,
  ExpenseEntry,
  Lubricant2TMeterReading,
  LubricantTransaction,
  MasterDataBundle,
  ReportExportFormat,
  ReportTypeId,
  RetailNozzleReading,
  RetailTransaction,
  StockAdjustment,
  TankDip,
  TankerReceipt,
  UserProfile,
  UserRole,
} from '../types/models';
import {
  buildPeriodAuditReport,
  calculateCustomerBalancesFromLedger,
  calculateLubricantsSummary,
  isReportAllowedByStationModules,
} from '../utils/calculations';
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

type PeriodMode = 'date' | 'month' | 'year' | 'custom';

interface ReportsScreenProps {
  stationId: string;
  masterData: MasterDataBundle;
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  tankerReceipts: TankerReceipt[];
  tankDips: TankDip[];
  stockAdjustments: StockAdjustment[];
  collections: CollectionEntry[];
  creditLedger: CreditLedgerEntry[];
  expenses: ExpenseEntry[];
  denominations: CashDenomination[];
  closings: DailyClosing[];
  lubricantTransactions: LubricantTransaction[];
  lubricant2TReadings: Lubricant2TMeterReading[];
  pettyCashMovements?: import('../types/models').PettyCashMovement[];
  isIncomplete?: boolean;
  incompleteCollections?: string[];
  failedCollections?: string[];
  fetchErrors?: Record<string, string>;
  userProfile: UserProfile;
  effectiveRole: UserRole;
}

export const ReportsScreen: React.FC<ReportsScreenProps> = ({
  stationId,
  masterData,
  transactions,
  readings,
  tankerReceipts,
  tankDips,
  collections,
  creditLedger,
  expenses,
  denominations,
  closings,
  lubricantTransactions,
  lubricant2TReadings,
  pettyCashMovements,
  isIncomplete,
  incompleteCollections,
  failedCollections,
  fetchErrors,
  userProfile,
  effectiveRole,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('reports');
  const today = getTodayISO();
  const [todayYear, todayMonth] = today.split('-').map(Number);

  // Respect persisted 16-report configuration AND fail-closed hide reports whose backing module is disabled
  const stationModules = masterData.config?.modules;
  const visibleReports = useMemo(() => {
    return masterData.reportConfigurations.filter(
      (cfg) =>
        cfg.visible &&
        cfg.allowedRoles.includes(effectiveRole) &&
        isReportAllowedByStationModules(cfg.reportId, stationModules)
    );
  }, [masterData.reportConfigurations, effectiveRole, stationModules]);

  const [reportType, setReportType] = useState<ReportTypeId>(
    visibleReports[0]?.reportId || 'monthly_summary'
  );
  const [periodMode, setPeriodMode] = useState<PeriodMode>('month');
  const [singleDate, setSingleDate] = useState<string>(today);
  const [selectedMonth, setSelectedMonth] = useState<number>(todayMonth);
  const [selectedYear, setSelectedYear] = useState<number>(todayYear);
  const [customStart, setCustomStart] = useState<string>(
    `${todayYear}-${String(todayMonth).padStart(2, '0')}-01`
  );
  const [customEnd, setCustomEnd] = useState<string>(today);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditLogsIncomplete, setAuditLogsIncomplete] = useState<boolean>(false);
  const [auditLogsError, setAuditLogsError] = useState<string | null>(null);
  const [tableSearch, setTableSearch] = useState<string>('');

  useEffect(() => {
    if (visibleReports.length > 0 && !visibleReports.some((r) => r.reportId === reportType)) {
      setReportType(visibleReports[0].reportId);
    }
  }, [visibleReports, reportType]);

  const activeConfig = useMemo(
    () =>
      masterData.reportConfigurations.find((c) => c.reportId === reportType) ??
      masterData.reportConfigurations[0],
    [masterData.reportConfigurations, reportType]
  );

  const { startDate, endDate } = useMemo(() => {
    if (periodMode === 'date') return { startDate: singleDate, endDate: singleDate };
    if (periodMode === 'month') return getMonthDateRange(selectedYear, selectedMonth);
    if (periodMode === 'year') return { startDate: `${selectedYear}-01-01`, endDate: `${selectedYear}-12-31` };
    return {
      startDate: customStart <= customEnd ? customStart : customEnd,
      endDate: customEnd >= customStart ? customEnd : customStart,
    };
  }, [periodMode, singleDate, selectedMonth, selectedYear, customStart, customEnd]);

  useEffect(() => {
    if (reportType === 'audit_trail_exceptions') {
      setAuditLogsError(null);
      void fetchAuditLogsWithMeta(stationId, { startDate, endDate })
        .then((res) => {
          setAuditLogs(res.logs);
          setAuditLogsIncomplete(res.isIncomplete);
          setAuditLogsError(res.errorMessage || null);
        })
        .catch((err) => {
          setAuditLogs([]);
          setAuditLogsIncomplete(true);
          setAuditLogsError(err instanceof Error ? err.message : 'Failed to load audit logs.');
        });
    }
  }, [reportType, stationId, startDate, endDate]);

  const effectiveDatasetIncomplete = Boolean(
    isIncomplete || (reportType === 'audit_trail_exceptions' && auditLogsIncomplete)
  );

  const auditReport = useMemo(() => {
    return buildPeriodAuditReport({
      startDate,
      endDate,
      transactions,
      readings,
      collections,
      creditLedger,
      expenses,
      denominations,
      closings,
      tankDips,
      lubricantTransactions,
      lubricant2TReadings,
      pettyCashMovements,
      nonOperatingDates: masterData.config?.nonOperatingDates,
      approvedHistoricalExceptions: masterData.config?.approvedHistoricalExceptions,
    });
  }, [
    startDate,
    endDate,
    transactions,
    readings,
    collections,
    creditLedger,
    expenses,
    denominations,
    closings,
    tankDips,
    lubricantTransactions,
    lubricant2TReadings,
    pettyCashMovements,
    masterData.config?.nonOperatingDates,
    masterData.config?.approvedHistoricalExceptions,
  ]);

  const exportStatusByFormat = useMemo(() => {
    const out = {} as Record<ReportExportFormat, ReturnType<typeof evaluateReportExportEligibility>>;
    (['excel', 'pdf', 'csv', 'print'] as const).forEach((fmt) => {
      out[fmt] = evaluateReportExportEligibility({
        config: activeConfig,
        userRole: effectiveRole,
        format: fmt,
        hasDraftRecords: auditReport.hasDraftRecords,
        hasSubmittedUnapprovedRecords: auditReport.hasSubmittedUnapprovedRecords,
        hasOpenUnclosedDays: auditReport.hasOpenUnclosedDays,
        hasUnverifiedDays: auditReport.hasUnverifiedDays,
        hasUnresolvedVariances: auditReport.hasUnresolvedVariances,
      });
    });
    return out;
  }, [activeConfig, effectiveRole, auditReport]);

  const primaryEval = exportStatusByFormat[activeConfig.defaultExportFormat] || exportStatusByFormat.pdf;

  const periodReadings = useMemo(
    () =>
      readings
        .filter((r) => r.businessDate >= startDate && r.businessDate <= endDate)
        .sort(
          (a, b) =>
            String(a.businessDate ?? '').localeCompare(String(b.businessDate ?? '')) ||
            String(a.nozzleNumber ?? '').localeCompare(String(b.nozzleNumber ?? ''))
        ),
    [readings, startDate, endDate]
  );
  const periodExpenses = useMemo(
    () =>
      expenses
        .filter((e) => e.businessDate >= startDate && e.businessDate <= endDate)
        .sort((a, b) => String(a.businessDate ?? '').localeCompare(String(b.businessDate ?? ''))),
    [expenses, startDate, endDate]
  );
  const periodDenominations = useMemo(
    () =>
      denominations
        .filter((d) => d.businessDate >= startDate && d.businessDate <= endDate)
        .sort((a, b) => String(a.businessDate ?? '').localeCompare(String(b.businessDate ?? ''))),
    [denominations, startDate, endDate]
  );
  const periodDips = useMemo(
    () =>
      tankDips
        .filter((d) => d.businessDate >= startDate && d.businessDate <= endDate)
        .sort((a, b) => String(a.businessDate ?? '').localeCompare(String(b.businessDate ?? ''))),
    [tankDips, startDate, endDate]
  );
  const periodReceipts = useMemo(
    () =>
      tankerReceipts
        .filter((r) => r.businessDate >= startDate && r.businessDate <= endDate)
        .sort((a, b) => String(a.businessDate ?? '').localeCompare(String(b.businessDate ?? ''))),
    [tankerReceipts, startDate, endDate]
  );
  const customerBalances = useMemo(
    () => calculateCustomerBalancesFromLedger(masterData.creditCustomers, creditLedger, endDate),
    [masterData.creditCustomers, creditLedger, endDate]
  );
  const lubesSummary = useMemo(
    () =>
      calculateLubricantsSummary({
        products: masterData.lubricantProducts,
        transactions: lubricantTransactions,
        twoTReadings: lubricant2TReadings,
        startDate,
        endDate,
        stationId,
      }),
    [masterData.lubricantProducts, lubricantTransactions, lubricant2TReadings, startDate, endDate, stationId]
  );

  const generatedTimestamp = useMemo(() => formatTimestampIST(new Date()), [reportType, startDate, endDate]);
  const stationName = masterData.station?.name || 'DURAI ENERGY FUELS';
  const stationAddress = masterData.station?.address || '';
  const reportingPeriodLabel = `${formatDateDDMMYYYY(startDate)} to ${formatDateDDMMYYYY(endDate)}`;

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
      {
        label: 'Operating Days (Complete / Operating / Calendar)',
        value: `${auditReport.completeOperatingDays} / ${auditReport.operatingDays} / ${auditReport.totalCalendarDays}`,
      },
      { label: 'Total MS Sales', value: `${formatIndianNumber(auditReport.totals.msLitres, 2)} L (${formatINR(auditReport.totals.msAmount)})` },
      { label: 'Total HSD Sales', value: `${formatIndianNumber(auditReport.totals.hsdLitres, 2)} L (${formatINR(auditReport.totals.hsdAmount)})` },
      { label: 'Combined Fuel Sales', value: `${formatIndianNumber(auditReport.totals.totalLitres, 2)} L (${formatINR(auditReport.totals.totalSales)})` },
      { label: 'Retail Cash Collections', value: formatINR(auditReport.totals.cashCollections) },
      { label: 'UPI / Digital & Card POS', value: `${formatINR(auditReport.totals.upiCollections)} UPI / ${formatINR(auditReport.totals.cardPosCollections)} Card` },
      { label: 'Credit Receivables', value: formatINR(auditReport.totals.creditSales) },
      { label: 'Lubricants Cash (Separate)', value: formatINR(auditReport.totals.lubricantsCash) },
      { label: 'Total Expenses', value: formatINR(auditReport.totals.totalExpenses) },
      { label: 'Net Cash Reconciliation Difference', value: formatINR(auditReport.totals.netCashDifference) },
    ];

    switch (reportType) {
      case 'daily_sales':
      case 'combined_fuel':
      case 'day_wise_register':
        return {
          title: activeConfig.reportName,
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
            'Closing / Completeness',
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
              ? `${d.closingStatus.toUpperCase()} — ${d.missingNotes.join('; ')}`
              : `${d.closingStatus.toUpperCase()} (Complete)`,
          ]),
        };

      case 'monthly_ms':
        return {
          title: activeConfig.reportName,
          fileSlug: `monthly_ms_sales_${startDate}_to_${endDate}`,
          summaryLines: baseSummary.slice(0, 4),
          columns: ['Business Date', 'MS Net Litres', 'MS Sales Amount (₹)', 'Avg Realized Rate (₹/L)', 'Closing', 'Completeness'],
          rows: activeDays.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            formatIndianNumber(d.msLitres, 2),
            formatINR(d.msAmount, false),
            d.msLitres > 0 ? formatINR(d.msAmount / d.msLitres, false) : '0.00',
            d.closingStatus.toUpperCase(),
            d.completeness.toUpperCase(),
          ]),
        };

      case 'monthly_hsd':
        return {
          title: activeConfig.reportName,
          fileSlug: `monthly_hsd_sales_${startDate}_to_${endDate}`,
          summaryLines: [baseSummary[0], baseSummary[1], baseSummary[3]],
          columns: ['Business Date', 'HSD Net Litres', 'HSD Sales Amount (₹)', 'Avg Realized Rate (₹/L)', 'Closing', 'Completeness'],
          rows: activeDays.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            formatIndianNumber(d.hsdLitres, 2),
            formatINR(d.hsdAmount, false),
            d.hsdLitres > 0 ? formatINR(d.hsdAmount / d.hsdLitres, false) : '0.00',
            d.closingStatus.toUpperCase(),
            d.completeness.toUpperCase(),
          ]),
        };

      case 'nozzle_wise_register':
        return {
          title: activeConfig.reportName,
          fileSlug: `nozzle_wise_register_${startDate}_to_${endDate}`,
          summaryLines: baseSummary.slice(0, 5),
          columns: ['Date', 'Dispenser', 'Nozzle', 'Product', 'Opening', 'Closing', 'Testing (L)', 'Net Litres', 'Rate (₹)', 'Sales (₹)', 'Status / Lock'],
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
            `${r.status.toUpperCase()}${r.locked ? ' [LOCKED]' : ''}`,
          ]),
        };

      case 'payment_mode_collections':
        return {
          title: activeConfig.reportName,
          fileSlug: `payment_mode_collections_${startDate}_to_${endDate}`,
          summaryLines: baseSummary.slice(5, 9),
          columns: ['Payment Mode', 'Channel', 'Count', 'Bank Settled (₹)', 'Pending (₹)', 'Total Amount (₹)'],
          rows: auditReport.collectionsByMode.map((m) => [
            m.paymentModeName,
            m.channel.toUpperCase(),
            m.count,
            m.modeCategory === 'digital' ? formatINR(m.settledAmount, false) : '—',
            m.modeCategory === 'digital' ? formatINR(m.pendingSettlementAmount + m.submittedSettlementAmount, false) : '—',
            formatINR(m.totalAmount, false),
          ]),
        };

      case 'cash_denomination':
        return {
          title: activeConfig.reportName,
          fileSlug: `cash_denominations_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Reporting Period', value: reportingPeriodLabel },
            { label: 'Total Physical Drawer Cash', value: formatINR(auditReport.totals.actualCash) },
            { label: 'Total Expected Drawer Cash', value: formatINR(auditReport.totals.expectedCash) },
            { label: 'Cumulative Cash Difference', value: formatINR(auditReport.totals.netCashDifference) },
          ],
          columns: ['Date', '₹500', '₹200', '₹100', '₹50', '₹20', '₹10', 'Coins', 'Physical (₹)', 'Expected (₹)', 'Diff (₹)', 'Status / Lock'],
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
            `${d.status.toUpperCase()}${d.locked ? ' [LOCKED]' : ''}`,
          ]),
        };

      case 'expense_register':
        return {
          title: activeConfig.reportName,
          fileSlug: `expense_register_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Reporting Period', value: reportingPeriodLabel },
            { label: 'Total Expenses', value: formatINR(auditReport.totals.totalExpenses) },
          ],
          columns: ['Date', 'Category', 'Description', 'Custody Source', 'Bill Ref', 'Amount (₹)', 'Status'],
          rows: periodExpenses.map((e) => [
            formatDateDDMMYYYY(e.businessDate),
            e.categoryName,
            e.description,
            (e.custodySource || 'cash_drawer').toUpperCase(),
            e.billNumber || '—',
            formatINR(e.amount, false),
            e.status.toUpperCase(),
          ]),
        };

      case 'tank_stock_dip_reconciliation':
        return {
          title: activeConfig.reportName,
          fileSlug: `tank_stock_dip_${startDate}_to_${endDate}`,
          summaryLines: [{ label: 'Tank Dips Recorded', value: String(periodDips.length) }],
          columns: ['Date', 'Tank', 'Product', 'Opening Book', '+ Receipts', '− Meter Sales', 'Closing Book', 'Physical Dip', 'Variance (L)', 'Status'],
          rows: periodDips.map((d) => [
            formatDateDDMMYYYY(d.businessDate),
            d.tankName,
            d.productCode,
            formatIndianNumber(d.openingBookStock, 2),
            formatIndianNumber(d.tankerReceiptsLitres, 2),
            formatIndianNumber(d.meterSalesLitres, 2),
            formatIndianNumber(d.closingBookStock, 2),
            formatIndianNumber(d.physicalDipLitres, 2),
            formatIndianNumber(d.stockVarianceLitres, 2),
            `${d.status.toUpperCase()}${d.locked ? ' [LOCKED]' : ''}`,
          ]),
        };

      case 'tanker_receipt_register':
        return {
          title: activeConfig.reportName,
          fileSlug: `tanker_receipts_${startDate}_to_${endDate}`,
          summaryLines: [{ label: 'Receipts in Period', value: String(periodReceipts.length) }],
          columns: ['Date', 'Invoice Ref', 'Tank', 'Product', 'Quantity (L)', 'Tank Capacity', 'Capacity Flag', 'Status'],
          rows: periodReceipts.map((r) => [
            formatDateDDMMYYYY(r.businessDate),
            r.invoiceNumber,
            r.tankName,
            r.productCode,
            formatIndianNumber(r.quantityLitres, 2),
            formatIndianNumber(r.tankCapacitySnapshot, 0),
            r.capacityExceeded ? 'EXCEEDED (REVIEW)' : 'OK',
            r.status.toUpperCase(),
          ]),
        };

      case 'credit_ledger_statement':
        return {
          title: activeConfig.reportName,
          fileSlug: `credit_ledger_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Active Customers', value: String(customerBalances.length) },
            {
              label: 'Total Outstanding',
              value: formatINR(customerBalances.reduce((a, b) => a + b.outstandingBalance, 0)),
            },
          ],
          columns: ['Customer ID', 'Customer Name', 'Normalized Key', 'Credit Sales (₹)', 'Collections (₹)', 'Outstanding (₹)', 'Entries'],
          rows: customerBalances.map((c) => [
            c.customerId,
            c.displayName,
            c.normalizedName,
            formatINR(c.totalCreditSales, false),
            formatINR(c.totalCreditCollections, false),
            formatINR(c.outstandingBalance, false),
            c.entryCount,
          ]),
        };

      case 'lubricants_stock_sales':
        return {
          title: activeConfig.reportName,
          fileSlug: `lubricants_register_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Total Lubes Sales', value: formatINR(lubesSummary.totalSalesAmount) },
            { label: 'Lubes Cash (Separate)', value: formatINR(lubesSummary.lubesCashAmount) },
            { label: '2T Machine 1 Sales', value: formatINR(lubesSummary.twoTMachineSalesAmount) },
          ],
          columns: ['SKU Code', 'Product Name', 'Pack', 'MRP (₹)', 'Opening', '+ Purchases', '− Sales', 'Closing Stock'],
          rows: lubesSummary.skuLedgers.map((l) => [
            l.skuCode,
            l.productName,
            l.packSize,
            formatINR(l.mrp, false),
            formatIndianNumber(l.openingStock, 2),
            formatIndianNumber(l.purchasesQty, 2),
            formatIndianNumber(l.salesQty, 2),
            formatIndianNumber(l.closingStock, 2),
          ]),
        };

      case 'audit_trail_exceptions':
        return {
          title: activeConfig.reportName,
          fileSlug: `audit_trail_exceptions_${startDate}_to_${endDate}`,
          summaryLines: [
            { label: 'Audit Records Loaded', value: String(auditLogs.length) },
            { label: 'Cash Diff Anomalies Flagged', value: String(auditReport.cashDiffAnomalies.length) },
          ],
          columns: ['Timestamp', 'Actor', 'Role', 'Operation', 'Entity', 'Status Transition', 'Summary', 'Reason'],
          rows: auditLogs.map((l) => [
            formatTimestampIST(l.serverTimestamp || l.createdAt),
            l.actorName,
            l.actorRole || '—',
            l.operation || l.action,
            `${l.entityType}/${l.entityId}`,
            l.statusBefore || l.statusAfter ? `${l.statusBefore || '—'} → ${l.statusAfter || '—'}` : '—',
            l.summary,
            l.reason || '—',
          ]),
        };

      case 'daily_closing_reconciliation':
      case 'monthly_summary':
      default:
        return {
          title: activeConfig.reportName,
          fileSlug: `${reportType}_${startDate}_to_${endDate}`,
          summaryLines: baseSummary,
          columns: [
            'Date',
            'MS (₹)',
            'HSD (₹)',
            'Total Sales (₹)',
            'Cash (₹)',
            'UPI / POS (₹)',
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
  }, [
    reportType,
    activeConfig,
    auditReport,
    periodReadings,
    periodExpenses,
    periodDenominations,
    periodDips,
    periodReceipts,
    customerBalances,
    lubesSummary,
    auditLogs,
    startDate,
    endDate,
    reportingPeriodLabel,
  ]);

  const handleExport = async (format: ReportExportFormat) => {
    const check = exportStatusByFormat[format];
    if (!check.allowed) {
      notify('error', check.blockReason || 'Export blocked by Report Configuration or RBAC.');
      return;
    }

    let auditRefId = '';
    try {
      auditRefId = await logAuditEvent({
        stationId,
        action: `export_report_${format}`,
        entityType: 'reportExport',
        entityId: activeConfig.reportId,
        businessDate: endDate,
        summary: `Exported "${activeConfig.reportName}" (${reportingPeriodLabel}) as ${format.toUpperCase()} (v${activeConfig.configVersion})${check.showDraftWatermark ? ' [DRAFT WATERMARK]' : ''}`,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
        sourceScreen: 'reports',
      });
    } catch {
      // Proceed even if audit write fails offline
    }

    const payload: ExportTablePayload = {
      title: activeTable.title,
      headerText: activeConfig.headerText,
      stationName,
      stationAddress,
      reportingPeriod: reportingPeriodLabel,
      generatedAt: generatedTimestamp,
      summaryLines: activeTable.summaryLines,
      columns: activeTable.columns,
      rows: activeTable.rows,
      footerNote:
        activeConfig.footerText ||
        masterData.config?.reportFooterNote ||
        'Generated from FuelVision 360 authoritative records.',
      fileBaseName: activeTable.fileSlug,
      auditMeta: {
        reportId: activeConfig.reportId,
        configVersion: activeConfig.configVersion,
        exportedBy: userProfile.displayName,
        exportedByRole: ROLE_LABELS[effectiveRole],
        approvalRequirement: REPORT_APPROVAL_LABELS[activeConfig.requiredApprovalState],
        watermarkText: check.watermarkText,
        warningMessages: check.warningMessages,
        auditReferenceId: auditRefId,
      },
    };

    if (format === 'excel') exportToExcel(payload);
    else if (format === 'pdf') exportToPDF(payload);
    else if (format === 'csv') exportToCSV(payload);
    else window.print();

    notify('success', `Exported "${activeConfig.reportName}" as ${format.toUpperCase()} (Audit Ref: ${auditRefId || 'local'}).`);
  };

  const yearOptions = [todayYear - 2, todayYear - 1, todayYear, todayYear + 1];
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Controls Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 no-print">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Accounts &amp; Audit Reports (16 Configured Reports)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Governed by Report Configuration (v{activeConfig.configVersion}) · Approval Rule: <strong>{REPORT_APPROVAL_LABELS[activeConfig.requiredApprovalState]}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(['excel', 'pdf', 'csv', 'print'] as const).map((fmt) => {
              const evalRes = exportStatusByFormat[fmt];
              const isFormatEnabled = activeConfig.availableExportFormats.includes(fmt);
              const blockedByIncomplete = effectiveDatasetIncomplete;
              const isAllowed = evalRes.allowed && !blockedByIncomplete;
              const blockTip = blockedByIncomplete
                ? 'Export blocked: one or more Firestore collections failed to load or were truncated. Refresh until complete.'
                : evalRes.blockReason;
              return (
                <button
                  key={fmt}
                  type="button"
                  disabled={!isAllowed}
                  title={isAllowed ? `Export as ${fmt.toUpperCase()}` : blockTip}
                  onClick={() => void handleExport(fmt)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                    fmt === 'excel'
                      ? 'text-white bg-emerald-700 hover:bg-emerald-800'
                      : fmt === 'pdf'
                      ? 'text-white bg-slate-900 hover:bg-slate-800'
                      : 'text-slate-700 bg-white border border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {fmt === 'excel' && <FileSpreadsheet className="w-3.5 h-3.5" />}
                  {fmt === 'pdf' && <FileText className="w-3.5 h-3.5" />}
                  {fmt === 'csv' && <Download className="w-3.5 h-3.5" />}
                  {fmt === 'print' && <Printer className="w-3.5 h-3.5" />}
                  {fmt.toUpperCase()}
                  {!isFormatEnabled && ' (Off)'}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 pt-4 border-t border-slate-200">
          <div className="md:col-span-5">
            <label htmlFor="report-select" className="block text-xs font-medium text-slate-700 mb-1">
              Report Type ({visibleReports.length} of 16 Available for {ROLE_LABELS[effectiveRole]})
            </label>
            <select
              id="report-select"
              value={reportType}
              onChange={(e) => setReportType(e.target.value as ReportTypeId)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
            >
              {visibleReports.map((r) => (
                <option key={r.reportId} value={r.reportId}>
                  {r.reportName} {!r.enabled ? '(Disabled)' : ''}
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
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
            >
              <option value="month">Month &amp; Year</option>
              <option value="date">Single Business Date</option>
              <option value="year">Full Calendar Year</option>
              <option value="custom">Custom Date Range</option>
            </select>
          </div>

          <div className="md:col-span-4 flex items-end gap-2">
            {periodMode === 'date' && (
              <input
                type="date"
                value={singleDate}
                onChange={(e) => e.target.value && setSingleDate(e.target.value)}
                className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
              />
            )}
            {periodMode === 'month' && (
              <>
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(Number(e.target.value))}
                  className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {monthNames.map((m, idx) => (
                    <option key={m} value={idx + 1}>{m}</option>
                  ))}
                </select>
                <select
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(Number(e.target.value))}
                  className="w-28 px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </>
            )}
            {periodMode === 'year' && (
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-num bg-white border border-slate-300 rounded-md"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            )}
            {periodMode === 'custom' && (
              <>
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => e.target.value && setCustomStart(e.target.value)}
                  className="flex-1 px-2.5 py-2 text-xs font-num bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => e.target.value && setCustomEnd(e.target.value)}
                  className="flex-1 px-2.5 py-2 text-xs font-num bg-white border border-slate-300 rounded-md"
                />
              </>
            )}
          </div>
        </div>

        {!primaryEval.allowed && primaryEval.blockReason && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
            <span>{primaryEval.blockReason}</span>
          </div>
        )}
      </div>

      {/* Printable Audit Sheet (Always prints white paper!) */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden relative">
        {effectiveDatasetIncomplete && (
          <div className="px-6 py-3 bg-red-700 text-white text-xs font-semibold space-y-1">
            <div className="flex items-center justify-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                INCOMPLETE AUDIT DATASET — Export blocked until full data retrieval succeeds.
                {incompleteCollections && incompleteCollections.length > 0
                  ? ` Truncated/Failed: ${incompleteCollections.join(', ')}.`
                  : ''}
                {failedCollections && failedCollections.length > 0
                  ? ` Failed queries: ${failedCollections.join(', ')}.`
                  : ''}
                {reportType === 'audit_trail_exceptions' && auditLogsIncomplete
                  ? ` Audit log history is incomplete${auditLogsError ? ` (${auditLogsError})` : ''}.`
                  : ''}
              </span>
            </div>
            {fetchErrors && Object.keys(fetchErrors).length > 0 && (
              <div className="text-[11px] font-mono text-red-100 text-center">
                {Object.entries(fetchErrors)
                  .slice(0, 3)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(' | ')}
              </div>
            )}
          </div>
        )}
        {primaryEval.showDraftWatermark && primaryEval.watermarkText && (
          <div className="px-6 py-2 bg-red-600 text-white text-xs font-bold tracking-wide text-center uppercase">
            {primaryEval.watermarkText}
          </div>
        )}

        <div className="p-6 border-b border-slate-200 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="font-display text-lg font-bold text-slate-900">{stationName}</div>
            {stationAddress && <div className="text-xs text-slate-500 mt-0.5">{stationAddress}</div>}
            <div className="mt-2 font-display text-base font-semibold text-slate-800">
              {activeConfig.headerText || activeTable.title}
            </div>
          </div>
          <div className="text-xs text-slate-600 space-y-1 text-left sm:text-right">
            <div>
              Reporting Period: <strong className="font-num text-slate-900">{reportingPeriodLabel}</strong>
            </div>
            <div>
              Operating Days: <strong className="font-num text-slate-900">{auditReport.completeOperatingDays}</strong> complete /{' '}
              <strong className="font-num text-slate-900">{auditReport.operatingDays}</strong> operating /{' '}
              <span className="font-num">{auditReport.nonOperatingDates.length}</span> non-operating /{' '}
              <span className="font-num">{auditReport.totalCalendarDays}</span> calendar
            </div>
            <div>
              Generated: <span className="font-num text-slate-800">{generatedTimestamp}</span> · By {userProfile.displayName} ({ROLE_LABELS[effectiveRole]})
            </div>
          </div>
        </div>

        {/* Operating-Day Audit Completeness Notice (Distinguishes Scheduled Non-Operating Days vs Missing Records) */}
        {(auditReport.missingDates.length > 0 || auditReport.incompleteDates.length > 0 || auditReport.nonOperatingDates.length > 0) && (
          <div className="px-6 py-3.5 bg-amber-50 border-b border-amber-200 text-xs text-amber-950 space-y-1.5">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-700" />
              Audit Completeness Notice — Reconciled Against Operating Days ({auditReport.completeOperatingDays} of {auditReport.operatingDays} Operating Days Complete)
            </div>
            {auditReport.nonOperatingDates.length > 0 && (
              <div>
                <strong>{auditReport.nonOperatingDates.length} configured non-operating day(s) (excluded from missing-day gap count):</strong>{' '}
                <span className="font-num">
                  {auditReport.nonOperatingDates.slice(0, 8).map(formatDateDDMMYYYY).join(', ')}
                  {auditReport.nonOperatingDates.length > 8 ? ` (+${auditReport.nonOperatingDates.length - 8} more)` : ''}
                </span>
              </div>
            )}
            {auditReport.missingDates.length > 0 && (
              <div>
                <strong>{auditReport.missingDates.length} missing operating day(s) without business records:</strong>{' '}
                <span className="font-num">
                  {auditReport.missingDates.slice(0, 8).map(formatDateDDMMYYYY).join(', ')}
                  {auditReport.missingDates.length > 8 ? ` (+${auditReport.missingDates.length - 8} more)` : ''}
                </span>
              </div>
            )}
            {auditReport.incompleteDates.length > 0 && (
              <div className="space-y-1">
                <strong>{auditReport.incompleteDates.length} incomplete operating day(s):</strong>
                <ul className="list-disc list-inside space-y-0.5 pl-1">
                  {auditReport.incompleteDates.slice(0, 8).map((d) => (
                    <li key={d}>
                      <span className="font-num font-semibold">{formatDateDDMMYYYY(d)}</span>:{' '}
                      {(auditReport.incompleteReasonsByDate[d] || []).join(' · ')}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Cash Diff Anomalies Highlight Panel (Driven by Approved Historical Exception Register) */}
        {auditReport.cashDiffAnomalies.length > 0 && (
          <div className="px-6 py-3.5 bg-red-50 border-b border-red-200 text-xs text-red-950 space-y-1.5">
            <div className="font-semibold flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-red-700" />
              Cash Reconciliation Difference Anomalies ({auditReport.cashDiffAnomalies.length} Flagged — Historical Figures Preserved Unaltered)
            </div>
            <div className="space-y-1">
              {auditReport.cashDiffAnomalies.map((anom) => (
                <div key={anom.businessDate} className="flex flex-wrap items-center justify-between gap-2 border-t border-red-200/70 pt-1">
                  <div>
                    <span className="font-num font-bold">{formatDateDDMMYYYY(anom.businessDate)}</span>{' '}
                    <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-900 font-semibold text-[10px]">
                      {anom.classification === 'historical_flagged' ? 'HISTORICAL ANOMALY' : 'NEW DIFFERENCE'}
                    </span>{' '}
                    — {anom.sourceDetails}
                  </div>
                  <div className="font-num font-bold text-red-800">
                    {anom.differenceType}: {formatINR(anom.cashDifference)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Report Data Table (with instant multi-column row filter) */}
        {(() => {
          const rq = tableSearch.trim().toLowerCase();
          const filteredReportRows = rq
            ? activeTable.rows.filter((row) =>
                row.some((cell) => String(cell ?? '').toLowerCase().includes(rq))
              )
            : activeTable.rows;
          return (
            <div>
              {activeTable.rows.length > 0 && (
                <div className="px-5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 no-print">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="Filter rows across any column (date, status, name, amount)..."
                      className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white w-72 max-w-full"
                    />
                    {tableSearch && (
                      <button
                        type="button"
                        onClick={() => setTableSearch('')}
                        className="px-2.5 py-1 text-xs text-slate-600 bg-slate-200 hover:bg-slate-300 rounded-md"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <span className="text-[11px] font-medium text-slate-500">
                    Showing <strong>{filteredReportRows.length}</strong> of {activeTable.rows.length} rows
                  </span>
                </div>
              )}
              <div className="overflow-x-auto">
                {activeTable.rows.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No saved Firestore records found for {reportingPeriodLabel}.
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
                      {filteredReportRows.length === 0 ? (
                        <tr>
                          <td colSpan={activeTable.columns.length} className="py-8 text-center text-slate-500">
                            No report rows match &ldquo;{tableSearch}&rdquo;.
                          </td>
                        </tr>
                      ) : (
                        filteredReportRows.map((row, rIdx) => (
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
                        ))
                      )}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          );
        })()}

        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            {activeConfig.footerText ||
              masterData.config?.reportFooterNote ||
              'Generated from FuelVision 360 Firestore daily records. Historical records remain unaltered.'}
          </span>
          <span className="font-num">FuelVision 360 · {activeConfig.reportId} (v{activeConfig.configVersion})</span>
        </div>
      </div>
    </div>
  );
};
