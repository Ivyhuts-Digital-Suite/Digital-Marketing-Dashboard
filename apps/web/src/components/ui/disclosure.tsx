import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * Progressive disclosure with one look everywhere: a short summary always visible, the detail one
 * click away. Built on the native element so keyboard, screen readers and find-in-page just work.
 */
export function Disclosure({ summary, children, defaultOpen = false, className }: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  return (
    <details open={defaultOpen} className={cn('group text-sm', className)}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-0.5 text-xs font-medium text-muted transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
        {summary}
        <ChevronDown className="size-3.5 transition-transform duration-150 group-open:rotate-180" aria-hidden />
      </summary>
      <div className="pg-rise mt-2">{children}</div>
    </details>
  );
}
