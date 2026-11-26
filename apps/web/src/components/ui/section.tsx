import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * A page section: heading row above its content (no wrapping card, so cards inside are not nested).
 * `href` adds a "View all" drill-down; `action` replaces it with any control.
 */
export function Section({ id, title, description, href, linkLabel = 'View all', action, children, className }: {
  id: string;
  title: string;
  description?: ReactNode;
  href?: string;
  linkLabel?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={cn('scroll-mt-20', className)}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="text-base font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {action ??
          (href && (
            <Link href={href} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              {linkLabel}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          ))}
      </div>
      {children}
    </section>
  );
}

/** Quiet inline note for a section that has no data (with the reason, and optionally what to do about it). */
export function SectionNote({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border bg-surface px-4 py-5 text-sm text-muted">
      <p className="min-w-0 flex-1">{children}</p>
      {action}
    </div>
  );
}
