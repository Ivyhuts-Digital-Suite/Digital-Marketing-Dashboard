import { createHash } from 'node:crypto';
import { MARKET_FIELDS, MARKET_FIELD_SYNONYMS, MARKET_LIMITS, normalizeHeader, slugify, type MarketField } from '@mp/shared';
import type { RawCell, RawSheet } from './xlsx-reader';

export interface SheetMappingOverride {
  /** 1-based Excel row of the header. */
  headerRow?: number;
  /** Column index (0-based, as a string key) → field, or null to keep the column only as extra data. */
  columns?: Record<string, MarketField | null>;
  /** Use the sheet name as the brand (for workbooks with one sheet per brand). */
  brandFromSheet?: boolean;
  skip?: boolean;
}
export type MappingOverrides = Record<string, SheetMappingOverride>;

export interface ColumnPlan {
  index: number;
  header: string;
  field: MarketField | null;
  /** How the field was chosen. */
  source: 'auto' | 'manual' | 'none';
  samples: string[];
}

export interface SheetPlan {
  name: string;
  hidden: boolean;
  headerRow: number | null;
  columns: ColumnPlan[];
  brandFromSheet: boolean;
  skipped: boolean;
  reason: string | null;
  warnings: string[];
  rowCount: number;
  formulaCount: number;
  uncachedFormulas: number;
}

export interface ParsedRecord {
  sheet: string;
  row: number;
  brand: string | null;
  brandKey: string;
  fields: Partial<Record<MarketField, string>>;
  startDate: string | null;
  endDate: string | null;
  observedAt: string | null;
  extra: Record<string, string>;
  /** Fields whose value was inferred rather than read from the cell (e.g. a brand carried down from a merged cell). */
  inferred: MarketField[];
  fingerprint: string;
  /** Other rows with identical content (kept as provenance, not as separate records). */
  alsoAt: Array<{ sheet: string; row: number }>;
}

export interface ExtractResult {
  records: ParsedRecord[];
  errors: Array<{ sheet: string; row: number; message: string }>;
  skippedRows: number;
  duplicates: number;
  warnings: string[];
}

const GENERIC_SHEETS = /^(sheet\d*|data|ads|all|master|main|database|db|list|raw|export|summary|overview|index|readme|notes?)$/i;
const SYNONYM_INDEX = new Map<string, MarketField>();
for (const field of MARKET_FIELDS) for (const s of MARKET_FIELD_SYNONYMS[field]) if (!SYNONYM_INDEX.has(s)) SYNONYM_INDEX.set(s, field);

const textOf = (c: RawCell | undefined): string => {
  if (!c || c.value === null) return '';
  if (c.isError) return '';
  if (typeof c.value === 'string') return c.value.replace(/\s+/g, ' ').trim();
  return String(c.value);
};

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const monthOf = (name: string): number | undefined => MONTHS[name.slice(0, 3).toLowerCase()];
const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 1990 && y <= 2100 ? dt.toISOString().slice(0, 10) : null;
};

/** Parses an unambiguous date. Day/month order of purely numeric slash dates is never guessed. */
export function parseDate(raw: string): { date: string | null; ambiguous: boolean } {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return { date: iso(Number(m[1]), Number(m[2]), Number(m[3])), ambiguous: false };
  m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) return { date: iso(Number(m[1]), Number(m[2]), Number(m[3])), ambiguous: false };
  m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})\.?[\s,-]+(\d{4})$/.exec(s);
  if (m && monthOf(m[2]!)) return { date: iso(Number(m[3]), monthOf(m[2]!)!, Number(m[1])), ambiguous: false };
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m && monthOf(m[1]!)) return { date: iso(Number(m[3]), monthOf(m[1]!)!, Number(m[2])), ambiguous: false };
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) return { date: iso(Number(m[3]), b, a), ambiguous: false };
    if (b > 12 && a <= 12) return { date: iso(Number(m[3]), a, b), ambiguous: false };
    if (a === b) return { date: iso(Number(m[3]), a, b), ambiguous: false };
    return { date: null, ambiguous: true };
  }
  m = /^(\d{4})-(\d{1,2})$/.exec(s);
  if (m) return { date: iso(Number(m[1]), Number(m[2]), 1), ambiguous: false };
  return { date: null, ambiguous: false };
}

/** Picks the header row and maps columns to fields; every other column is kept as extra data. */
export function planSheet(sheet: RawSheet, override: SheetMappingOverride = {}): SheetPlan {
  const base = { name: sheet.name, hidden: sheet.hidden, columns: [] as ColumnPlan[], brandFromSheet: false, skipped: false, reason: null as string | null, warnings: [] as string[], rowCount: 0, formulaCount: sheet.formulaCount, uncachedFormulas: sheet.uncachedFormulas, headerRow: null as number | null };
  if (override.skip) return { ...base, skipped: true, reason: 'Skipped by an administrator.' };
  if (sheet.maxRow === 0) return { ...base, skipped: true, reason: 'The sheet is empty.' };

  const rowNumbers = [...sheet.rows.keys()].sort((a, b) => a - b);
  let headerRow = override.headerRow ?? null;
  if (headerRow === null) {
    let best = { row: 0, score: 0 };
    for (const r of rowNumbers.slice(0, 15)) {
      const cells = [...(sheet.rows.get(r)?.values() ?? [])];
      const score = cells.filter((c) => typeof c.value === 'string' && SYNONYM_INDEX.has(normalizeHeader(c.value))).length;
      if (score > best.score) best = { row: r, score };
    }
    if (best.score >= 2) headerRow = best.row;
    else {
      const first = rowNumbers.find((r) => [...(sheet.rows.get(r)?.values() ?? [])].filter((c) => typeof c.value === 'string' && String(c.value).trim()).length >= 3);
      if (first !== undefined) {
        headerRow = first;
        base.warnings.push(`No recognizable column names were found; row ${first} was used as the header. Check the column mapping.`);
      }
    }
  }
  if (headerRow === null) return { ...base, skipped: true, reason: 'No header row could be identified. Set the header row manually.' };

  const headerCells = sheet.rows.get(headerRow) ?? new Map<number, RawCell>();
  const used = new Set<MarketField>();
  const columns: ColumnPlan[] = [];
  const dataRows = rowNumbers.filter((r) => r > headerRow!);
  for (const [index, cell] of [...headerCells.entries()].sort((a, b) => a[0] - b[0])) {
    const header = textOf(cell);
    if (!header) continue;
    const manual = override.columns && Object.prototype.hasOwnProperty.call(override.columns, String(index)) ? override.columns[String(index)] : undefined;
    let field: MarketField | null = null;
    let source: ColumnPlan['source'] = 'none';
    if (manual !== undefined) {
      field = manual;
      source = manual ? 'manual' : 'none';
    } else {
      const auto = SYNONYM_INDEX.get(normalizeHeader(header)) ?? null;
      if (auto && !used.has(auto)) {
        field = auto;
        source = 'auto';
      } else if (auto) base.warnings.push(`Column "${header}" also looks like "${auto}" but another column already provides it; it is kept as extra data.`);
    }
    if (field) used.add(field);
    const samples: string[] = [];
    for (const r of dataRows) {
      const t = textOf(sheet.rows.get(r)?.get(index));
      if (t) samples.push(t.slice(0, 80));
      if (samples.length >= MARKET_LIMITS.previewRows) break;
    }
    columns.push({ index, header: header.slice(0, 120), field, source, samples });
  }
  const hasBrand = columns.some((c) => c.field === 'brand');
  const brandFromSheet = override.brandFromSheet ?? (!hasBrand && !GENERIC_SHEETS.test(sheet.name.trim()));
  if (!hasBrand && brandFromSheet) base.warnings.push(`No brand column: the sheet name "${sheet.name}" is used as the brand.`);
  if (!hasBrand && !brandFromSheet) base.warnings.push('No brand column was found and the sheet name is generic; records will have no brand.');
  if (!columns.length) return { ...base, headerRow, skipped: true, reason: 'The header row has no column names.' };
  if (sheet.hidden) base.warnings.push('This sheet is hidden in the workbook.');
  if (sheet.uncachedFormulas) base.warnings.push(`${sheet.uncachedFormulas} formula cell(s) have no stored result (the file was saved without recalculating); they are imported as empty.`);
  if (sheet.formulaCount) base.warnings.push(`${sheet.formulaCount} cell(s) contain formulas; their stored results are imported, formulas are not evaluated.`);
  return { ...base, headerRow, columns, brandFromSheet, rowCount: dataRows.length };
}

/** Header text becomes a document key: dots and a leading dollar sign are not allowed in MongoDB keys. */
const safeKey = (h: string) => h.replace(/\./g, '·').replace(/^\$/, '＄').slice(0, 80);
const norm = (s: string | undefined) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
export const fingerprintOf = (r: { brandKey: string; fields: Partial<Record<MarketField, string>>; startDate: string | null }) =>
  createHash('sha256').update([r.brandKey, norm(r.fields.platform), norm(r.fields.headline), norm(r.fields.adText), norm(r.fields.creativeUrl), norm(r.fields.campaign), r.startDate ?? ''].join('\u0001')).digest('hex').slice(0, 32);

const URL_FIELDS: readonly MarketField[] = ['creativeUrl', 'landingUrl'];
const cleanUrl = (s: string) => {
  const m = /https?:\/\/[^\s<>"']+/i.exec(s);
  return m ? m[0].slice(0, 1000) : s.slice(0, 1000);
};

/**
 * Turns a planned sheet into records. Rows with no usable content are skipped and counted; rows that
 * cannot be read are listed as errors with their row number. Exact duplicates (same brand, platform,
 * text, link, campaign and start date) collapse into one record that remembers where else it appeared;
 * distinct ads of the same brand are always kept apart.
 */
export function extractRecords(sheet: RawSheet, plan: SheetPlan, seen: Map<string, ParsedRecord>): ExtractResult {
  const out: ExtractResult = { records: [], errors: [], skippedRows: 0, duplicates: 0, warnings: [] };
  if (plan.skipped || plan.headerRow === null) return out;
  const cols = plan.columns;
  const fieldCol = new Map<MarketField, number>();
  for (const c of cols) if (c.field && !fieldCol.has(c.field)) fieldCol.set(c.field, c.index);
  let lastBrand: string | null = null;
  let ambiguousDates = 0;
  let filledBrands = 0;

  for (const rowNumber of [...sheet.rows.keys()].filter((r) => r > plan.headerRow!).sort((a, b) => a - b)) {
    const row = sheet.rows.get(rowNumber)!;
    try {
      const fields: Partial<Record<MarketField, string>> = {};
      const extra: Record<string, string> = {};
      const inferred: MarketField[] = [];
      let hasContent = false;
      for (const c of cols) {
        const t = textOf(row.get(c.index));
        if (!t) continue;
        hasContent = true;
        if (c.field && !fields[c.field]) fields[c.field] = (URL_FIELDS.includes(c.field) ? cleanUrl(t) : t).slice(0, MARKET_LIMITS.maxFieldChars);
        else if (Object.keys(extra).length < MARKET_LIMITS.maxExtraKeys) extra[safeKey(c.header)] = t.slice(0, 500);
      }
      if (!hasContent) {
        out.skippedRows += 1;
        continue;
      }
      let brand = fields.brand ?? null;
      if (plan.brandFromSheet && !brand) {
        brand = sheet.name.trim();
        inferred.push('brand');
      } else if (!brand && fieldCol.has('brand') && lastBrand) {
        // A brand typed once above a block of rows (merged cell): carried down and marked as inferred.
        brand = lastBrand;
        filledBrands += 1;
        inferred.push('brand');
      }
      if (fields.brand) lastBrand = fields.brand;
      if (brand) fields.brand = brand;
      // A row that carries only a brand name (a block heading) has no observation to import.
      const substantive = (Object.keys(fields) as MarketField[]).filter((f) => f !== 'brand').length + Object.keys(extra).length;
      if (!substantive) {
        out.skippedRows += 1;
        continue;
      }
      const dates: Record<'startDate' | 'endDate' | 'observedAt', string | null> = { startDate: null, endDate: null, observedAt: null };
      for (const f of ['startDate', 'endDate', 'observedAt'] as const) {
        const cell = fieldCol.has(f) ? row.get(fieldCol.get(f)!) : undefined;
        const raw = fields[f];
        if (!raw) continue;
        const parsed = cell?.isDate ? { date: raw.slice(0, 10), ambiguous: false } : parseDate(raw);
        if (parsed.date) dates[f] = parsed.date;
        else {
          if (parsed.ambiguous) ambiguousDates += 1;
          // Unreadable or ambiguous dates are kept as written, never guessed.
          if (Object.keys(extra).length < MARKET_LIMITS.maxExtraKeys) extra[`${f} (as written)`] = raw;
          delete fields[f];
        }
      }
      const brandKey = brand ? slugify(brand) || 'unknown' : 'unknown';
      const record: ParsedRecord = { sheet: sheet.name, row: rowNumber, brand, brandKey, fields, ...dates, extra, inferred, fingerprint: '', alsoAt: [] };
      record.fingerprint = fingerprintOf(record);
      const existing = seen.get(record.fingerprint);
      if (existing) {
        existing.alsoAt.push({ sheet: sheet.name, row: rowNumber });
        out.duplicates += 1;
        continue;
      }
      seen.set(record.fingerprint, record);
      out.records.push(record);
    } catch {
      out.errors.push({ sheet: sheet.name, row: rowNumber, message: 'The row could not be read.' });
    }
  }
  if (ambiguousDates) out.warnings.push(`${ambiguousDates} date(s) such as 03/04/2025 could be day/month or month/day; they were not guessed and are kept as written.`);
  if (filledBrands) out.warnings.push(`${filledBrands} row(s) had no brand and took it from the row above (merged cells); they are marked as inferred.`);
  return out;
}
