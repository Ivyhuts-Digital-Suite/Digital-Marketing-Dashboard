import { slugify, type BlogExportFormat } from '@mp/shared';
import type { SeoBody } from './seo';

const entities = (s: string) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The sanitized blog HTML (h2, h3, p, ul, ol, li, strong, em, a, br, blockquote) as Markdown. */
export function htmlToMarkdown(html: string): string {
  let out = html
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n')
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => `\n\n${inner.replace(/<[^>]+>/g, '').trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<\/?(ul|ol)[^>]*>/gi, '\n')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<br\s*\/?>/gi, '  \n')
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, '\n\n$1\n\n')
    .replace(/<[^>]+>/g, '');
  out = entities(out).replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

export const htmlToText = (html: string) => entities(html.replace(/<\/(p|h2|h3|li|blockquote)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();

export interface ExportInput {
  title: string;
  status: string;
  language: string;
  body: SeoBody & { sections?: Array<{ heading: string; level: number; html: string }> };
  publicationUrl: string | null;
}

export interface ExportFile {
  filename: string;
  contentType: string;
  content: string;
}

/**
 * Builds a downloadable copy of the article. It reads the saved content only; it contacts nothing,
 * publishes nothing, and a draft is exported as a draft (its status is in the file name and the JSON).
 */
export function buildExport(input: ExportInput, format: BlogExportFormat): ExportFile {
  const b = input.body;
  const base = `${slugify(b.slug || b.seoTitle || input.title) || 'blog'}${input.status === 'APPROVED' || input.status === 'PUBLISHED' || input.status === 'SCHEDULED' ? '' : '-draft'}`;
  const sections = b.sections ?? [];
  const faqs = (b.faqs ?? []).filter((f) => f.question.trim());
  const refs = (b.externalReferences ?? []).filter((r) => r.url);
  if (format === 'json') {
    const json = { title: input.title, status: input.status, language: input.language, seoTitle: b.seoTitle ?? '', metaDescription: b.metaDescription ?? '', slug: b.slug ?? '', primaryKeyword: b.primaryKeyword ?? '', secondaryKeywords: b.secondaryKeywords ?? [], introduction: b.introduction ?? '', sections, faqs, conclusion: b.conclusion ?? '', cta: b.cta ?? '', internalLinks: b.internalLinks ?? [], externalReferences: refs, featuredImage: b.featuredImage ?? null, imageSuggestions: b.imageSuggestions ?? [], publicationUrl: input.publicationUrl };
    return { filename: `${base}.json`, contentType: 'application/json', content: `${JSON.stringify(json, null, 2)}\n` };
  }
  if (format === 'html') {
    const parts = [
      `<article lang="${esc(input.language)}">`,
      `  <h1>${esc(input.title)}</h1>`,
      b.introduction ? `  ${b.introduction}` : '',
      ...sections.map((s) => `  <h${s.level}>${esc(s.heading)}</h${s.level}>\n  ${s.html}`),
      faqs.length ? `  <h2>Frequently asked questions</h2>\n${faqs.map((f) => `  <h3>${esc(f.question)}</h3>\n  <p>${esc(f.answer)}</p>`).join('\n')}` : '',
      b.conclusion ? `  ${b.conclusion}` : '',
      b.cta ? `  <p><strong>${esc(b.cta)}</strong></p>` : '',
      refs.length ? `  <h2>Sources</h2>\n  <ul>\n${refs.map((r) => `    <li><a href="${esc(r.url)}" rel="noopener">${esc(r.title || r.url)}</a></li>`).join('\n')}\n  </ul>` : '',
      '</article>',
    ].filter(Boolean);
    const head = `<!doctype html>\n<html lang="${esc(input.language)}">\n<head>\n<meta charset="utf-8">\n<title>${esc(b.seoTitle || input.title)}</title>\n${b.metaDescription ? `<meta name="description" content="${esc(b.metaDescription)}">\n` : ''}</head>\n<body>\n`;
    return { filename: `${base}.html`, contentType: 'text/html', content: `${head}${parts.join('\n')}\n</body>\n</html>\n` };
  }
  const md = [
    `# ${input.title}`,
    b.introduction ? htmlToMarkdown(b.introduction) : '',
    ...sections.map((s) => `${'#'.repeat(s.level)} ${s.heading}\n\n${htmlToMarkdown(s.html)}`),
    faqs.length ? `## Frequently asked questions\n\n${faqs.map((f) => `### ${f.question}\n\n${f.answer}`).join('\n\n')}` : '',
    b.conclusion ? htmlToMarkdown(b.conclusion) : '',
    b.cta ? `**${b.cta}**` : '',
    refs.length ? `## Sources\n\n${refs.map((r) => `- [${r.title || r.url}](${r.url})`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  if (format === 'markdown') return { filename: `${base}.md`, contentType: 'text/markdown', content: `${md}\n` };
  const text = [input.title, b.introduction ? htmlToText(b.introduction) : '', ...sections.map((s) => `${s.heading}\n${htmlToText(s.html)}`), faqs.map((f) => `${f.question}\n${f.answer}`).join('\n\n'), b.conclusion ? htmlToText(b.conclusion) : '', b.cta ?? '', refs.map((r) => `${r.title || r.url}: ${r.url}`).join('\n')].filter(Boolean).join('\n\n');
  return { filename: `${base}.txt`, contentType: 'text/plain', content: `${text}\n` };
}
