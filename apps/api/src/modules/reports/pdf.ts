import type { ReportDocumentDto, ReportSectionDto } from '@mp/types';

/**
 * Minimal PDF 1.4 writer for reports (no dependency): standard Helvetica fonts with WinAnsi
 * encoding, text, rectangles and lines, automatic page breaks. Characters outside WinAnsi are
 * transliterated or replaced, never dropped silently into invalid bytes.
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 48;
const CONTENT_W = PAGE_W - MARGIN * 2;

const WIN_ANSI: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };
const TRANSLIT: Record<string, string> = { '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '≈': '~', '·': '-', '×': 'x', '−': '-', ' ': ' ' };

/** Encodes text as a PDF literal string in WinAnsi (escaped, ASCII-only output). */
export function pdfString(text: string): string {
  let out = '';
  for (const raw of text.normalize('NFC')) {
    const ch = TRANSLIT[raw] ?? raw;
    for (const c of ch) {
      const code = c.codePointAt(0)!;
      let byte: number;
      if (WIN_ANSI[c] !== undefined) byte = WIN_ANSI[c]!;
      else if (code >= 0x20 && code < 0x7f) byte = code;
      else if (code >= 0xa0 && code <= 0xff && code !== 0xad) byte = code;
      else if (code === 0x09 || code === 0x0a) byte = 0x20;
      else byte = 0x3f; // "?"
      if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += `\\${String.fromCharCode(byte)}`;
      else if (byte < 0x20 || byte > 0x7e) out += `\\${byte.toString(8).padStart(3, '0')}`;
      else out += String.fromCharCode(byte);
    }
  }
  return `(${out})`;
}

/** Approximate Helvetica text width (average glyph widths; good enough for wrapping and truncation). */
export function textWidth(text: string, size: number, bold = false): number {
  let units = 0;
  for (const c of text) units += /[il.,:;'|!]/.test(c) ? 278 : /[mwMW@]/.test(c) ? 833 : /[A-Z0-9]/.test(c) ? 667 : c === ' ' ? 278 : 520;
  return (units / 1000) * size * (bold ? 1.06 : 1);
}

function wrap(text: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width) line = next;
      else {
        if (line) lines.push(line);
        line = textWidth(word, size, bold) > width ? truncate(word, width, size, bold) : word;
      }
    }
    lines.push(line);
  }
  return lines;
}

function truncate(text: string, width: number, size: number, bold = false): string {
  if (textWidth(text, size, bold) <= width) return text;
  let t = text;
  while (t.length > 1 && textWidth(`${t}...`, size, bold) > width) t = t.slice(0, -1);
  return `${t}...`;
}

type Rgb = [number, number, number];
const INK: Rgb = [0.11, 0.13, 0.17];
const MUTED: Rgb = [0.4, 0.43, 0.48];
const RULE: Rgb = [0.85, 0.87, 0.9];
const BAR: Rgb = [0.15, 0.39, 0.92];
const ORIGIN_LABEL = { PLATFORM: 'Platform-reported', CRM: 'CRM', COMPUTED: 'Computed' } as const;

class PdfCanvas {
  readonly pages: string[][] = [];
  private ops: string[] = [];
  y = PAGE_H - MARGIN;

  constructor() {
    this.newPage();
  }

  newPage() {
    this.ops = [];
    this.pages.push(this.ops);
    this.y = PAGE_H - MARGIN;
  }

  ensure(height: number) {
    if (this.y - height < MARGIN + 20) this.newPage();
  }

  text(str: string, x: number, y: number, size: number, opts: { bold?: boolean; color?: Rgb } = {}) {
    const [r, g, b] = opts.color ?? INK;
    this.ops.push(`BT /${opts.bold ? 'F2' : 'F1'} ${size} Tf ${r} ${g} ${b} rg ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(str)} Tj ET`);
  }

  rect(x: number, y: number, w: number, h: number, color: Rgb) {
    this.ops.push(`${color[0]} ${color[1]} ${color[2]} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = RULE) {
    this.ops.push(`${color[0]} ${color[1]} ${color[2]} RG 0.5 w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  paragraph(str: string, size = 9, opts: { bold?: boolean; color?: Rgb; indent?: number } = {}) {
    const lines = wrap(str, CONTENT_W - (opts.indent ?? 0), size, opts.bold);
    for (const l of lines) {
      this.ensure(size + 4);
      this.y -= size + 3;
      this.text(l, MARGIN + (opts.indent ?? 0), this.y, size, opts);
    }
  }

  table(columns: string[], rows: Array<Array<string | null>>, widths?: number[]) {
    const size = 7.5;
    const w = widths ?? columns.map(() => CONTENT_W / columns.length);
    const header = () => {
      this.ensure(16);
      this.y -= 12;
      let x = MARGIN;
      columns.forEach((c, i) => {
        this.text(truncate(c, w[i]! - 4, size, true), x, this.y, size, { bold: true, color: MUTED });
        x += w[i]!;
      });
      this.line(MARGIN, this.y - 3, MARGIN + CONTENT_W, this.y - 3);
    };
    header();
    for (const row of rows) {
      if (this.y - 13 < MARGIN + 20) {
        this.newPage();
        header();
      }
      this.y -= 12;
      let x = MARGIN;
      row.forEach((cell, i) => {
        this.text(truncate(cell ?? 'unavailable', w[i]! - 4, size), x, this.y, size, { color: cell === null ? MUTED : INK });
        x += w[i]!;
      });
    }
    this.y -= 4;
  }

  bars(points: Array<{ label: string; value: number | null; display: string | null }>) {
    const labelW = 170;
    const max = Math.max(...points.map((p) => p.value ?? 0), 0);
    for (const p of points.slice(0, 10)) {
      this.ensure(14);
      this.y -= 13;
      this.text(truncate(p.label, labelW - 6, 8), MARGIN, this.y, 8);
      const barW = max > 0 && p.value !== null ? Math.max(1, ((CONTENT_W - labelW - 90) * p.value) / max) : 0;
      if (barW) this.rect(MARGIN + labelW, this.y - 1, barW, 8, BAR);
      this.text(p.display ?? 'unavailable', MARGIN + labelW + barW + 6, this.y, 8, { color: p.display === null ? MUTED : INK });
    }
    this.y -= 4;
  }
}

function renderSection(c: PdfCanvas, s: ReportSectionDto) {
  c.ensure(40);
  c.y -= 18;
  c.text(s.title, MARGIN, c.y, 13, { bold: true });
  c.line(MARGIN, c.y - 5, MARGIN + CONTENT_W, c.y - 5, INK);
  c.y -= 6;
  if (s.reason) c.paragraph(s.reason, 9, { color: MUTED });
  if (!s.included) return;
  if (s.kpis.length) {
    c.table(['Measure', 'Value', 'Comparison', 'Change', 'Source'], s.kpis.map((k) => [k.label, k.value, k.previous, k.changePercent === null ? null : `${k.changePercent > 0 ? '+' : ''}${k.changePercent}%`, ORIGIN_LABEL[k.origin]]), [CONTENT_W * 0.34, CONTENT_W * 0.2, CONTENT_W * 0.18, CONTENT_W * 0.1, CONTENT_W * 0.18]);
  }
  for (const chart of s.charts) {
    c.ensure(30);
    c.y -= 6;
    c.paragraph(`${chart.title} — ${ORIGIN_LABEL[chart.origin]}`, 9, { bold: true });
    c.bars(chart.points);
  }
  for (const t of s.tables) {
    c.ensure(30);
    c.y -= 6;
    c.paragraph(t.title, 9, { bold: true });
    if (!t.rows.length) c.paragraph('No rows.', 8, { color: MUTED });
    else c.table(t.columns, t.rows);
    if (t.note) c.paragraph(t.note, 7.5, { color: MUTED });
  }
  for (const e of s.explanations) c.paragraph(e, 8);
  if (s.sources.length) c.paragraph(`Sources: ${s.sources.join('; ')}`, 7.5, { color: MUTED });
  for (const l of s.limitations) c.paragraph(`Limitation: ${l}`, 7.5, { color: MUTED });
}

export function renderReportPdf(doc: ReportDocumentDto): Buffer {
  const c = new PdfCanvas();
  c.y -= 18;
  c.text(doc.title, MARGIN, c.y, 18, { bold: true });
  c.paragraph(doc.organizationName, 10, { color: MUTED });
  c.paragraph(`Period ${doc.range.from} to ${doc.range.to}${doc.comparison ? ` (compared with ${doc.comparison.from} to ${doc.comparison.to})` : ''}`, 9);
  c.paragraph(`Generated ${doc.generatedAt.replace('T', ' ').slice(0, 16)} UTC for ${doc.generatedFor} · time zone ${doc.timezone}${doc.filters.providers.length ? ` · platforms: ${doc.filters.providers.join(', ')}` : ''}${doc.filters.currency ? ` · currency: ${doc.filters.currency}` : ''}`, 8, { color: MUTED });
  for (const s of doc.sections) renderSection(c, s);
  c.y -= 8;
  c.paragraph('Limitations', 10, { bold: true });
  for (const l of doc.limitations) c.paragraph(`- ${l}`, 8, { color: MUTED });

  // Assemble: catalog, pages, fonts, content streams.
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) && objects.length;
  const catalog = add('');
  const pagesObj = add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const total = c.pages.length;
  const pageIds: number[] = [];
  c.pages.forEach((ops, i) => {
    const footer = `BT /F1 7 Tf ${MUTED.join(' ')} rg ${MARGIN} 24 Td ${pdfString(`${doc.organizationName} - ${doc.title} - page ${i + 1} of ${total}`)} Tj ET`;
    const stream = [...ops, footer].join('\n');
    const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info << /Producer (Marketing Platform) /Title ${pdfString(doc.title)} >> >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Flattens a report to CSV (one block per table / KPI list) with formula-injection protection. */
export function renderReportCsv(doc: ReportDocumentDto, toCsv: (header: string[], rows: unknown[][]) => string): string {
  const rows: unknown[][] = [];
  rows.push(['Report', doc.title], ['Organization', doc.organizationName], ['Period', `${doc.range.from} to ${doc.range.to}`], ['Comparison', doc.comparison ? `${doc.comparison.from} to ${doc.comparison.to}` : ''], ['Generated (UTC)', doc.generatedAt], []);
  for (const s of doc.sections) {
    rows.push([`# ${s.title}`, s.reason ?? '']);
    if (s.kpis.length) {
      rows.push(['Measure', 'Value', 'Comparison', 'Change %', 'Source', 'Currency']);
      for (const k of s.kpis) rows.push([k.label, k.value ?? 'unavailable', k.previous ?? '', k.changePercent ?? '', ORIGIN_LABEL[k.origin], k.currency ?? '']);
    }
    for (const t of s.tables) {
      rows.push([t.title], t.columns);
      for (const r of t.rows) rows.push(r.map((cell) => cell ?? 'unavailable'));
    }
    rows.push([]);
  }
  for (const l of doc.limitations) rows.push(['Limitation', l]);
  return toCsv(['Section / measure', 'Value', 'Detail', '', '', ''], rows);
}
