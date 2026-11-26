'use client';

import { X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ToastProvider } from '@/components/ui/toast';
import { usePersisted } from '@/lib/persisted';
import { cn } from '@/lib/cn';
import { Header, SkipLink } from './header';
import { Sidebar } from './sidebar';
import { WorkflowNavigator } from '@/features/workflow/navigator';

export function AppShell({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsedRaw, setCollapsedRaw] = usePersisted('mp:sidebar-collapsed', '0');
  const collapsed = collapsedRaw === '1';

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setMobileOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  return (
    <ToastProvider>
      <div className={cn('min-h-dvh', collapsed ? '[--sidebar-width:4rem]' : '[--sidebar-width:16rem]')}>
        <SkipLink />

        {/* Desktop sidebar */}
        <aside className="fixed inset-y-0 left-0 hidden w-(--sidebar-width) border-r border-border bg-surface transition-[width] duration-150 lg:block">
          <Sidebar collapsed={collapsed} onToggleCollapsed={() => setCollapsedRaw(collapsed ? '0' : '1')} />
        </aside>

        {/* Mobile drawer */}
        {mobileOpen && (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
            <div className="absolute inset-0 bg-black/40" onClick={() => setMobileOpen(false)} aria-hidden />
            <aside className="absolute inset-y-0 left-0 w-64 max-w-[85vw] border-r border-border bg-surface shadow-xl">
              <button type="button" onClick={() => setMobileOpen(false)} className="absolute right-2 top-3 rounded-md p-1.5 text-muted hover:bg-surface-hover" aria-label="Close navigation">
                <X className="size-4" />
              </button>
              <Sidebar onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        )}

        <div className="flex min-h-dvh min-w-0 flex-col transition-[padding] duration-150 lg:pl-(--sidebar-width)">
          <Header onOpenNavigation={() => setMobileOpen(true)} />
          <WorkflowNavigator />
          <main id="main" className="min-w-0 flex-1">
            {children}
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}
