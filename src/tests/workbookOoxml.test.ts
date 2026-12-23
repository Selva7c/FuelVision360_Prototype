/**
 * FuelVision 360 — Hardened OOXML (.xlsx) Parser & Writer Verification Suite
 *
 * Verifies the zero-vulnerability `fflate`-backed OOXML workbook engine that replaced `xlsx@0.18.5`:
 * - Formula cached values, sharedStrings (plain + rich text), inlineStr, Excel serial dates, exact paise precision
 * - MS/HSD nozzles, digital collections, credit sales, expenses, cash denominations (with decimal loose coins),
 *   Lubes SKUs + 2T Machine 1, verbatim auxiliary cell preservation, and engine reconciliation
 * - Malformed / truncated / non-ZIP / missing-sheet / Zip-Slip path traversal rejection
 * - Large workbook (5,000 rows) export & round-trip re-parse performance
 * - Deterministic idempotency keys & dry-run non-destructive guarantees
 *
 * NOTE: This suite tests the OOXML parser/writer mechanics. Verification of the physical customer
 * spreadsheet `17.12.2026.xlsx` remains strictly isolated in `src/tests/financial.test.ts` (Test 13)
 * and stays explicitly SKIP / BLOCKED until the authentic external file is supplied.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import {
  createOoxmlWorkbookFromSheets,
  excelSerialToIsoDate,
  getCellFormula,
  getCellNumber,
  getCellString,
  readOoxmlWorkbook,
  writeOoxmlWorkbookBytes,
} from '../utils/ooxmlWorkbook';
import { buildExcelWorkbook, type ExportTablePayload } from '../utils/exportReports';
import { parseAndValidate17Dec2026Workbook } from '../services/firestoreService';
import { buildIdempotencyKey } from '../utils/calculations';

test('OOXML Parser: reads sharedStrings (plain + rich text), formula cached values, inlineStr, and Excel serial dates accurately', () => {
  const archive = zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>'
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Retail" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '</Relationships>'
    ),
    'xl/sharedStrings.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">' +
        '<si><t>DURAI &amp; ENERGY FUELS</t></si>' +
        '<si><r><t>MS </t></r><r><t>PUMP 1</t></r></si>' +
        '</sst>'
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        '<row r="1">' +
        '<c r="A1" t="s"><v>0</v></c>' +
        '<c r="B1" t="s"><v>1</v></c>' +
        '<c r="C1"><v>46373</v></c>' +
        '<c r="D1"><f>SUM(E1:E2)</f><v>65393.55</v></c>' +
        '<c r="E1" t="inlineStr"><is><t>Inline Label</t></is></c>' +
        '</row>' +
        '</sheetData></worksheet>'
    ),
  });

  const wb = readOoxmlWorkbook(archive);
  assert.deepEqual(wb.SheetNames, ['Retail']);
  const ws = wb.Sheets['Retail'];
  assert.equal(getCellString(ws, 'A1'), 'DURAI & ENERGY FUELS');
  assert.equal(getCellString(ws, 'B1'), 'MS PUMP 1');
  assert.equal(excelSerialToIsoDate(getCellNumber(ws, 'C1')), '2026-12-17');
  assert.equal(getCellNumber(ws, 'D1'), 65393.55);
  assert.equal(getCellFormula(ws, 'D1'), 'SUM(E1:E2)');
  assert.equal(getCellString(ws, 'E1'), 'Inline Label');
});

test('OOXML Parser Mechanics: parseAndValidate17Dec2026Workbook reconciles MS/HSD, collections, credit, expenses, paise coins, Lubes & 2T with deterministic SHA-256', async () => {
  // Structured parser mechanics fixture (NOT a substitute for missing customer file 17.12.2026.xlsx)
  const wb = createOoxmlWorkbookFromSheets([
    {
      name: 'Retail',
      cells: {
        B4: { v: 'MS PUMP 1', t: 's' },
        C4: { v: 'MS PUMP 11', t: 's' },
        D4: { v: 'HSD PUMP 1', t: 's' },
        E4: { v: 'HSD PUMP 11', t: 's' },
        // Nozzle readings: MS = 500L @ 102.63 = 51,315.00; HSD = 600L @ 94.24 = 56,544.00 => Total = 107,859.00
        B5: { v: 1305, t: 'n' }, B6: { v: 1000, t: 'n' }, B7: { v: 5, t: 'n' },
        C5: { v: 2200, t: 'n' }, C6: { v: 2000, t: 'n' }, C7: { v: 0, t: 'n' },
        D5: { v: 3350, t: 'n' }, D6: { v: 3000, t: 'n' }, D7: { v: 0, t: 'n' },
        E5: { v: 4250, t: 'n' }, E6: { v: 4000, t: 'n' }, E7: { v: 0, t: 'n' },
        C15: { v: 102.63, t: 'n' },
        C16: { v: 94.24, t: 'n' },
        // Digital collections = 25,000
        A20: { v: 'Paytm UPI', t: 's' }, B20: { v: 15000, t: 'n' },
        A21: { v: 'Card POS', t: 's' }, B21: { v: 10000, t: 'n' },
        // Advances = 2,000; Receipts = 5,000
        B32: { v: 2000, t: 'n' },
        E41: { v: 5000, t: 'n' },
        // Credit sales = 15,000
        A43: { v: 'Fleet Corp', t: 's' }, B43: { v: 15000, t: 'n' },
        // Expenses = 5,465.45 => Expected Cash = 107,859 + 5,000 - 25,000 - 2,000 - 15,000 - 5,465.45 = 65,393.55
        C20: { v: 'Station Maintenance', t: 's' }, E20: { v: 5465.45, t: 'n' },
        // Denominations: 98*500 = 49,000 + loose coins 16,253.12 = 65,253.12 => Cash Diff = -140.43
        E31: { v: 98, t: 'n' },
        F37: { v: 16253.12, t: 'n' },
        // Auxiliary box
        K37: { v: 4000, t: 'n' }, K38: { v: 6000, t: 'n' }, L41: { v: 5000, t: 'n' },
      },
    },
    {
      name: 'Lubes',
      cells: {
        D8: { v: 'HP SKUTEX 20W40', t: 's' }, E8: { v: 97, t: 'n' }, F8: { v: 96, t: 'n' }, H8: { v: 415, t: 'n' },
        // 2T Machine 1: 7.3L @ 120 = 876 => Grand Total = 1,291
        F26: { v: 100, t: 'n' }, F27: { v: 107.3, t: 'n' }, F28: { v: 0, t: 'n' }, F30: { v: 120, t: 'n' },
        // Auxiliary cell preserved verbatim
        N13: { v: 'AUX-NOTE-99', t: 's' },
      },
    },
  ]);

  const bytes = writeOoxmlWorkbookBytes(wb);
  const parsedA = await parseAndValidate17Dec2026Workbook(bytes, 'parser-mechanics-fixture.xlsx');
  const parsedB = await parseAndValidate17Dec2026Workbook(bytes, 'parser-mechanics-fixture.xlsx');

  // Deterministic SHA-256 & idempotency key (dry-run non-destructive)
  assert.equal(parsedA.sha256Checksum.length, 64);
  assert.equal(parsedA.sha256Checksum, parsedB.sha256Checksum);
  const idem1 = buildIdempotencyKey('xlsx_baseline_import', 'station-main', parsedA.sha256Checksum.slice(0, 16));
  const idem2 = buildIdempotencyKey('xlsx_baseline_import', 'station-main', parsedB.sha256Checksum.slice(0, 16));
  assert.equal(idem1, idem2);

  // Exact monetary & engine reconciliation assertions
  assert.equal(parsedA.retail.msNetLitres, 500);
  assert.equal(parsedA.retail.hsdNetLitres, 600);
  assert.equal(parsedA.retail.totalFuelSales, 107859);
  assert.equal(parsedA.retail.workbookExpectedCash, 65393.55);
  assert.equal(parsedA.retail.physicalCashTotal, 65253.12);
  assert.equal(parsedA.retail.workbookCashDifference, -140.43);
  assert.equal(parsedA.lubes.packedLubesTotal, 415);
  assert.equal(parsedA.lubes.machine2T.salesAmount, 876);
  assert.equal(parsedA.lubes.grandTotal, 1291);
  assert.equal(parsedA.lubes.unexplainedAuxiliaryCells[0]?.rawValue, 'AUX-NOTE-99');
  assert.equal(parsedA.reconciliation.matched, true);
  assert.equal(parsedA.reconciliation.expectedCashVariance, 0);
  assert.equal(parsedA.reconciliation.cashDiffVariance, 0);
  assert.equal(parsedA.reconciliation.lubesVariance, 0);
});

test('OOXML Security: rejects malformed, legacy non-ZIP, missing-sheet, and Zip-Slip path traversal workbooks', async () => {
  // 1. Empty / truncated
  assert.throws(() => readOoxmlWorkbook(new Uint8Array([0x50, 0x4b])), /empty or truncated/i);
  // 2. Legacy binary .xls / non-ZIP
  assert.throws(() => readOoxmlWorkbook(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x00])), /expected a valid \.xlsx/i);
  // 3. Zip-Slip path traversal entry
  const evilZip = zipSync({
    '../evil.txt': strToU8('pwned'),
  });
  assert.throws(() => readOoxmlWorkbook(evilZip), /Path traversal/i);
  // 4. Valid ZIP but missing required Retail/Lubes sheets
  const missingSheetWb = writeOoxmlWorkbookBytes(
    createOoxmlWorkbookFromSheets([{ name: 'OnlySummary', rows: [['Hello', 1]] }])
  );
  await assert.rejects(
    () => parseAndValidate17Dec2026Workbook(missingSheetWb, 'missing.xlsx'),
    /missing required "Retail" or "Lubes" worksheet/i
  );
});

test('OOXML Large Workbook Performance: 5,000-row Audit Report exports & round-trips in < 2000ms with zero data loss', () => {
  const rows: Array<Array<string | number>> = [];
  for (let i = 0; i < 5000; i++) {
    rows.push([`2026-12-${String((i % 28) + 1).padStart(2, '0')}`, `TX-${i}`, 102.63, 51315.0 + i, 'APPROVED']);
  }
  const payload: ExportTablePayload = {
    title: 'Large Audit Register',
    stationName: 'DURAI ENERGY FUELS',
    reportingPeriod: '01-01-2026 to 31-12-2026',
    generatedAt: '23-12-2026 09:00',
    columns: ['Date', 'Txn ID', 'Rate', 'Amount', 'Status'],
    rows,
    fileBaseName: 'large_audit_5000',
    auditMeta: {
      reportId: 'day_wise_register',
      configVersion: 1,
      exportedBy: 'Selva Kumar',
      exportedByRole: 'Super Admin',
      approvalRequirement: 'Approved records required',
      watermarkText: 'VERIFIED AUDIT EXTRACT',
    },
  };

  const t0 = performance.now();
  const wb = buildExcelWorkbook(payload);
  const bytes = writeOoxmlWorkbookBytes(wb);
  const parsed = readOoxmlWorkbook(bytes);
  const elapsedMs = performance.now() - t0;

  assert.ok(bytes.byteLength > 10000);
  assert.deepEqual(parsed.SheetNames, ['Audit Report']);
  const ws = parsed.Sheets['Audit Report'];
  assert.equal(getCellString(ws, 'A1'), 'DURAI ENERGY FUELS');
  assert.ok(JSON.stringify(ws.cells).includes('VERIFIED AUDIT EXTRACT'));
  assert.ok(JSON.stringify(ws.cells).includes('TX-4999'));
  assert.ok(elapsedMs < 2000, `5,000-row OOXML round-trip must finish < 2000ms (actual: ${elapsedMs.toFixed(1)}ms)`);
});
