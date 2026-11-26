import Link from 'next/link';
import { cn } from '@/lib/cn';

export interface BoardItem {
  key: string;
  title: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  /** The phase the item belongs to; items without one go in "Unscheduled". */
  phase: string;
  href?: string;
}

const ROWS: Array<{ key: BoardItem['priority']; label: string; dot: string }> = [
  { key: 'HIGH', label: 'High priority', dot: 'bg-danger' },
  { key: 'MEDIUM', label: 'Medium', dot: 'bg-primary' },
  { key: 'LOW', label: 'Low', dot: 'bg-border-strong' },
];

/**
 * A priority-by-phase board: what matters most (rows) and when it happens (columns). Both axes are
 * real fields of each initiative; there is no invented "impact" or "effort" score. Empty cells stay
 * empty. On narrow screens it scrolls sideways rather than squeezing.
 */
export function PriorityBoard({ items, phases, caption }: { items: BoardItem[]; phases: string[]; caption: string }) {
  if (!items.length) return null;
  const cols = [...phases.filter((p) => items.some((i) => i.phase === p)), ...(items.some((i) => !phases.includes(i.phase)) ? ['Unscheduled'] : [])];
  const colOf = (i: BoardItem) => (phases.includes(i.phase) ? i.phase : 'Unscheduled');
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-120 border-separate border-spacing-1.5 text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th className="w-24" />
            {cols.map((c) => (
              <th key={c} scope="col" className="px-1 pb-0.5 text-left text-xs font-medium text-muted">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="pr-2 text-left align-top text-xs font-medium text-muted">
                <span className="flex items-center gap-1.5 pt-2"><span aria-hidden className={cn('size-2 rounded-full', r.dot)} />{r.label}</span>
              </th>
              {cols.map((c) => {
                const cell = items.filter((i) => i.priority === r.key && colOf(i) === c);
                return (
                  <td key={c} className={cn('h-14 min-w-36 rounded-xl border align-top', cell.length ? 'border-border bg-surface p-2 shadow-card' : 'border-dashed border-border/70 bg-surface-muted/40')}>
                    <ul className="space-y-1">
                      {cell.map((i) => (
                        <li key={i.key} className="text-xs leading-snug text-foreground">
                          {i.href ? <Link href={i.href} className="hover:text-primary hover:underline">{i.title}</Link> : i.title}
                        </li>
                      ))}
                    </ul>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
