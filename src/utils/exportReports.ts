import * as XLSX from 'xlsx';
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

export function buildExcelWorkbook(payload: ExportTablePayload): XLSX.WorkBook {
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

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = payload.columns.map((_, idx) => ({ wch: idx === 0 ? 22 : 17 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Audit Report');
  return wb;
}

export function exportToExcel(payload: ExportTablePayload): void {
  const wb = buildExcelWorkbook(payload);
  XLSX.writeFile(wb, `${payload.fileBaseName}.xlsx`);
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
