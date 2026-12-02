import { unzlibSync } from 'fflate';

export const SOP_DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;

export class SopDocumentError extends Error {}

const unescapePdf = (s: string) => s.replace(/\\([nrtbf()\\])/g, (_m, c: string) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' })[c] ?? c).replace(/\\(\d{1,3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));

/**
 * Best-effort text extraction from simple PDFs (Flate-compressed content streams with literal
 * strings, as produced by common document generators). It is NOT a general PDF reader: scanned or
 * font-encoded PDFs yield no text, which is reported as "not confirmed", never as a match.
 */
export function probePdfText(data: Buffer, maxChars = 200_000, maxStreams = 40): string {
  const raw = data.toString('latin1');
  const out: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  let budget = maxStreams;
  while ((m = streamRe.exec(raw)) && budget-- > 0 && out.join('').length < maxChars) {
    let content = m[1]!;
    try {
      content = Buffer.from(unzlibSync(new Uint8Array(Buffer.from(content, 'latin1')))).toString('latin1');
    } catch {
      // Uncompressed or unsupported stream: use as is.
    }
    const parts: string[] = [];
    for (const t of content.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) parts.push(unescapePdf(t[1]!));
    for (const arr of content.matchAll(/\[((?:\\.|[^\]\\])*)\]\s*TJ/g)) for (const s of arr[1]!.matchAll(/\(((?:\\.|[^\\)])*)\)/g)) parts.push(unescapePdf(s[1]!));
    if (parts.length) out.push(parts.join(' '));
  }
  return out.join(' ').replace(/\s+/g, ' ');
}

export function validatePdf(data: Buffer) {
  if (data.length === 0) throw new SopDocumentError('The file is empty.');
  if (data.length > SOP_DOCUMENT_MAX_BYTES) throw new SopDocumentError('The PDF is larger than 15 MB.');
  if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new SopDocumentError('This is not a PDF file.');
  if (/\/(JavaScript|JS|Launch|EmbeddedFile)\b/.test(data.toString('latin1', 0, Math.min(data.length, 2_000_000)))) throw new SopDocumentError('PDFs with scripts, launch actions or embedded files are not accepted.');
}

/** Whether the document text contains the SOP's own markers (name, version and, when required, the exact tagline). */
export function checkSopDocument(text: string, expect: { tagline: string | null; marker: string }): { status: 'MATCHED' | 'NOT_CONFIRMED'; note: string } {
  const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/\s+/g, ' ').toLowerCase();
  const t = norm(text);
  if (t.length < 50) return { status: 'NOT_CONFIRMED', note: 'No readable text could be extracted from this PDF, so its content was not compared with the SOP. The file is stored unchanged.' };
  const missing: string[] = [];
  if (!t.includes(norm(expect.marker))) missing.push(`“${expect.marker}”`);
  if (expect.tagline && !t.includes(norm(expect.tagline))) missing.push('the exact tagline');
  return missing.length ? { status: 'NOT_CONFIRMED', note: `The PDF text does not contain ${missing.join(' and ')}. Check that this is the right document.` } : { status: 'MATCHED', note: 'The PDF text contains the SOP title and the required tagline.' };
}
