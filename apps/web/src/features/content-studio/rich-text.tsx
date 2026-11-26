'use client';

import { Bold, Heading3, Italic, Link2, List, ListOrdered, Quote, RemoveFormatting } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { CONTENT_HTML_TAGS } from '@mp/shared';
import { cn } from '@/lib/cn';

const ALLOWED = new Set<string>(CONTENT_HTML_TAGS);
const RENAME: Record<string, string> = { b: 'strong', i: 'em', h1: 'h2', h4: 'h3', h5: 'h3', h6: 'h3', div: 'p' };
const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript', 'textarea', 'select', 'head', 'title']);

function safeHref(raw: string | null): string | null {
  if (!raw) return null;
  const v = raw.trim().replace(/[\u0000-\u001f\s]+/g, '');
  return /^https?:\/\//i.test(v) || /^mailto:/i.test(v) || /^\/(?!\/)/.test(v) || /^#[\w-]*$/.test(v) ? v.slice(0, 500) : null;
}

/**
 * Client-side allow-list sanitizer (same tags and link rules as the API). Used for the editor
 * output and previews; the API sanitizes again on every save, so this is defense in depth.
 */
export function cleanHtml(html: string): string {
  if (typeof window === 'undefined') return '';
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const out = doc.createElement('div');
  const walk = (from: Node, to: Element) => {
    from.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        to.appendChild(doc.createTextNode(n.textContent ?? ''));
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const el = n as Element;
      const tag = el.tagName.toLowerCase();
      if (DROP.has(tag)) return;
      const name = RENAME[tag] ?? tag;
      if (!ALLOWED.has(name)) {
        walk(el, to); // unwrap unknown tags, keep their text
        return;
      }
      const copy = doc.createElement(name);
      if (name === 'a') {
        const href = safeHref(el.getAttribute('href'));
        if (href) {
          copy.setAttribute('href', href);
          copy.setAttribute('rel', 'noopener noreferrer nofollow');
        }
      }
      if (name !== 'br') walk(el, copy);
      to.appendChild(copy);
    });
  };
  walk(doc.body, out);
  return out.innerHTML.trim();
}

export const htmlText = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
export const countWords = (html: string) => htmlText(html).split(' ').filter(Boolean).length;

const TOOLS = [
  { icon: Bold, label: 'Bold', run: () => document.execCommand('bold') },
  { icon: Italic, label: 'Italic', run: () => document.execCommand('italic') },
  { icon: Heading3, label: 'Sub-heading', run: () => document.execCommand('formatBlock', false, 'h3') },
  { icon: List, label: 'Bulleted list', run: () => document.execCommand('insertUnorderedList') },
  { icon: ListOrdered, label: 'Numbered list', run: () => document.execCommand('insertOrderedList') },
  { icon: Quote, label: 'Quote', run: () => document.execCommand('formatBlock', false, 'blockquote') },
  {
    icon: Link2,
    label: 'Link',
    run: () => {
      const url = window.prompt('Link URL (https://…)');
      if (url && safeHref(url)) document.execCommand('createLink', false, url);
    },
  },
  { icon: RemoveFormatting, label: 'Clear formatting', run: () => { document.execCommand('removeFormat'); document.execCommand('formatBlock', false, 'p'); } },
];

/** Minimal rich-text editor (contentEditable + toolbar); emits sanitized HTML. */
export function RichText({ value, onChange, label, disabled, minHeight = 'min-h-28' }: { value: string; onChange: (html: string) => void; label: string; disabled?: boolean; minHeight?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  useEffect(() => {
    // Only replace the DOM when the value changed from outside (avoids moving the caret while typing).
    if (ref.current && value !== last.current) {
      ref.current.innerHTML = cleanHtml(value);
      last.current = value;
    }
  }, [value]);
  const emit = () => {
    if (!ref.current) return;
    const html = cleanHtml(ref.current.innerHTML);
    if (html === last.current) return; // focus and selection changes are not edits
    last.current = html;
    onChange(html);
  };
  return (
    <div className={cn('rounded-lg border border-border bg-surface shadow-xs focus-within:border-primary focus-within:ring-2 focus-within:ring-ring/30', disabled && 'opacity-60')}>
      {!disabled && (
        <div role="toolbar" aria-label={`${label} formatting`} className="flex flex-wrap gap-0.5 border-b border-border p-1">
          {TOOLS.map((t) => (
            <button
              key={t.label}
              type="button"
              title={t.label}
              aria-label={t.label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                ref.current?.focus();
                t.run();
                emit();
              }}
              className="rounded p-1.5 text-muted hover:bg-surface-hover hover:text-foreground"
            >
              <t.icon className="size-4" aria-hidden />
            </button>
          ))}
        </div>
      )}
      <div
        ref={ref}
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={emit}
        onBlur={emit}
        className={cn('content-prose max-w-none px-3 py-2 text-sm text-foreground focus:outline-none', minHeight)}
      />
    </div>
  );
}

/** Renders sanitized HTML (preview). */
export function HtmlPreview({ html, className }: { html: string; className?: string }) {
  return <div className={cn('content-prose max-w-none text-sm text-foreground', className)} dangerouslySetInnerHTML={{ __html: cleanHtml(html) }} />;
}
