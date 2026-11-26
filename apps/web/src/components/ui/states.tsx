import { CircleAlert, Inbox, LoaderCircle, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { ApiError } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import { Button } from './button';
import { Skeleton } from './primitives';

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  hint,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** One line about what the system is doing or waiting for, so an empty screen never feels stuck. */
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('pg-rise flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      <div className="relative mb-4 flex size-14 items-center justify-center" aria-hidden>
        <span className="absolute inset-0 rounded-full bg-primary-soft" />
        <span className="absolute -right-1 -top-1 size-3 rounded-full bg-accent-soft" />
        <Icon className="relative size-6 text-primary" />
      </div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {description && <p className="mt-1 max-w-sm text-sm text-muted">{description}</p>}
      {hint && <p className="mt-2 max-w-sm text-xs text-subtle">{hint}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** A plain-language reading of a failure: what happened and what the person can do, never a raw code. */
export function friendlyError(error: unknown): { message: string; action: 'retry' | 'signin' | 'access' | 'none' } {
  if (!(error instanceof ApiError)) return { message: 'Something unexpected happened. Please try again.', action: 'retry' };
  if (error.code === 'NETWORK_ERROR') return { message: 'We could not reach the server. Check your connection and try again.', action: 'retry' };
  if (error.status === 401) return { message: 'Your session has ended. Sign in again to continue.', action: 'signin' };
  if (error.status === 403) return { message: error.message || 'Your role does not include access to this. Ask an admin if you need it.', action: 'access' };
  if (error.status === 404) return { message: 'We could not find this. It may have been removed.', action: 'none' };
  if (error.status === 429) return { message: 'Too many requests in a short time. Wait a moment and try again.', action: 'retry' };
  if (error.status >= 500) return { message: 'Something went wrong on our side. Your data is safe. Try again in a moment.', action: 'retry' };
  return { message: error.message, action: 'retry' };
}

export function ErrorState({
  error,
  onRetry,
  title = 'We could not load this',
  className,
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  className?: string;
}) {
  const { message, action } = friendlyError(error);
  const requestId = error instanceof ApiError ? error.requestId : undefined;
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-danger-soft">
        <CircleAlert className="size-5 text-danger" aria-hidden />
      </div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-muted">{message}</p>
      {onRetry && action === 'retry' && (
        <Button variant="secondary" size="sm" className="mt-5" onClick={onRetry}>
          Try again
        </Button>
      )}
      {action === 'signin' && <a href="/login" className="mt-5 text-sm font-medium text-primary hover:underline">Sign in</a>}
      {requestId && <p className="mt-3 text-xs text-subtle">Reference for support: <span className="font-mono">{requestId}</span></p>}
    </div>
  );
}

export function LoadingState({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn('flex items-center justify-center gap-2 py-12 text-sm text-muted', className)}>
      <LoaderCircle className="size-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3 p-5" aria-label="Loading" role="status">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-8 rounded-full" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-24" />
        </div>
      ))}
    </div>
  );
}
