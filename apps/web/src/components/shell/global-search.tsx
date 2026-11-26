'use client';

import { CornerDownLeft, Search } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { NAVIGATION } from '@/lib/navigation';
import { useWorkspace } from '@/lib/session';
import { cn } from '@/lib/cn';

/**
 * Global search / quick navigation (Ctrl or Cmd + K). Searches every page the member can open by name,
 * area and description. It searches navigation only: records are searched on their own pages.
 */
export function GlobalSearch() {
  const router = useRouter();
  const { can } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listId = useId();

  const pages = useMemo(
    () => NAVIGATION.flatMap((s) => s.items.filter((i) => !i.permission || can(i.permission)).map((item) => ({ section: s.title, item }))),
    [can],
  );
  const results = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return pages.slice(0, 8);
    return pages.filter(({ section, item }) => {
      const hay = `${item.title} ${section} ${item.description}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [pages, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const close = () => {
    setOpen(false);
    setQuery('');
    setCursor(0);
  };
  const go = (href: string) => {
    close();
    router.push(href);
  };
  const safeCursor = Math.min(cursor, Math.max(0, results.length - 1));

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Search pages (Ctrl+K)"
        className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 text-sm text-muted shadow-xs transition-colors hover:bg-surface-hover hover:text-foreground sm:w-56 sm:justify-start"
      >
        <Search className="size-4 shrink-0" aria-hidden />
        <span className="hidden flex-1 text-left sm:inline">Search…</span>
        <kbd className="hidden rounded border border-border px-1.5 text-[10px] font-medium text-subtle sm:inline">Ctrl K</kbd>
      </button>

      <dialog
        ref={dialogRef}
        onClose={close}
        onClick={(e) => e.target === dialogRef.current && close()}
        aria-label="Search pages"
        className="m-auto mt-[12vh] w-[calc(100%-2rem)] max-w-xl rounded-xl border border-border bg-surface p-0 text-foreground shadow-xl backdrop:bg-black/40"
      >
        <div className="flex items-center gap-2 border-b border-border px-4">
          <Search className="size-4 shrink-0 text-muted" aria-hidden />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => Math.min(c + 1, results.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => Math.max(c - 1, 0));
              } else if (e.key === 'Enter' && results[safeCursor]) {
                e.preventDefault();
                go(results[safeCursor].item.href);
              }
            }}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={results[safeCursor] ? `${listId}-${safeCursor}` : undefined}
            aria-label="Search pages"
            placeholder="Search pages, e.g. “competitors” or “leads”"
            className="h-12 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-subtle"
          />
        </div>
        <ul id={listId} role="listbox" aria-label="Pages" className="max-h-80 overflow-y-auto p-1.5">
          {results.length === 0 && <li className="px-3 py-8 text-center text-sm text-muted">No pages match “{query}”.</li>}
          {results.map(({ section, item }, i) => (
            <li key={item.href} id={`${listId}-${i}`} role="option" aria-selected={i === safeCursor}>
              <button
                type="button"
                onClick={() => go(item.href)}
                onMouseEnter={() => setCursor(i)}
                className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left', i === safeCursor ? 'bg-primary-soft' : 'hover:bg-surface-hover')}
              >
                <item.icon className="size-4 shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
                  <span className="block truncate text-xs text-muted">{item.description}</span>
                </span>
                <span className="shrink-0 text-xs text-subtle">{section}</span>
                {i === safeCursor && <CornerDownLeft className="size-3.5 shrink-0 text-subtle" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      </dialog>
    </>
  );
}
