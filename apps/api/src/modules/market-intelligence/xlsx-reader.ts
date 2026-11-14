import { strFromU8, unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';

/**
 * Minimal, hardened XLSX reader. It reads cached cell values (formulas are reported, never
 * evaluated), shared strings, hidden sheets and date formats. It exists because the common
 * spreadsheet packages either carry unresolved vulnerabilities or pull in large dependency trees;
 * the surface here is deliberately small:
 *
 * - the archive is size-limited (zip bombs) and only the parts that are needed are inflated,
 * - macro-enabled workbooks (vbaProject.bin) are refused,
 * - XML is parsed with a non-validating parser that never resolves external entities.
 */
export const XLSX_LIMITS = { maxFileBytes: 25 * 1024 * 1024, maxPartBytes: 60 * 1024 * 1024, maxSheets: 30, maxRowsPerSheet: 100_000, maxColumns: 200, maxCellChars: 5000 } as const;

export class WorkbookFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkbookFormatError';
  }
}

export interface RawCell {
  /** Display value: string, number, boolean or null (empty). Dates are ISO strings (YYYY-MM-DD or full ISO). */
  value: string | number | boolean | null;
  formula: string | null;
  /** True when the cell is a date (by number format). */
  isDate: boolean;
  /** True for error cells such as #REF!. */
  isError: boolean;
}

export interface RawSheet {
  name: string;
  hidden: boolean;
  /** Rows by 1-based Excel row number → cells by 0-based column. */
  rows: Map<number, Map<number, RawCell>>;
  maxRow: number;
  maxCol: number;
  formulaCount: number;
  /** Formulas whose cached value is missing (the workbook was not recalculated before saving). */
  uncachedFormulas: number;
  truncated: boolean;
}

export interface RawWorkbook {
  sheets: RawSheet[];
  date1904: boolean;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const isDateFormatCode = (code: string) => {
  const c = code.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, '').toLowerCase();
  return /[dmyhs]/.test(c) && !/^[#0,.%?_\-+() ]*$/.test(c) && !/e\+/.test(c);
};

function parseXml(xml: string, handlers: { open?: (name: string, attrs: Record<string, string>) => void; text?: (t: string) => void; close?: (name: string) => void }) {
  const parser = new SaxesParser({ xmlns: false });
  parser.on('opentag', (t) => handlers.open?.(t.name.replace(/^.*:/, ''), t.attributes as Record<string, string>));
  parser.on('text', (t) => handlers.text?.(t));
  parser.on('cdata', (t) => handlers.text?.(t));
  parser.on('closetag', (t) => handlers.close?.(t.name.replace(/^.*:/, '')));
  parser.on('error', (e) => {
    throw new WorkbookFormatError(`The workbook XML is malformed (${e.message.slice(0, 80)})`);
  });
  parser.write(xml).close();
}

/** Excel serial number → ISO date (or datetime when it has a time part). */
export function excelSerialToIso(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms = Math.round(serial * 86_400_000);
  const d = new Date(epoch + ms);
  if (Number.isNaN(d.getTime())) return null;
  return Number.isInteger(serial) ? d.toISOString().slice(0, 10) : d.toISOString().slice(0, 19) + 'Z';
}

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/[^A-Z]/gi, '').toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function readWorkbook(data: Uint8Array): RawWorkbook {
  if (data.length > XLSX_LIMITS.maxFileBytes) throw new WorkbookFormatError('The file is larger than 25 MB.');
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) throw new WorkbookFormatError('This is not an .xlsx workbook (it is not a zip archive).');
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, {
      filter: (f) => {
        total += f.originalSize;
        if (f.originalSize > XLSX_LIMITS.maxPartBytes || total > XLSX_LIMITS.maxPartBytes * 2) throw new WorkbookFormatError('The workbook expands to an unreasonable size.');
        return /^(\[Content_Types\]\.xml|xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/styles\.xml|xl\/worksheets\/[^/]+\.xml|xl\/vbaProject\.bin)$/.test(f.name);
      },
    });
  } catch (e) {
    if (e instanceof WorkbookFormatError) throw e;
    throw new WorkbookFormatError('The workbook could not be opened (corrupt or encrypted file).');
  }
  if (files['xl/vbaProject.bin']) throw new WorkbookFormatError('Macro-enabled workbooks are not accepted. Save the file as a plain .xlsx.');
  if (!files['[Content_Types].xml'] || !files['xl/workbook.xml']) throw new WorkbookFormatError('This does not look like an Excel workbook (.xlsx).');
  const text = (name: string) => (files[name] ? strFromU8(files[name]!) : null);

  // Workbook: sheet names, order, visibility and the date system.
  const sheetDefs: Array<{ name: string; rid: string; hidden: boolean }> = [];
  let date1904 = false;
  parseXml(text('xl/workbook.xml')!, {
    open: (n, a) => {
      if (n === 'workbookPr') date1904 = a.date1904 === '1' || a.date1904 === 'true';
      if (n === 'sheet' && a.name) sheetDefs.push({ name: a.name, rid: a['r:id'] ?? a.id ?? '', hidden: a.state === 'hidden' || a.state === 'veryHidden' });
    },
  });
  if (!sheetDefs.length) throw new WorkbookFormatError('The workbook has no sheets.');
  if (sheetDefs.length > XLSX_LIMITS.maxSheets) throw new WorkbookFormatError(`The workbook has more than ${XLSX_LIMITS.maxSheets} sheets.`);

  const targets = new Map<string, string>();
  const rels = text('xl/_rels/workbook.xml.rels');
  if (rels) parseXml(rels, { open: (n, a) => n === 'Relationship' && a.Id && a.Target && targets.set(a.Id, a.Target.replace(/^\/?(xl\/)?/, 'xl/')) });

  // Shared strings (rich text runs are concatenated; phonetic text is ignored).
  const shared: string[] = [];
  const ss = text('xl/sharedStrings.xml');
  if (ss) {
    let cur = '';
    let inT = false;
    let inPhonetic = false;
    parseXml(ss, {
      open: (n) => {
        if (n === 'si') cur = '';
        if (n === 'rPh') inPhonetic = true;
        if (n === 't') inT = true;
      },
      text: (t) => {
        if (inT && !inPhonetic) cur += t;
      },
      close: (n) => {
        if (n === 't') inT = false;
        if (n === 'rPh') inPhonetic = false;
        if (n === 'si') shared.push(cur);
      },
    });
  }

  // Styles → which cell formats are dates.
  const customDate = new Map<number, boolean>();
  const xfDate: boolean[] = [];
  const styles = text('xl/styles.xml');
  if (styles) {
    let inXfs = false;
    parseXml(styles, {
      open: (n, a) => {
        if (n === 'numFmt') customDate.set(Number(a.numFmtId), isDateFormatCode(a.formatCode ?? ''));
        if (n === 'cellXfs') inXfs = true;
        if (n === 'xf' && inXfs) {
          const id = Number(a.numFmtId ?? 0);
          xfDate.push(customDate.get(id) ?? BUILTIN_DATE_FORMATS.has(id));
        }
      },
      close: (n) => {
        if (n === 'cellXfs') inXfs = false;
      },
    });
  }

  const sheets: RawSheet[] = [];
  for (const def of sheetDefs) {
    const part = targets.get(def.rid) ?? `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = text(part);
    const sheet: RawSheet = { name: def.name, hidden: def.hidden, rows: new Map(), maxRow: 0, maxCol: -1, formulaCount: 0, uncachedFormulas: 0, truncated: false };
    sheets.push(sheet);
    if (!xml) continue;

    let row = 0;
    let cell: { ref: string; type: string; style: number; v: string; f: string; inline: string; hasV: boolean } | null = null;
    let field: 'v' | 'f' | 'is' | null = null;
    let nextRow = 0;
    parseXml(xml, {
      open: (n, a) => {
        if (n === 'row') {
          nextRow += 1;
          row = a.r ? Number(a.r) : nextRow;
          nextRow = row;
        } else if (n === 'c') {
          cell = { ref: a.r ?? '', type: a.t ?? 'n', style: Number(a.s ?? 0), v: '', f: '', inline: '', hasV: false };
        } else if (cell && n === 'v') {
          field = 'v';
          cell.hasV = true;
        } else if (cell && n === 'f') field = 'f';
        else if (cell && n === 't' && cell.type === 'inlineStr') field = 'is';
      },
      text: (t) => {
        if (!cell || !field) return;
        if (field === 'v') cell.v += t;
        else if (field === 'f') cell.f += t;
        else cell.inline += t;
      },
      close: (n) => {
        if (n === 'v' || n === 'f' || n === 't') field = null;
        if (n !== 'c' || !cell) return;
        const c = cell;
        cell = null;
        if (row > XLSX_LIMITS.maxRowsPerSheet) {
          sheet.truncated = true;
          return;
        }
        const col = c.ref ? colIndex(c.ref) : 0;
        if (col < 0 || col >= XLSX_LIMITS.maxColumns) return;
        let value: RawCell['value'] = null;
        let isDate = false;
        let isError = false;
        const raw = c.type === 'inlineStr' ? c.inline : c.v;
        if (c.type === 's') value = shared[Number(raw)] ?? null;
        else if (c.type === 'str' || c.type === 'inlineStr') value = raw === '' ? null : raw;
        else if (c.type === 'b') value = raw === '1';
        else if (c.type === 'e') {
          value = raw;
          isError = true;
        } else if (c.hasV && raw !== '') {
          const num = Number(raw);
          if (xfDate[c.style] && Number.isFinite(num)) {
            const iso = excelSerialToIso(num, date1904);
            value = iso ?? num;
            isDate = iso !== null;
          } else value = Number.isFinite(num) ? num : raw;
        }
        if (typeof value === 'string') value = value.length > XLSX_LIMITS.maxCellChars ? value.slice(0, XLSX_LIMITS.maxCellChars) : value;
        if (c.f) {
          sheet.formulaCount += 1;
          if (!c.hasV) sheet.uncachedFormulas += 1;
        }
        if (value === null && !c.f) return;
        let r = sheet.rows.get(row);
        if (!r) sheet.rows.set(row, (r = new Map()));
        r.set(col, { value, formula: c.f ? c.f.slice(0, 300) : null, isDate, isError });
        sheet.maxRow = Math.max(sheet.maxRow, row);
        sheet.maxCol = Math.max(sheet.maxCol, col);
      },
    });
  }
  return { sheets, date1904 };
}
