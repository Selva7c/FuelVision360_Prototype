/**
 * FuelVision 360 — Hardened Zero-Vulnerability OOXML (.xlsx) Reader & Writer
 * Backed solely by `fflate` (0 dependencies, 0 npm audit advisories).
 *
 * Security controls:
 * - Strict ZIP signature validation (rejects non-.xlsx / legacy binary .xls / corrupt files).
 * - Zip-Slip & path-traversal rejection (blocks `..`, leading `/`, `\`, null bytes).
 * - Zip-Bomb limits (max 25 MB compressed, max 250 entries, max 25 MB/entry, max 60 MB total).
 * - Prototype-pollution-proof storage (Object.create(null) / Map) and ReDoS-safe XML scanning.
 * - Full OOXML support: sharedStrings (<si><t> and rich-text <si><r><t>), inlineStr (<is>),
 *   formula cached values (<f> + <v>), numeric precision, and Excel serial dates.
 */
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';

export interface OoxmlCell {
  /** Raw parsed cell value (number, string, or boolean) */
  v: string | number | boolean;
  /** Optional formula expression when cell contains `<f>...</f>` */
  f?: string;
  /** Cell data type indicator ('n' | 's' | 'b') */
  t: 'n' | 's' | 'b';
}

export interface OoxmlWorksheet {
  name: string;
  /** Direct address map (e.g. "C15" -> { v: 102.63, t: 'n' }) created with null prototype */
  cells: Record<string, OoxmlCell>;
  /** Column widths in character units (used during export) */
  colWidths?: number[];
  /** Ordered 2D array of rows (populated when built via `createOoxmlWorkbookFromAoa`) */
  rows?: Array<Array<string | number | boolean | null | undefined>>;
}

export interface OoxmlWorkbook {
  SheetNames: string[];
  Sheets: Record<string, OoxmlWorksheet>;
}

const MAX_COMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 250;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;

function xmlEscape(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnescape(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const code = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        }
        if (entity.startsWith('#')) {
          const code = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        }
        return '';
      }
    }
  });
}

function colIndexToLetters(colIdxZeroBased: number): string {
  let n = colIdxZeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseAttributes(tagHeader: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = /([A-Za-z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(tagHeader)) !== null) {
    attrs.set(match[1], xmlUnescape(match[2] ?? match[3] ?? ''));
  }
  return attrs;
}

function extractConcatenatedTextNodes(fragment: string): string {
  let out = '';
  let idx = 0;
  while (idx < fragment.length) {
    const open = fragment.indexOf('<t', idx);
    if (open === -1) break;
    const afterName = fragment.charCodeAt(open + 2);
    // Must be `<t>` or `<t ...>` (not `<tab>` etc.)
    if (afterName !== 62 && afterName !== 32 && afterName !== 9 && afterName !== 10 && afterName !== 13 && afterName !== 47) {
      idx = open + 2;
      continue;
    }
    const gt = fragment.indexOf('>', open + 2);
    if (gt === -1) break;
    if (fragment.charCodeAt(gt - 1) === 47) {
      // Self-closing `<t/>`
      idx = gt + 1;
      continue;
    }
    const close = fragment.indexOf('</t>', gt + 1);
    if (close === -1) break;
    out += xmlUnescape(fragment.slice(gt + 1, close));
    idx = close + 4;
  }
  return out;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let idx = 0;
  while (idx < xml.length) {
    const open = xml.indexOf('<si', idx);
    if (open === -1) break;
    const nextChar = xml.charCodeAt(open + 3);
    if (nextChar !== 62 && nextChar !== 32 && nextChar !== 9 && nextChar !== 10 && nextChar !== 13) {
      idx = open + 3;
      continue;
    }
    const gt = xml.indexOf('>', open + 3);
    if (gt === -1) break;
    const close = xml.indexOf('</si>', gt + 1);
    if (close === -1) break;
    strings.push(extractConcatenatedTextNodes(xml.slice(gt + 1, close)));
    idx = close + 5;
  }
  return strings;
}

function parseWorkbookRelationships(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  let idx = 0;
  while (idx < xml.length) {
    const open = xml.indexOf('<Relationship', idx);
    if (open === -1) break;
    const gt = xml.indexOf('>', open + 13);
    if (gt === -1) break;
    const attrs = parseAttributes(xml.slice(open + 13, gt));
    const id = attrs.get('Id');
    const target = attrs.get('Target');
    if (id && target) {
      map.set(id, target);
    }
    idx = gt + 1;
  }
  return map;
}

function parseWorkbookSheets(xml: string): Array<{ name: string; relId: string }> {
  const sheets: Array<{ name: string; relId: string }> = [];
  let idx = 0;
  while (idx < xml.length) {
    const open = xml.indexOf('<sheet', idx);
    if (open === -1) break;
    const nextChar = xml.charCodeAt(open + 6);
    if (nextChar !== 32 && nextChar !== 9 && nextChar !== 10 && nextChar !== 13) {
      idx = open + 6;
      continue;
    }
    const gt = xml.indexOf('>', open + 6);
    if (gt === -1) break;
    const attrs = parseAttributes(xml.slice(open + 6, gt));
    const name = attrs.get('name');
    const relId = attrs.get('r:id') || attrs.get('id');
    if (name && relId) {
      sheets.push({ name, relId });
    }
    idx = gt + 1;
  }
  return sheets;
}

function normalizeWorksheetZipPath(target: string): string {
  const cleaned = target.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.startsWith('xl/')) return cleaned;
  return `xl/${cleaned.replace(/^\.\//, '')}`;
}

function parseWorksheetXml(sheetName: string, xml: string, sharedStrings: string[]): OoxmlWorksheet {
  const cells: Record<string, OoxmlCell> = Object.create(null);
  let idx = 0;

  while (idx < xml.length) {
    const open = xml.indexOf('<c', idx);
    if (open === -1) break;
    const afterName = xml.charCodeAt(open + 2);
    if (afterName !== 32 && afterName !== 62 && afterName !== 9 && afterName !== 10 && afterName !== 13) {
      idx = open + 2;
      continue;
    }
    const gt = xml.indexOf('>', open + 2);
    if (gt === -1) break;

    const selfClosing = xml.charCodeAt(gt - 1) === 47;
    const attrStr = xml.slice(open + 2, selfClosing ? gt - 1 : gt);
    const attrs = parseAttributes(attrStr);
    const ref = attrs.get('r');
    const cellType = attrs.get('t') || 'n';

    if (selfClosing) {
      idx = gt + 1;
      continue;
    }

    const close = xml.indexOf('</c>', gt + 1);
    if (close === -1) break;
    const body = xml.slice(gt + 1, close);
    idx = close + 4;

    if (!ref || !/^[A-Z]{1,3}\d{1,7}$/.test(ref)) {
      continue;
    }

    // Optional formula `<f>...</f>`
    let formula: string | undefined;
    const fOpen = body.indexOf('<f');
    if (fOpen !== -1) {
      const fGt = body.indexOf('>', fOpen + 2);
      const fClose = fGt !== -1 ? body.indexOf('</f>', fGt + 1) : -1;
      if (fGt !== -1 && fClose !== -1 && body.charCodeAt(fGt - 1) !== 47) {
        formula = xmlUnescape(body.slice(fGt + 1, fClose));
      }
    }

    if (cellType === 'inlineStr') {
      const isOpen = body.indexOf('<is');
      const isClose = isOpen !== -1 ? body.indexOf('</is>', isOpen) : -1;
      const text = isOpen !== -1 && isClose !== -1 ? extractConcatenatedTextNodes(body.slice(isOpen, isClose)) : '';
      cells[ref] = { v: text, t: 's', ...(formula ? { f: formula } : {}) };
      continue;
    }

    const vOpen = body.indexOf('<v');
    if (vOpen === -1) continue;
    const vGt = body.indexOf('>', vOpen + 2);
    if (vGt === -1 || body.charCodeAt(vGt - 1) === 47) continue;
    const vClose = body.indexOf('</v>', vGt + 1);
    if (vClose === -1) continue;
    const rawVal = xmlUnescape(body.slice(vGt + 1, vClose));

    if (cellType === 's') {
      const sIdx = Number.parseInt(rawVal, 10);
      const resolved = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
      cells[ref] = { v: resolved, t: 's', ...(formula ? { f: formula } : {}) };
    } else if (cellType === 'b') {
      cells[ref] = { v: rawVal === '1' || rawVal.toLowerCase() === 'true', t: 'b', ...(formula ? { f: formula } : {}) };
    } else if (cellType === 'str' || cellType === 'e') {
      cells[ref] = { v: rawVal, t: 's', ...(formula ? { f: formula } : {}) };
    } else {
      const num = Number(rawVal);
      if (rawVal !== '' && Number.isFinite(num)) {
        cells[ref] = { v: num, t: 'n', ...(formula ? { f: formula } : {}) };
      } else {
        cells[ref] = { v: rawVal, t: 's', ...(formula ? { f: formula } : {}) };
      }
    }
  }

  return { name: sheetName, cells };
}

function assertSafeZipEntryName(name: string): void {
  if (!name || name.includes('\0') || name.startsWith('/') || name.includes('\\')) {
    throw new Error(`Unsafe workbook archive entry path detected: "${name}"`);
  }
  const parts = name.split('/');
  if (parts.some((p) => p === '..')) {
    throw new Error(`Path traversal entry detected inside workbook archive: "${name}"`);
  }
}

/**
 * Safely parses an Office Open XML (`.xlsx`) buffer with strict Zip-Slip, Zip-Bomb,
 * and structural validation.
 */
export function readOoxmlWorkbook(input: ArrayBuffer | Uint8Array): OoxmlWorkbook {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 4) {
    throw new Error('Invalid workbook: file is empty or truncated.');
  }
  if (bytes.byteLength > MAX_COMPRESSED_BYTES) {
    throw new Error(`Workbook exceeds maximum allowed compressed size (${MAX_COMPRESSED_BYTES / (1024 * 1024)} MB).`);
  }
  // Standard ZIP Local File Header signature: PK\x03\x04
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('Invalid or unsupported workbook format: expected a valid .xlsx (Office Open XML) archive.');
  }

  let entryCount = 0;
  let totalUncompressed = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter(file) {
        entryCount += 1;
        if (entryCount > MAX_ZIP_ENTRIES) {
          throw new Error(`Workbook archive exceeds maximum entry limit (${MAX_ZIP_ENTRIES}).`);
        }
        assertSafeZipEntryName(file.name);
        if (file.originalSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
          throw new Error(`Workbook archive entry "${file.name}" exceeds maximum uncompressed size limit.`);
        }
        totalUncompressed += file.originalSize;
        if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          throw new Error('Workbook archive exceeds maximum total uncompressed size limit (Zip-Bomb protection).');
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof Error && /Unsafe|Path traversal|maximum|Invalid/.test(err.message)) {
      throw err;
    }
    throw new Error(`Unable to decompress .xlsx workbook archive: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Case-insensitive lookup map for archive entries
  const entryMap = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(files)) {
    assertSafeZipEntryName(k);
    entryMap.set(k.toLowerCase(), v);
  }

  const workbookXmlBytes = entryMap.get('xl/workbook.xml');
  const relsXmlBytes = entryMap.get('xl/_rels/workbook.xml.rels');
  if (!workbookXmlBytes || !relsXmlBytes) {
    throw new Error('Malformed .xlsx workbook: missing xl/workbook.xml or xl/_rels/workbook.xml.rels.');
  }

  const sharedStringsBytes = entryMap.get('xl/sharedstrings.xml');
  const sharedStrings = sharedStringsBytes ? parseSharedStrings(strFromU8(sharedStringsBytes)) : [];
  const rels = parseWorkbookRelationships(strFromU8(relsXmlBytes));
  const sheetDefs = parseWorkbookSheets(strFromU8(workbookXmlBytes));

  if (sheetDefs.length === 0) {
    throw new Error('Malformed .xlsx workbook: no worksheets declared in xl/workbook.xml.');
  }

  const SheetNames: string[] = [];
  const Sheets: Record<string, OoxmlWorksheet> = Object.create(null);

  for (const def of sheetDefs) {
    const target = rels.get(def.relId);
    if (!target) continue;
    const normalizedPath = normalizeWorksheetZipPath(target).toLowerCase();
    const sheetBytes = entryMap.get(normalizedPath);
    if (!sheetBytes) continue;
    const ws = parseWorksheetXml(def.name, strFromU8(sheetBytes), sharedStrings);
    SheetNames.push(def.name);
    Sheets[def.name] = ws;
  }

  if (SheetNames.length === 0) {
    throw new Error('Malformed .xlsx workbook: worksheet XML entries could not be resolved.');
  }

  return { SheetNames, Sheets };
}

/**
 * Converts an Excel 1900-epoch serial date number (e.g., 46373 -> '2026-12-17') to YYYY-MM-DD.
 */
export function excelSerialToIsoDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1) return '';
  // Excel's 1900 leap year bug: serial 60 represents non-existent 1900-02-29
  const adjustedDays = serial >= 60 ? Math.floor(serial) - 1 : Math.floor(serial);
  const utcMs = Date.UTC(1899, 11, 31) + adjustedDays * 86400000;
  return new Date(utcMs).toISOString().slice(0, 10);
}

export function getCellNumber(sheet: OoxmlWorksheet, addr: string): number {
  const cell = sheet.cells[addr];
  if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return 0;
  const n = typeof cell.v === 'number' ? cell.v : Number(cell.v);
  return Number.isFinite(n) ? n : 0;
}

export function getCellString(sheet: OoxmlWorksheet, addr: string): string {
  const cell = sheet.cells[addr];
  if (!cell || cell.v === undefined || cell.v === null) return '';
  return String(cell.v).trim();
}

export function getCellFormula(sheet: OoxmlWorksheet, addr: string): string | undefined {
  return sheet.cells[addr]?.f;
}

/**
 * Builds an in-memory `OoxmlWorkbook` from one or more 2D sheet arrays (AOA)
 * or explicit cell maps (useful for exports and structured tests).
 */
export function createOoxmlWorkbookFromSheets(
  sheets: Array<{
    name: string;
    rows?: Array<Array<string | number | boolean | null | undefined>>;
    cells?: Record<string, OoxmlCell>;
    colWidths?: number[];
  }>
): OoxmlWorkbook {
  const SheetNames: string[] = [];
  const Sheets: Record<string, OoxmlWorksheet> = Object.create(null);

  for (const s of sheets) {
    const safeName = s.name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet1';
    const cells: Record<string, OoxmlCell> = Object.create(null);

    if (s.rows) {
      for (let rIdx = 0; rIdx < s.rows.length; rIdx++) {
        const row = s.rows[rIdx];
        if (!row) continue;
        for (let cIdx = 0; cIdx < row.length; cIdx++) {
          const val = row[cIdx];
          if (val === undefined || val === null || val === '') continue;
          const ref = `${colIndexToLetters(cIdx)}${rIdx + 1}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            cells[ref] = { v: val, t: 'n' };
          } else if (typeof val === 'boolean') {
            cells[ref] = { v: val, t: 'b' };
          } else {
            cells[ref] = { v: String(val), t: 's' };
          }
        }
      }
    }

    if (s.cells) {
      for (const [ref, cell] of Object.entries(s.cells)) {
        if (/^[A-Z]{1,3}\d{1,7}$/.test(ref)) {
          cells[ref] = { ...cell };
        }
      }
    }

    SheetNames.push(safeName);
    Sheets[safeName] = {
      name: safeName,
      cells,
      colWidths: s.colWidths,
      rows: s.rows,
    };
  }

  return { SheetNames, Sheets };
}

function splitCellRef(ref: string): { col: string; row: number } {
  const m = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
  if (!m) return { col: 'A', row: 1 };
  return { col: m[1], row: Number.parseInt(m[2], 10) };
}

function colLettersToIndex(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i++) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n;
}

function buildWorksheetXml(ws: OoxmlWorksheet): string {
  const rowMap = new Map<number, Array<{ colIdx: number; ref: string; cell: OoxmlCell }>>();
  for (const [ref, cell] of Object.entries(ws.cells)) {
    const { col, row } = splitCellRef(ref);
    const list = rowMap.get(row) ?? [];
    list.push({ colIdx: colLettersToIndex(col), ref, cell });
    rowMap.set(row, list);
  }

  const sortedRows = Array.from(rowMap.entries()).sort((a, b) => a[0] - b[0]);

  let colsXml = '';
  if (ws.colWidths && ws.colWidths.length > 0) {
    colsXml =
      '<cols>' +
      ws.colWidths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(8, Math.round(w))}" customWidth="1"/>`)
        .join('') +
      '</cols>';
  }

  const rowChunks: string[] = [];
  for (const [rowNum, entries] of sortedRows) {
    entries.sort((a, b) => a.colIdx - b.colIdx);
    const cellChunks: string[] = [];
    for (const { ref, cell } of entries) {
      const fTag = cell.f ? `<f>${xmlEscape(cell.f)}</f>` : '';
      if (cell.t === 'n' && typeof cell.v === 'number' && Number.isFinite(cell.v)) {
        cellChunks.push(`<c r="${ref}">${fTag}<v>${cell.v}</v></c>`);
      } else if (cell.t === 'b') {
        cellChunks.push(`<c r="${ref}" t="b">${fTag}<v>${cell.v ? '1' : '0'}</v></c>`);
      } else {
        const text = xmlEscape(String(cell.v ?? ''));
        if (cell.f) {
          cellChunks.push(`<c r="${ref}" t="str">${fTag}<v>${text}</v></c>`);
        } else {
          cellChunks.push(`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`);
        }
      }
    }
    rowChunks.push(`<row r="${rowNum}">${cellChunks.join('')}</row>`);
  }

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    colsXml +
    '<sheetData>' +
    rowChunks.join('') +
    '</sheetData>' +
    '</worksheet>'
  );
}

/**
 * Serializes an `OoxmlWorkbook` into a standard `.xlsx` (ZIP + OOXML) binary Uint8Array
 * compatible with Microsoft Excel, Google Sheets, and LibreOffice Calc.
 */
export function writeOoxmlWorkbookBytes(wb: OoxmlWorkbook): Uint8Array {
  const entries: Record<string, Uint8Array> = {};

  const sheetOverrides: string[] = [];
  const wbSheetsXml: string[] = [];
  const wbRelsXml: string[] = [];

  wb.SheetNames.forEach((name, idx) => {
    const sheetNum = idx + 1;
    const relId = `rId${sheetNum}`;
    const ws = wb.Sheets[name];
    sheetOverrides.push(
      `<Override PartName="/xl/worksheets/sheet${sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    );
    wbSheetsXml.push(`<sheet name="${xmlEscape(name)}" sheetId="${sheetNum}" r:id="${relId}"/>`);
    wbRelsXml.push(
      `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNum}.xml"/>`
    );
    entries[`xl/worksheets/sheet${sheetNum}.xml`] = strToU8(buildWorksheetXml(ws));
  });

  const styleRelId = `rId${wb.SheetNames.length + 1}`;
  wbRelsXml.push(
    `<Relationship Id="${styleRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  );

  entries['[Content_Types].xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheetOverrides.join('') +
      '</Types>'
  );

  entries['_rels/.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'
  );

  entries['xl/workbook.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${wbSheetsXml.join('')}</sheets>` +
      '</workbook>'
  );

  entries['xl/_rels/workbook.xml.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      wbRelsXml.join('') +
      '</Relationships>'
  );

  entries['xl/styles.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
      '</styleSheet>'
  );

  return zipSync(entries, { level: 6 });
}
