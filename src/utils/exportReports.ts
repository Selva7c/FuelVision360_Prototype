import { DEFAULT_STATION_ID } from "../firebase";
import type { ReportApprovalRequirement, ReportConfiguration, ReportExportFormat, ReportTypeId, UserRole } from "../types/models";
import {
  createOoxmlWorkbookFromSheets,
  writeOoxmlWorkbookBytes,
  type OoxmlWorkbook,
} from './ooxmlWorkbook';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface ExportAuditMetadata {
  reportId: string;
  configVersion: number;
  exportedBy: string;
  exportedByRole: string;
  approvalRequirement: string;
  watermarkText?: string;
  warningMessages?: string[];
  auditReferenceId?: string;
}

export interface ExportTablePayload {
  title: string;
  stationName: string;
  stationAddress?: string;
  headerText?: string;
  reportingPeriod: string;
  generatedAt: string;
  summaryLines?: Array<{ label: string; value: string }>;
  columns: string[];
  rows: Array<Array<string | number>>;
  footerNote?: string;
  fileBaseName: string;
  auditMeta?: ExportAuditMetadata;
}

export function buildCSVContent(payload: ExportTablePayload): string {
  const escapeCell = (val: string | number): string => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [
    escapeCell(payload.stationName),
    escapeCell(payload.headerText || payload.title),
    escapeCell(`Reporting Period: ${payload.reportingPeriod}`),
    escapeCell(`Generated: ${payload.generatedAt}`),
  ];

  if (payload.auditMeta) {
    lines.push(
      escapeCell(
        `Report ID: ${payload.auditMeta.reportId} | Config v${payload.auditMeta.configVersion} | Exported By: ${payload.auditMeta.exportedBy} (${payload.auditMeta.exportedByRole}) | Approval Rule: ${payload.auditMeta.approvalRequirement}`
      )
    );
    if (payload.auditMeta.auditReferenceId) {
      lines.push(escapeCell(`Audit Reference: ${payload.auditMeta.auditReferenceId}`));
    }
    if (payload.auditMeta.watermarkText) {
      lines.push(escapeCell(`WATERMARK: ${payload.auditMeta.watermarkText}`));
    }
    if (payload.auditMeta.warningMessages && payload.auditMeta.warningMessages.length > 0) {
      for (const w of payload.auditMeta.warningMessages) {
        lines.push(escapeCell(`WARNING: ${w}`));
      }
    }
  }

  lines.push('');

  if (payload.summaryLines && payload.summaryLines.length > 0) {
    for (const s of payload.summaryLines) {
      lines.push(`${escapeCell(s.label)},${escapeCell(s.value)}`);
    }
    lines.push('');
  }

  lines.push(payload.columns.map(escapeCell).join(','));
  for (const row of payload.rows) {
    lines.push(row.map(escapeCell).join(','));
  }

  if (payload.footerNote) {
    lines.push('');
    lines.push(escapeCell(payload.footerNote));
  }

  return '\uFEFF' + lines.join('\r\n');
}

export function exportToCSV(payload: ExportTablePayload): void {
  const csv = buildCSVContent(payload);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${payload.fileBaseName}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function buildExcelWorkbook(payload: ExportTablePayload): OoxmlWorkbook {
  const aoa: Array<Array<string | number>> = [
    [payload.stationName],
    [payload.headerText || payload.title],
    ['Reporting Period', payload.reportingPeriod],
    ['Generated At', payload.generatedAt],
  ];

  if (payload.auditMeta) {
    aoa.push(['Report ID / Config Version', `${payload.auditMeta.reportId} (v${payload.auditMeta.configVersion})`]);
    aoa.push(['Exported By', `${payload.auditMeta.exportedBy} (${payload.auditMeta.exportedByRole})`]);
    aoa.push(['Approval Requirement', payload.auditMeta.approvalRequirement]);
    if (payload.auditMeta.auditReferenceId) {
      aoa.push(['Audit Reference', payload.auditMeta.auditReferenceId]);
    }
    if (payload.auditMeta.watermarkText) {
      aoa.push(['STATUS WATERMARK', payload.auditMeta.watermarkText]);
    }
    if (payload.auditMeta.warningMessages && payload.auditMeta.warningMessages.length > 0) {
      for (const w of payload.auditMeta.warningMessages) {
        aoa.push(['AUDIT WARNING', w]);
      }
    }
  }

  aoa.push([]);

  if (payload.summaryLines && payload.summaryLines.length > 0) {
    aoa.push(['Summary Metric', 'Value']);
    for (const s of payload.summaryLines) {
      aoa.push([s.label, s.value]);
    }
    aoa.push([]);
  }

  aoa.push(payload.columns);
  for (const row of payload.rows) {
    aoa.push(row);
  }

  if (payload.footerNote) {
    aoa.push([]);
    aoa.push([payload.footerNote]);
  }

  return createOoxmlWorkbookFromSheets([
    {
      name: 'Audit Report',
      rows: aoa,
      colWidths: payload.columns.map((_, idx) => (idx === 0 ? 22 : 17)),
    },
  ]);
}

export function exportToExcel(payload: ExportTablePayload): void {
  const wb = buildExcelWorkbook(payload);
  const bytes = writeOoxmlWorkbookBytes(wb);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${payload.fileBaseName}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function exportToPDF(payload: ExportTablePayload): void {
  const orientation = payload.columns.length > 7 ? 'landscape' : 'portrait';
  const doc = new jsPDF({ orientation, unit: 'pt', format: 'a4' });

  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(payload.stationName, 40, 42);

  doc.setFontSize(11);
  doc.setTextColor(51, 65, 85);
  doc.text(payload.headerText || payload.title, 40, 60);

  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Reporting Period: ${payload.reportingPeriod}   |   Generated: ${payload.generatedAt}`, 40, 75);

  let startY = 90;

  if (payload.auditMeta) {
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    const metaLine = `Report: ${payload.auditMeta.reportId} (v${payload.auditMeta.configVersion}) | Actor: ${payload.auditMeta.exportedBy} (${payload.auditMeta.exportedByRole}) | Rule: ${payload.auditMeta.approvalRequirement}${payload.auditMeta.auditReferenceId ? ` | Audit Ref: ${payload.auditMeta.auditReferenceId}` : ''}`;
    doc.text(metaLine, 40, startY);
    startY += 14;

    if (payload.auditMeta.watermarkText) {
      doc.setFontSize(10);
      doc.setTextColor(185, 28, 28);
      doc.text(`[ ${payload.auditMeta.watermarkText} ]`, 40, startY);
      startY += 16;
    }

    if (payload.auditMeta.warningMessages && payload.auditMeta.warningMessages.length > 0) {
      doc.setFontSize(8.5);
      doc.setTextColor(180, 83, 9);
      for (const w of payload.auditMeta.warningMessages) {
        doc.text(`! ${w}`, 40, startY);
        startY += 12;
      }
      startY += 4;
    }
  }

  if (payload.summaryLines && payload.summaryLines.length > 0) {
    autoTable(doc, {
      startY,
      head: [['Key Audit Metric', 'Value']],
      body: payload.summaryLines.map((s) => [s.label, s.value]),
      theme: 'grid',
      styles: { fontSize: 8.5, cellPadding: 4 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255 },
      margin: { left: 40, right: 40 },
      tableWidth: 360,
    });
    const lastY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
    startY = (lastY ?? startY) + 14;
  }

  autoTable(doc, {
    startY,
    head: [payload.columns],
    body: payload.rows.map((r) => r.map((c) => String(c ?? ''))),
    theme: 'striped',
    styles: { fontSize: 7.5, cellPadding: 3.5 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255 },
    margin: { left: 40, right: 40 },
  });

  // Prominent diagonal watermark across every PDF page when draft watermark is active
  if (payload.auditMeta?.watermarkText) {
    const pageCount = doc.getNumberOfPages();
    for (let i = 1; i <= pageCount; i += 1) {
      doc.setPage(i);
      doc.setFontSize(28);
      doc.setTextColor(220, 38, 38);
      const pw = doc.internal.pageSize.getWidth();
      const ph = doc.internal.pageSize.getHeight();
      doc.text(payload.auditMeta.watermarkText.slice(0, 34), pw / 2, ph / 2, {
        align: 'center',
        angle: 30,
      });
    }
  }

  if (payload.footerNote) {
    const pageCount = doc.getNumberOfPages();
    doc.setPage(pageCount);
    const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 760;
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(payload.footerNote, 40, Math.min(finalY + 20, doc.internal.pageSize.getHeight() - 24));
  }

  doc.save(`${payload.fileBaseName}.pdf`);
}


// ===========================================================================
// Authoritative 16-Report Registry & Export Eligibility Engine
// ===========================================================================
export const REPORT_APPROVAL_LABELS: Record<ReportApprovalRequirement, string> = {
  none: 'No approval requirement',
  submitted_allowed: 'Submitted records allowed',
  approved_required: 'Approved records required',
  closed_day_required: 'Closed business day required',
  verified_day_required: 'Verified business day required',
};

export const ALL_EXPORT_FORMATS: readonly ReportExportFormat[] = ['excel', 'pdf', 'csv', 'print'] as const;

/**
 * Authoritative 16-Report Registry.
 * Preserves the exact 11 original report names from ReportsScreen.tsx and adds
 * the 5 operational/audit reports for the hardened modules (Tank Stock/Dip, Tanker Receipts,
 * Credit Ledger, Lubricants, and Audit Trail & Exceptions).
 */
export const DEFAULT_REPORT_CONFIGURATIONS: ReadonlyArray<Omit<ReportConfiguration, 'stationId'>> = [
  {
    reportId: 'daily_sales',
    reportName: '1. Daily Sales Report',
    description: 'Day-by-day MS, HSD, and combined fuel litres and revenue totals with record completeness status.',
    category: 'Fuel Sales',
    enabled: true,
    visible: true,
    allowedRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'pdf',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — UNAPPROVED OPERATIONAL DATA',
    headerText: 'DURAI ENERGY FUELS — DAILY SALES REPORT',
    footerText: 'Generated from FuelVision 360 authoritative daily ledger.',
    showVarianceWarning: true,
    defaultDateFilter: 'date',
    businessDateScope: 'single_day',
    configVersion: 1,
  },
  {
    reportId: 'monthly_ms',
    reportName: '2. Monthly MS Sales Report',
    description: 'Monthly Motor Spirit (Petrol) litres dispensed, sales value, and average realized rate per litre.',
    category: 'Fuel Sales',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'submitted_allowed',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — CONTAINS UNAPPROVED MS READINGS',
    headerText: 'DURAI ENERGY FUELS — MONTHLY MS SALES REPORT',
    footerText: 'Motor Spirit (Petrol) audit statement — FuelVision 360.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'month_to_date',
    configVersion: 1,
  },
  {
    reportId: 'monthly_hsd',
    reportName: '3. Monthly HSD Sales Report',
    description: 'Monthly High Speed Diesel litres dispensed, sales value, and average realized rate per litre.',
    category: 'Fuel Sales',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'submitted_allowed',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — CONTAINS UNAPPROVED HSD READINGS',
    headerText: 'DURAI ENERGY FUELS — MONTHLY HSD SALES REPORT',
    footerText: 'High Speed Diesel audit statement — FuelVision 360.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'month_to_date',
    configVersion: 1,
  },
  {
    reportId: 'combined_fuel',
    reportName: '4. Combined Fuel Sales Report',
    description: 'Combined MS & HSD daily litres and INR sales totals across the selected period.',
    category: 'Fuel Sales',
    enabled: true,
    visible: true,
    allowedRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'submitted_allowed',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — UNAPPROVED SHIFT DATA INCLUDED',
    headerText: 'DURAI ENERGY FUELS — COMBINED FUEL SALES REPORT',
    footerText: 'Combined MS & HSD statement — FuelVision 360.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'day_wise_register',
    reportName: '5. Day-Wise Sales Register',
    description: 'Complete chronological register of calendar days showing MS, HSD, combined totals, and completeness.',
    category: 'Fuel Sales',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — CONTAINS UNFINALIZED DAYS',
    headerText: 'DURAI ENERGY FUELS — DAY-WISE SALES REGISTER',
    footerText: 'Chronological sales register — FuelVision 360.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'nozzle_wise_register',
    reportName: '6. Nozzle-Wise Sales Register',
    description: 'Granular nozzle meter register with opening, closing, testing, rollover, net litres, rate, and approval state.',
    category: 'Fuel Sales',
    enabled: true,
    visible: true,
    allowedRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — INCLUDES UNAPPROVED NOZZLE METER READINGS',
    headerText: 'DURAI ENERGY FUELS — NOZZLE-WISE SALES REGISTER',
    footerText: 'Net Litres = Closing − Opening − Testing | FuelVision 360.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'payment_mode_collections',
    reportName: '7. Payment-Mode Collection Report',
    description: 'Separated Cash, UPI/Digital, Card/POS, and Credit collections with UTR settlement status.',
    category: 'Collections & Credit',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'pdf',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — CONTAINS PENDING/UNSETTLED COLLECTIONS',
    headerText: 'DURAI ENERGY FUELS — PAYMENT-MODE COLLECTION REPORT',
    footerText: 'Cash, UPI, Card/POS and Credit tracked separately without duplication.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'cash_denomination',
    reportName: '8. Cash Denomination Report',
    description: 'Physical ₹500 to ₹1 note and coin tally sheets with drawer cash reconciliation and Petty Cash separation.',
    category: 'Cash & Expenses',
    enabled: true,
    visible: true,
    allowedRoles: ['shift_operator', 'supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'pdf',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'submitted_allowed',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — UNAPPROVED CASH TALLY',
    headerText: 'DURAI ENERGY FUELS — CASH DENOMINATION AUDIT REPORT',
    footerText: '₹5,000 Petty Cash float excluded from Drawer Cash count.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'expense_register',
    reportName: '9. Expense Register',
    description: 'Itemized operational expenses with voucher numbers, custody source (Cash Drawer / Petty Cash / Bank), and approval status.',
    category: 'Cash & Expenses',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — CONTAINS UNAPPROVED EXPENSE VOUCHERS',
    headerText: 'DURAI ENERGY FUELS — EXPENSE REGISTER',
    footerText: 'Approved expenses are immutable; reversals recorded separately.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'daily_closing_reconciliation',
    reportName: '10. Daily Closing & Reconciliation',
    description: 'Consolidated daily closing statement reconciling fuel sales, custody channels, expenses, and cash differences.',
    category: 'Closing & Audit',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'pdf',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'submitted_allowed',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — BUSINESS DAY NOT CLOSED/VERIFIED',
    headerText: 'DURAI ENERGY FUELS — DAILY CLOSING & RECONCILIATION',
    footerText: 'Reconciliation Difference = Actual Cash − Expected Cash.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'monthly_summary',
    reportName: '11. Monthly Summary Report',
    description: 'Executive monthly audit summary across all operating days with averages, anomalies, and completeness status.',
    category: 'Closing & Audit',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'pdf',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — PERIOD CONTAINS OPEN OR UNVERIFIED DAYS',
    headerText: 'DURAI ENERGY FUELS — MONTHLY AUDIT SUMMARY REPORT',
    footerText: 'Authoritative monthly operational audit summary — FuelVision 360.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'month_to_date',
    configVersion: 1,
  },
  {
    reportId: 'tank_stock_dip_reconciliation',
    reportName: '12. Fuel Stock & Tank Dip Reconciliation',
    description: 'Tank-wise book stock (Opening + Receipts − Meter Sales ± Adjustments) vs physical dip stock and variance.',
    category: 'Stock & Tank Dip',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — UNAPPROVED TANK DIP READINGS INCLUDED',
    headerText: 'DURAI ENERGY FUELS — FUEL STOCK & TANK DIP RECONCILIATION',
    footerText: 'Stock Variance = Physical Dip Stock − Closing Book Stock.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'tanker_receipt_register',
    reportName: '13. Tanker Receipt Register',
    description: 'Tanker decanting invoices, quantities, tank capacity validation flags, and approval status.',
    category: 'Stock & Tank Dip',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'operating_days_only',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — PENDING TANKER RECEIPTS INCLUDED',
    headerText: 'DURAI ENERGY FUELS — TANKER RECEIPT REGISTER',
    footerText: 'All capacity-exceeding receipts require exceptional authorization.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'credit_ledger_statement',
    reportName: '14. Credit Ledger & Customer Statement',
    description: 'Normalized customer-wise credit sales, UTR-verified collections, reversals, and ledger-derived balances.',
    category: 'Collections & Credit',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'pdf',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'PROVISIONAL CREDIT LEDGER EXTRACT',
    headerText: 'DURAI ENERGY FUELS — CREDIT LEDGER & CUSTOMER STATEMENT',
    footerText: 'Customer balances computed strictly from immutable credit ledger entries.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'lubricants_stock_sales',
    reportName: '15. Lubricants Stock & Sales Register',
    description: 'SKU-wise lubricant opening/closing stock, HP SKUTEX & HP Koolgard ledger, 2T Machine 1 meter sales, and separated Lubes cash.',
    category: 'Lubricants',
    enabled: true,
    visible: true,
    allowedRoles: ['supervisor_manager', 'owner', 'admin', 'super_admin'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'none',
    watermarkEnabled: true,
    draftWatermarkText: 'DRAFT — UNAPPROVED LUBRICANT ENTRIES INCLUDED',
    headerText: 'DURAI ENERGY FUELS — LUBRICANTS STOCK & SALES REGISTER',
    footerText: 'Lubricants cash is tracked separately from Retail fuel cash custody.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'period_range',
    configVersion: 1,
  },
  {
    reportId: 'audit_trail_exceptions',
    reportName: '16. Audit Trail & Variance Exceptions Report',
    description: 'Immutable mutation audit log, historical Cash Diff anomalies (11/20/21 Dec 2026), and 17-12-2026 baseline discrepancies.',
    category: 'Closing & Audit',
    enabled: true,
    visible: true,
    allowedRoles: ['owner', 'admin', 'super_admin'],
    defaultExportFormat: 'pdf',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredDataCompleteness: 'any',
    requiredApprovalState: 'none',
    watermarkEnabled: false,
    draftWatermarkText: '',
    headerText: 'DURAI ENERGY FUELS — AUDIT TRAIL & VARIANCE EXCEPTIONS',
    footerText: 'Append-only server-timestamped audit log — FuelVision 360.',
    showVarianceWarning: true,
    defaultDateFilter: 'month',
    businessDateScope: 'all_operating_days',
    configVersion: 1,
  },
] as const;

export function buildDefaultReportConfigMap(stationId = DEFAULT_STATION_ID): ReportConfiguration[] {
  return DEFAULT_REPORT_CONFIGURATIONS.map((cfg) => ({
    ...cfg,
    stationId,
    allowedRoles: [...cfg.allowedRoles],
    availableExportFormats: [...cfg.availableExportFormats],
  }));
}

/**
 * Merges persisted Firestore reportConfigurations with the exact 16-report registry.
 * Guarantees no report is silently omitted, duplicated, or renamed away from the authoritative registry.
 */
export function resolveReportConfigurations(
  persisted: ReportConfiguration[],
  stationId = DEFAULT_STATION_ID
): ReportConfiguration[] {
  const byId = new Map<ReportTypeId, ReportConfiguration>();
  for (const item of persisted) {
    byId.set(item.reportId, item);
  }
  return DEFAULT_REPORT_CONFIGURATIONS.map((def) => {
    const saved = byId.get(def.reportId);
    if (!saved) {
      return {
        ...def,
        stationId,
        allowedRoles: [...def.allowedRoles],
        availableExportFormats: [...def.availableExportFormats],
      };
    }
    return {
      ...def,
      ...saved,
      stationId: saved.stationId || stationId,
      // Exact report ID and exact report name are preserved from registry
      reportId: def.reportId,
      reportName: def.reportName,
      allowedRoles: Array.isArray(saved.allowedRoles) && saved.allowedRoles.length > 0
        ? saved.allowedRoles
        : [...def.allowedRoles],
      availableExportFormats: Array.isArray(saved.availableExportFormats)
        ? saved.availableExportFormats
        : [...def.availableExportFormats],
    };
  });
}

export interface ReportExportEvaluationInput {
  config: ReportConfiguration;
  userRole: UserRole;
  format: ReportExportFormat;
  hasDraftRecords: boolean;
  hasSubmittedUnapprovedRecords: boolean;
  hasOpenUnclosedDays: boolean;
  hasUnverifiedDays: boolean;
  hasUnresolvedVariances: boolean;
}

export interface ReportExportEvaluationResult {
  allowed: boolean;
  blockReason?: string;
  showDraftWatermark: boolean;
  watermarkText?: string;
  showVarianceWarning: boolean;
  warningMessages: string[];
}

export function evaluateReportExportEligibility(
  input: ReportExportEvaluationInput
): ReportExportEvaluationResult {
  const { config, userRole, format } = input;
  const warningMessages: string[] = [];

  if (!config.enabled) {
    return {
      allowed: false,
      blockReason: `Export blocked: "${config.reportName}" is currently disabled in Report Configuration.`,
      showDraftWatermark: false,
      showVarianceWarning: false,
      warningMessages,
    };
  }

  if (!config.allowedRoles.includes(userRole)) {
    return {
      allowed: false,
      blockReason: `Permission denied: Your role does not have access to export "${config.reportName}".`,
      showDraftWatermark: false,
      showVarianceWarning: false,
      warningMessages,
    };
  }

  if (!config.availableExportFormats.includes(format)) {
    return {
      allowed: false,
      blockReason: `Format disabled: ${format.toUpperCase()} export is disabled for "${config.reportName}".`,
      showDraftWatermark: false,
      showVarianceWarning: false,
      warningMessages,
    };
  }

  // Enforce approval/lock requirements strictly (do not silently mix unfinalized states when disallowed)
  switch (config.requiredApprovalState) {
    case 'submitted_allowed':
      if (input.hasDraftRecords) {
        return {
          allowed: false,
          blockReason: `Export blocked: "${config.reportName}" requires at least SUBMITTED records, but DRAFT records exist in the selected period.`,
          showDraftWatermark: false,
          showVarianceWarning: false,
          warningMessages,
        };
      }
      break;
    case 'approved_required':
      if (input.hasDraftRecords || input.hasSubmittedUnapprovedRecords) {
        return {
          allowed: false,
          blockReason: `Export blocked: "${config.reportName}" requires APPROVED records only. Unapproved DRAFT/SUBMITTED records exist in the selected period.`,
          showDraftWatermark: false,
          showVarianceWarning: false,
          warningMessages,
        };
      }
      break;
    case 'closed_day_required':
      if (input.hasDraftRecords || input.hasSubmittedUnapprovedRecords || input.hasOpenUnclosedDays) {
        return {
          allowed: false,
          blockReason: `Export blocked: "${config.reportName}" requires CLOSED business days. Open or unapproved records exist in the selected period.`,
          showDraftWatermark: false,
          showVarianceWarning: false,
          warningMessages,
        };
      }
      break;
    case 'verified_day_required':
      if (
        input.hasDraftRecords ||
        input.hasSubmittedUnapprovedRecords ||
        input.hasOpenUnclosedDays ||
        input.hasUnverifiedDays
      ) {
        return {
          allowed: false,
          blockReason: `Export blocked: "${config.reportName}" requires VERIFIED business days. Unverified days exist in the selected period.`,
          showDraftWatermark: false,
          showVarianceWarning: false,
          warningMessages,
        };
      }
      break;
    case 'none':
    default:
      break;
  }

  const containsUnfinalized =
    input.hasDraftRecords || input.hasSubmittedUnapprovedRecords || input.hasOpenUnclosedDays;
  const showDraftWatermark = Boolean(
    config.watermarkEnabled && (input.hasDraftRecords || (config.requiredApprovalState === 'none' && containsUnfinalized))
  );
  if (showDraftWatermark) {
    warningMessages.push(
      config.draftWatermarkText || 'DRAFT — CONTAINS UNAPPROVED / UNFINALIZED OPERATIONAL RECORDS'
    );
  }

  const showVarianceWarning = Boolean(config.showVarianceWarning && input.hasUnresolvedVariances);
  if (showVarianceWarning) {
    warningMessages.push(
      'VARIANCE WARNING: One or more days in this reporting period contain unresolved cash or tank stock variances.'
    );
  }

  return {
    allowed: true,
    showDraftWatermark,
    watermarkText: showDraftWatermark
      ? config.draftWatermarkText || 'DRAFT — UNAPPROVED DATA'
      : undefined,
    showVarianceWarning,
    warningMessages,
  };
}
