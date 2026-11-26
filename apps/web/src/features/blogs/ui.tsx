'use client';

import type { ReactNode } from 'react';
import { friendlyError } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/cn';
import { useBlogMutation, type BlogRequest } from './api';

/** Runs one blog request, reporting success and failure the same way everywhere. */
export function useBlogRun() {
  const mutate = useBlogMutation();
  const toast = useToast();
  const run = async <T = Record<string, unknown>,>(req: BlogRequest, ok?: string): Promise<T | null> => {
    try {
      const r = await mutate.mutateAsync(req);
      if (ok) toast.show(ok);
      return r as T;
    } catch (e) {
      toast.show(friendlyError(e).message, 'danger');
      return null;
    }
  };
  return { run, busy: mutate.isPending, toast };
}

export function Panel({ title, description, action, children, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border border-border bg-surface p-4', className)}>
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export const TEXTAREA = 'block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-subtle hover:border-border-strong focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60';

export const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const arr = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);
export const day = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)) : '');
export const when = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '');
