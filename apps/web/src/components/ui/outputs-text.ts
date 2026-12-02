/** Plain functions behind the copy and download controls. */

/** Uses the clipboard, or a hidden selection where the browser does not offer it (for example over plain http). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'application/pdf': 'pdf' };

/** A safe file name with the extension its type calls for. */
export function fileName(name: string, type: string): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'download';
  const ext = EXTENSIONS[type.split(';')[0]!.trim()];
  if (!ext || new RegExp(`\\.(${ext}${ext === 'jpg' ? '|jpeg' : ''})$`, 'i').test(safe)) return safe;
  return `${safe}.${ext}`;
}

/** Labelled values as text, one block per row, leaving out what has no text. */
export function rowsAsText(rows: Array<[label: string, value: unknown]>): string {
  return rows
    .filter((r): r is [string, string | number] => (typeof r[1] === 'string' && r[1].trim() !== '') || typeof r[1] === 'number')
    .map(([label, value]) => `${label}:\n${value}`)
    .join('\n\n');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Readable text from the editor's simple HTML: paragraphs, headings and list items on their own lines. */
export function htmlAsText(html: string): string {
  return html
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/(p|h[1-6]|li|blockquote|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|\w+);/g, (m, e: string) => (e.startsWith('#') ? String.fromCodePoint(Number(e.slice(1))) : (ENTITIES[e] ?? m)))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The words of a Content Studio item (article, social post, carousel or script) as plain text, and an article also as HTML.
 * `clean` sanitizes the editor's HTML before it is written to a file.
 */
export function contentOutput(type: string, title: string, body: Record<string, unknown>, clean: (html: string) => string): { text: string; html: string | null } {
  if (type === 'BLOG') {
    const sections = list<{ level?: number; heading: string; html: string }>(body.sections);
    const faqs = list<{ question: string; answer: string }>(body.faqs);
    const text = [
      title, htmlAsText(str(body.introduction)), ...sections.map((s) => `${s.heading}\n${htmlAsText(str(s.html))}`), htmlAsText(str(body.conclusion)),
      faqs.length ? `FAQ\n${faqs.map((f) => `${f.question}\n${f.answer}`).join('\n\n')}` : '', str(body.cta),
    ].filter(Boolean).join('\n\n');
    const html = [
      `<h1>${escapeHtml(title)}</h1>`, clean(str(body.introduction)), ...sections.map((s) => `<h${s.level === 3 ? 3 : 2}>${escapeHtml(s.heading)}</h${s.level === 3 ? 3 : 2}>${clean(str(s.html))}`), clean(str(body.conclusion)),
      faqs.length ? `<h2>FAQ</h2>${faqs.map((f) => `<h3>${escapeHtml(f.question)}</h3><p>${escapeHtml(f.answer)}</p>`).join('')}` : '', str(body.cta) ? `<p><strong>${escapeHtml(str(body.cta))}</strong></p>` : '',
    ].filter(Boolean).join('\n');
    return { text, html };
  }
  const slides = list<{ title: string; text: string }>(body.slides);
  const scenes = list<{ timing: string; visual: string; voiceover: string; onScreenText: string }>(body.scenes);
  const text = [
    str(body.hook), str(body.caption), str(body.cta), list<string>(body.hashtags).join(' '),
    slides.length ? `Slides\n${slides.map((s, i) => `${i + 1}. ${s.title}${s.text ? `\n${s.text}` : ''}`).join('\n')}` : '',
    scenes.length ? `Script\n${scenes.map((s) => [s.timing, s.onScreenText && `On screen: ${s.onScreenText}`, s.voiceover && `Voice-over: ${s.voiceover}`, s.visual && `Visual: ${s.visual}`].filter(Boolean).join('\n')).join('\n\n')}` : '',
  ].filter(Boolean).join('\n\n');
  return { text, html: null };
}
