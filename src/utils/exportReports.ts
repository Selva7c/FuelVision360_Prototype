import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface ExportTablePayload {
  title: string;
  stationName: string;
  stationAddress?: string;
  reportingPeriod: string;
  generatedAt: string;
  summaryLines?: Array<{ label: string; value: string }>;
  columns: string[];
  rows: Array<Array<string | number>>;
  footerNote?: string;
  fileBaseName: string;
}

export function exportToCSV(payload: ExportTablePayload): void {
  const escapeCell = (val: string | number): string => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [
    escapeCell(payload.stationName),
    escapeCell(payload.title),
    escapeCell(`Reporting Period: ${payload.reportingPeriod}`),
    escapeCell(`Generated: ${payload.generatedAt}`),
    '',
  ];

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

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${payload.fileBaseName}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function exportToExcel(payload: ExportTablePayload): void {
  const aoa: Array<Array<string | number>> = [
    [payload.stationName],
    [payload.title],
    ['Reporting Period', payload.reportingPeriod],
    ['Generated At', payload.generatedAt],
    [],
  ];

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
  ws['!cols'] = payload.columns.map((_, idx) => ({ wch: idx === 0 ? 18 : 16 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Audit Report');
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
  doc.text(payload.title, 40, 60);

  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`Reporting Period: ${payload.reportingPeriod}   |   Generated: ${payload.generatedAt}`, 40, 76);

  let startY = 92;

  if (payload.summaryLines && payload.summaryLines.length > 0) {
    autoTable(doc, {
      startY,
      head: [['Key Audit Metric', 'Value']],
      body: payload.summaryLines.map((s) => [s.label, s.value]),
      theme: 'grid',
      styles: { fontSize: 8.5, cellPadding: 4 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255 },
      margin: { left: 40, right: 40 },
      tableWidth: 320,
    });
    const lastY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
    startY = (lastY ?? startY) + 14;
  }

  autoTable(doc, {
    startY,
    head: [payload.columns],
    body: payload.rows.map((r) => r.map((c) => String(c ?? ''))),
    theme: 'striped',
    styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255 },
    margin: { left: 40, right: 40 },
  });

  if (payload.footerNote) {
    const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 760;
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(payload.footerNote, 40, Math.min(finalY + 20, doc.internal.pageSize.getHeight() - 28));
  }

  doc.save(`${payload.fileBaseName}.pdf`);
}
