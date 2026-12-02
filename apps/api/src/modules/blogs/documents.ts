import { buildZip } from '../linkedin/carousel';
import { htmlToText, type ExportInput } from './export';

/**
 * Plain Word and PDF copies of an article: headings, paragraphs, list items and sources as text. The HTML export keeps
 * inline formatting and links; these two do not.
 */
export interface Block {
  kind: 'h1' | 'h2' | 'h3' | 'p' | 'li';
  text: string;
}

const htmlBlocks = (html: string): Block[] => {
  const out: Block[] = [];
  // Lists are marked before the tags are removed (the marker is a private-use character).
  const marked = String(html ?? '').replace(/<li[^>]*>/gi, '\n');
  for (const line of htmlToText(marked).split('\n')) {
    const item = line.includes('');
    const text = line.replace(//g, '').trim();
    if (text) out.push({ kind: item ? 'li' : 'p', text });
  }
  return out;
};

export function articleBlocks(input: ExportInput): Block[] {
  const b = input.body;
  const faqs = (b.faqs ?? []).filter((f) => f.question.trim());
  const refs = (b.externalReferences ?? []).filter((r) => r.url);
  return [
    { kind: 'h1', text: input.title } as Block,
    ...htmlBlocks(b.introduction ?? ''),
    ...(b.sections ?? []).flatMap((s) => [{ kind: s.level === 3 ? 'h3' : 'h2', text: s.heading } as Block, ...htmlBlocks(s.html)]),
    ...(faqs.length ? [{ kind: 'h2', text: 'Frequently asked questions' } as Block, ...faqs.flatMap((f) => [{ kind: 'h3', text: f.question } as Block, { kind: 'p', text: f.answer } as Block])] : []),
    ...htmlBlocks(b.conclusion ?? ''),
    ...(b.cta ? [{ kind: 'p', text: b.cta } as Block] : []),
    ...(refs.length ? [{ kind: 'h2', text: 'Sources' } as Block, ...refs.map((r) => ({ kind: 'li', text: r.title && r.title !== r.url ? `${r.title}: ${r.url}` : r.url }) as Block)] : []),
  ].filter((x) => x.text.trim());
}

// ── Word ─────────────────────────────────────────────────────────────────

// eslint-disable-next-line no-control-regex
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function buildDocx(blocks: Block[]): Buffer {
  const style = (id: string, name: string, size: number, bold: boolean) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:pPr><w:spacing w:before="${bold ? 240 : 0}" w:after="120"/></w:pPr><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="${size}"/></w:rPr></w:style>`;
  const styles = `${HEAD}<w:styles xmlns:w="${W}">${style('Normal', 'Normal', 22, false)}${style('Heading1', 'heading 1', 36, true)}${style('Heading2', 'heading 2', 30, true)}${style('Heading3', 'heading 3', 26, true)}</w:styles>`;
  const styleOf = { h1: 'Heading1', h2: 'Heading2', h3: 'Heading3', p: 'Normal', li: 'Normal' } as const;
  const body = blocks
    .map((b) => `<w:p><w:pPr><w:pStyle w:val="${styleOf[b.kind]}"/>${b.kind === 'li' ? '<w:ind w:left="720" w:hanging="360"/>' : ''}</w:pPr><w:r><w:t xml:space="preserve">${xml(b.kind === 'li' ? `•  ${b.text}` : b.text)}</w:t></w:r></w:p>`)
    .join('');
  const parts: Record<string, string> = {
    '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    '_rels/.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': styles,
    'word/document.xml': `${HEAD}<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
  };
  return buildZip(Object.entries(parts).map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8') })));
}

// ── PDF ──────────────────────────────────────────────────────────────────

/** Windows-1252 characters outside Latin-1, by their byte value. */
const CP1252: Record<string, number> = { '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, '‡': 135, 'ˆ': 136, '‰': 137, 'Š': 138, '‹': 139, 'Œ': 140, 'Ž': 142, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155, 'œ': 156, 'ž': 158, 'Ÿ': 159 };

function winAnsi(text: string): string | null {
  let out = '';
  for (const ch of text.replace(/[\t\r\n  ]/g, ' ')) {
    const code = ch.codePointAt(0)!;
    const byte = (code >= 32 && code <= 126) || (code >= 161 && code <= 255) ? code : CP1252[ch];
    if (byte === undefined) return null;
    out += String.fromCharCode(byte);
  }
  return out;
}

/** Approximate Helvetica advance widths, as a share of the font size (rounded up, so lines never overflow). */
const width = (s: string) => Array.from(s).reduce((sum, c) => sum + ('il.,:;!|\' '.includes(c) ? 0.3 : 'fjrt()[]-"'.includes(c) ? 0.4 : 'MW@%'.includes(c) ? 0.95 : c >= 'A' && c <= 'Z' ? 0.74 : 0.58), 0);

function wrap(text: string, maxWidth: number, size: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(' ').filter(Boolean)) {
    // A word longer than the line (a long address) is cut.
    while (width(word) * size > maxWidth) {
      let n = word.length - 1;
      while (n > 1 && width(word.slice(0, n)) * size > maxWidth) n -= 1;
      if (line) lines.push(line);
      line = '';
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    const next = line ? `${line} ${word}` : word;
    if (width(next) * size > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

const LOOK = { h1: { size: 20, bold: true, before: 0 }, h2: { size: 15, bold: true, before: 10 }, h3: { size: 12.5, bold: true, before: 8 }, p: { size: 11, bold: false, before: 0 }, li: { size: 11, bold: false, before: 0 } } as const;

/**
 * An A4 text PDF in the built-in Helvetica font. Returns null when the article uses characters that font cannot show
 * (for example non-Latin scripts): no PDF is better than one with missing words.
 */
export function buildTextPdf(blocks: Block[]): Buffer | null {
  const [pageW, pageH, margin] = [595, 842, 56];
  const pages: string[] = [];
  let ops = '';
  let y = pageH - margin;
  for (const block of blocks) {
    const look = LOOK[block.kind];
    const raw = winAnsi(block.kind === 'li' ? `• ${block.text}` : block.text);
    if (raw === null) return null;
    const indent = block.kind === 'li' ? 14 : 0;
    y -= look.before;
    for (const line of wrap(raw, pageW - margin * 2 - indent, look.size)) {
      if (y - look.size < margin) {
        pages.push(ops);
        ops = '';
        y = pageH - margin;
      }
      y -= look.size * 1.35;
      ops += `BT /${look.bold ? 'F2' : 'F1'} ${look.size} Tf ${margin + indent} ${y.toFixed(2)} Td (${line.replace(/[\\()]/g, '\\$&')}) Tj ET\n`;
    }
    y -= 6;
  }
  pages.push(ops);

  const objects: string[] = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
  const kids: number[] = [];
  for (const content of pages) {
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${objects.length} 0 R >>`);
    kids.push(objects.length);
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  // Every character is one byte (latin1), so string lengths are byte offsets.
  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
