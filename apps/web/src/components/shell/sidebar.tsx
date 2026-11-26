'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, PanelLeftClose, PanelLeftOpen, Wrench } from 'lucide-react';
import { PulseMark } from '@/components/ui/brand';
import { NAVIGATION, activeNavHref } from '@/lib/navigation';
import { useWorkflow } from '@/features/workflow/use-workflow';
import { cn } from '@/lib/cn';
import { usePersisted } from '@/lib/persisted';
import { useWorkspace } from '@/lib/session';

/**
 * Grouped, collapsible navigation. `collapsed` shows an icon rail (desktop only). Groups the user
 * closed are remembered; the group holding the current page is always open so the active item is visible.
 */
export function Sidebar({ onNavigate, collapsed = false, onToggleCollapsed }: { onNavigate?: () => void; collapsed?: boolean; onToggleCollapsed?: () => void }) {
  const pathname = usePathname();
  const { can } = useWorkspace();
  const activeHref = activeNavHref(pathname);
  const { derived } = useWorkflow();
  const badges: Record<string, number> = { '/approvals': derived?.pending.total ?? 0 };
  const [closedRaw, setClosedRaw] = usePersisted('mp:nav-closed', '');
  const closed = new Set(closedRaw.split('|').filter(Boolean));
  const toggle = (title: string) => {
    const next = new Set(closed);
    if (next.has(title)) next.delete(title);
    else next.add(title);
    setClosedRaw([...next].join('|'));
  };

  return (
    <div className="flex h-full flex-col">
      <div className={cn('flex h-14 shrink-0 items-center gap-2', collapsed ? 'justify-center px-2' : 'px-4')}>
        <PulseMark className="size-8" />
        {!collapsed && <span className="truncate text-sm font-semibold tracking-tight text-foreground">{process.env.NEXT_PUBLIC_APP_NAME}</span>}
      </div>

      {/* min-h-0 lets this flex child shrink and scroll instead of overflowing the viewport. */}
      <nav aria-label="Main navigation" className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4', collapsed ? 'px-2' : 'px-3')}>
        {NAVIGATION.map((section) => {
          const items = section.items.filter((item) => !item.permission || can(item.permission));
          if (items.length === 0) return null;
          const holdsActive = items.some((item) => item.href === activeHref);
          const open = collapsed || holdsActive || !closed.has(section.title);
          const panelId = `nav-${section.title}`;
          return (
            <div key={section.title} className={cn('first:mt-1', collapsed ? 'mt-3 border-t border-border pt-3 first:border-0 first:pt-0' : 'mt-4')}>
              {!collapsed && (
                <button
                  type="button"
                  onClick={() => toggle(section.title)}
                  aria-expanded={open}
                  aria-controls={panelId}
                  disabled={holdsActive}
                  className="flex w-full items-center justify-between rounded-md px-2.5 pb-1.5 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-subtle transition-colors hover:text-foreground disabled:cursor-default disabled:hover:text-subtle"
                >
                  {section.title}
                  <ChevronDown className={cn('size-3.5 transition-transform', !open && '-rotate-90')} aria-hidden />
                </button>
              )}
              {open && (
                <ul id={panelId} className="space-y-0.5">
                  {items.map((item) => {
                    const isActive = item.href === activeHref;
                    const badge = badges[item.href] ?? 0;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          onClick={onNavigate}
                          aria-current={isActive ? 'page' : undefined}
                          title={collapsed ? item.title : undefined}
                          className={cn(
                            'group relative flex items-center rounded-xl text-sm transition-colors',
                            collapsed ? 'size-9 justify-center' : 'gap-2.5 px-2.5 py-2',
                            isActive ? 'bg-primary-soft font-medium text-primary' : 'text-muted hover:bg-surface-hover hover:text-foreground',
                          )}
                        >
                          {isActive && !collapsed && <span aria-hidden className="absolute -left-3 top-1.5 h-5 w-1 rounded-r-full bg-primary" />}
                          <item.icon className="size-4 shrink-0" aria-hidden />
                          {collapsed ? <span className="sr-only">{item.title}</span> : <span className="truncate">{item.title}</span>}
                          {badge > 0 && (
                            <span className={cn('rounded-full bg-warning-soft px-1.5 text-[11px] font-semibold tabular-nums text-warning', collapsed ? 'absolute -right-0.5 -top-0.5' : 'ml-auto')}>
                              <span className="sr-only">{badge} pending </span>
                              <span aria-hidden>{badge > 99 ? '99+' : badge}</span>
                            </span>
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      <div className={cn('shrink-0 border-t border-border p-2')}>
        <Link
          href="/tools"
          onClick={onNavigate}
          aria-current={pathname === '/tools' ? 'page' : undefined}
          title={collapsed ? 'All tools (advanced)' : undefined}
          className={cn('flex items-center rounded-lg text-sm text-muted transition-colors hover:bg-surface-hover hover:text-foreground', collapsed ? 'size-9 justify-center' : 'gap-2.5 px-2.5 py-1.5', pathname === '/tools' && 'bg-primary-soft font-medium text-primary')}
        >
          <Wrench className="size-4 shrink-0" aria-hidden />
          {collapsed ? <span className="sr-only">All tools (advanced)</span> : <span className="truncate">All tools <span className="text-xs text-subtle">· advanced</span></span>}
        </Link>
      </div>

      {onToggleCollapsed && (
        <div className={cn('hidden shrink-0 border-t border-border p-2 lg:block', collapsed && 'flex justify-center')}>
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cn('flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-muted transition-colors hover:bg-surface-hover hover:text-foreground', !collapsed && 'w-full')}
          >
            {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <PanelLeftClose className="size-4" aria-hidden />}
            {!collapsed && 'Collapse'}
          </button>
        </div>
      )}
    </div>
  );
}
