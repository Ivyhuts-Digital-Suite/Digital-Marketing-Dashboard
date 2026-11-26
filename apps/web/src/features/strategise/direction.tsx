'use client';

import Link from 'next/link';
import type { StrategyPriority } from '@mp/shared';
import { Badge } from '@/components/ui/primitives';
import { Panel } from '@/features/workflow/ui';
import { useDirection } from './hooks';

const TONE: Record<StrategyPriority, 'danger' | 'primary' | 'neutral'> = { HIGH: 'danger', MEDIUM: 'primary', LOW: 'neutral' };

/**
 * The approved strategic direction, shown inside the stages that work within it. Read only: it
 * informs content and campaign decisions and never changes a campaign, budget or publication.
 */
export function StrategicDirection({ stage }: { stage: 'create' | 'execute' }) {
  const { data } = useDirection();
  const s = data?.strategies[0];
  if (!data) return null;
  if (!s) {
    return (
      <Panel title="Strategic direction" description={stage === 'create' ? 'Content is planned within the approved strategy' : 'Campaign decisions are made within the approved strategy'}>
        <p className="text-sm text-muted">
          No strategy is approved yet, so there is no shared direction to follow. Review the proposal in <Link href="/workflow/strategise" className="font-medium text-primary hover:underline">Strategise</Link>.
        </p>
      </Panel>
    );
  }
  return (
    <Panel
      title="Strategic direction"
      description={`From “${s.title}”, approved ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(s.approvedAt))}${data.strategies.length > 1 ? ` · ${data.strategies.length - 1} more approved` : ''}`}
      action={<Link href={`/intelligence/strategy/${s.id}`} className="text-xs font-medium text-primary hover:underline">Open strategy</Link>}
    >
      {s.outdated && <p className="mb-2 text-xs text-warning">This strategy may be out of date. A revision may be waiting in Strategise.</p>}
      <dl className="space-y-2 text-sm">
        {s.objective && (
          <div>
            <dt className="text-xs text-muted">Objective</dt>
            <dd>{s.objective}</dd>
          </div>
        )}
        {stage === 'create' && s.positioning && (
          <div>
            <dt className="text-xs text-muted">Positioning to keep consistent</dt>
            <dd>{s.positioning}</dd>
          </div>
        )}
        {stage === 'execute' && s.channels.length > 0 && (
          <div>
            <dt className="text-xs text-muted">Channel priorities</dt>
            <dd className="mt-1 flex flex-wrap gap-1.5">
              {s.channels.map((c) => (
                <Badge key={c.channel} title={c.role}>{c.channel}</Badge>
              ))}
            </dd>
          </div>
        )}
        {s.initiatives.length > 0 && (
          <div>
            <dt className="text-xs text-muted">Initiatives to support</dt>
            <dd className="mt-1 flex flex-wrap gap-1.5">
              {s.initiatives.map((i) => (
                <Badge key={i.id} tone={TONE[i.priority]}>{i.title}</Badge>
              ))}
            </dd>
          </div>
        )}
      </dl>
      <p className="mt-3 text-xs text-subtle">This is guidance. Launching or changing a campaign, budget or publication still needs its own approval.</p>
    </Panel>
  );
}
