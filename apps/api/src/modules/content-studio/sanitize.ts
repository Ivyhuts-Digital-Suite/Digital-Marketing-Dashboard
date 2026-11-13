import { CONTENT_HTML_TAGS } from '@mp/shared';

/**
 * Allow-list HTML sanitizer for blog content (editor input and AI output). Only the tags in
 * CONTENT_HTML_TAGS survive, links keep only an http(s), relative or mailto href, every other
 * attribute is dropped, dangerous blocks are removed with their contents, and the result is
 * well-formed (unclosed tags closed, stray closers dropped).
 */
const ALLOWED = new Set<string>(CONTENT_HTML_TAGS);
const VOID = new Set(['br']);
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|svg|math|template|noscript|textarea|select|head|title)\b[\s\S]*?<\/\1\s*>/gi;

const escapeText = (s: string) => s.replace(/&(?!#?[a-z0-9]+;)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x?0*3a;?/gi, ':').replace(/&colon;/gi, ':');

export function safeHref(raw: string | undefined): string | null {
  if (!raw) return null;
  // Control characters are stripped on purpose (they can hide a "javascript:" scheme).
  // eslint-disable-next-line no-control-regex
  const v = decode(raw).trim().replace(/[\u0000-\u001f\s]+/g, '');
  if (/^https?:\/\//i.test(v) || /^mailto:/i.test(v) || /^\/(?!\/)/.test(v) || /^#[\w-]*$/.test(v)) return v.slice(0, 500);
  return null;
}

export function sanitizeHtml(input: string): string {
  const html = String(input ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(DROP_WITH_CONTENT, '').replace(/<(script|style|iframe)\b[^>]*>/gi, '');
  const out: string[] = [];
  const stack: string[] = [];
  const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
  let last = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    out.push(escapeText(html.slice(last, m.index)));
    last = m.index + m[0].length;
    const name = m[1]!.toLowerCase();
    const closing = m[0].startsWith('</');
    if (!ALLOWED.has(name)) continue;
    if (closing) {
      const idx = stack.lastIndexOf(name);
      if (idx === -1) continue;
      while (stack.length > idx) out.push(`</${stack.pop()}>`);
      continue;
    }
    if (VOID.has(name)) {
      out.push('<br>');
      continue;
    }
    if (name === 'a') {
      const href = safeHref(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[2] ?? '')?.slice(1).find((x) => x !== undefined));
      out.push(href ? `<a href="${escapeAttr(href)}" rel="noopener noreferrer nofollow">` : '<a>');
    } else out.push(`<${name}>`);
    stack.push(name);
  }
  out.push(escapeText(html.slice(last)));
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out.join('').trim();
}

export const htmlToText = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

/** Inline Markdown (bold, italic, links) on already-escaped text. */
function inline(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
      const href = safeHref(url);
      return href ? `<a href="${escapeAttr(href)}">${label}</a>` : label;
    });
}

/**
 * Limited Markdown → HTML for model output: paragraphs, ### sub-headings, bullet / numbered
 * lists, quotes, bold, italic and links. The result is passed through sanitizeHtml.
 */
export function markdownToHtml(md: string): string {
  const blocks = String(md ?? '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  const html: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
    if (!lines.length) continue;
    const esc = lines.map((l) => escapeText(l.trim()));
    if (esc.every((l) => /^[-*]\s+/.test(l))) html.push(`<ul>${esc.map((l) => `<li>${inline(l.replace(/^[-*]\s+/, ''))}</li>`).join('')}</ul>`);
    else if (esc.every((l) => /^\d+[.)]\s+/.test(l))) html.push(`<ol>${esc.map((l) => `<li>${inline(l.replace(/^\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`);
    else if (/^#{2,4}\s+/.test(esc[0]!)) {
      html.push(`<h3>${inline(esc[0]!.replace(/^#{2,4}\s+/, ''))}</h3>`);
      if (esc.length > 1) html.push(`<p>${inline(esc.slice(1).join(' '))}</p>`);
    } else if (esc.every((l) => /^&gt;\s?/.test(l))) html.push(`<blockquote>${inline(esc.map((l) => l.replace(/^&gt;\s?/, '')).join(' '))}</blockquote>`);
    else html.push(`<p>${inline(esc.join(' '))}</p>`);
  }
  return sanitizeHtml(html.join(''));
}
