'use client';

import Link from 'next/link';
import { GripVertical, Plus, SquareKanban } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import type { BoardDto, DealListItemDto, StageDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Alert, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useCrm, usePipelines, useUrlFilters } from './api';
import { DealForm, TransitionDialog } from './deals';
import { CrmTabs, MemberSelect, Money, NoAccess, RecordLink, shortDate } from './presentation';

const FILTER_KEYS = ['pipelineId', 'owners', 'currency'] as const;

function DealCard({ deal, stages, canMove, onMove, onDragStart }: { deal: DealListItemDto; stages: StageDto[]; canMove: boolean; onMove: (deal: DealListItemDto, stage: StageDto) => void; onDragStart: (deal: DealListItemDto) => void }) {
  return (
    <li
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', deal.id);
        e.dataTransfer.effectAllowed = 'move';
        onDragStart(deal);
      }}
      className={cn('rounded-lg border border-border bg-surface p-3 shadow-xs', canMove && 'cursor-grab active:cursor-grabbing')}
    >
      <div className="flex items-start gap-1.5">
        {canMove && <GripVertical className="mt-0.5 size-3.5 shrink-0 text-subtle" aria-hidden />}
        <div className="min-w-0 flex-1">
          <Link href={`/crm/deals/${deal.id}`} className="block truncate text-sm font-medium text-foreground hover:text-primary">
            {deal.title}
          </Link>
          <p className="truncate text-xs text-muted">
            <RecordLink type="company" record={deal.company} fallback="No company" />
          </p>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
            <Money value={deal.amount} empty="No amount" className="font-medium" />
            <span className="text-muted">{deal.expectedCloseDate ? shortDate(deal.expectedCloseDate) : ''}</span>
          </div>
          <p className="mt-0.5 truncate text-xs text-subtle">{deal.owner?.name ?? 'Unassigned'}</p>
        </div>
      </div>
      {canMove && (
        <label className="mt-2 block">
          <span className="sr-only">Move “{deal.title}” to stage</span>
          <Select
            className="h-7 text-xs"
            value=""
            onChange={(e) => {
              const stage = stages.find((s) => s.id === e.target.value);
              if (stage) onMove(deal, stage);
            }}
          >
            <option value="">Move to…</option>
            {stages
              .filter((s) => s.id !== deal.stage.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </Select>
        </label>
      )}
    </li>
  );
}

export function PipelineBoardPage() {
  const { can } = useWorkspace();
  const { params, query, set } = useUrlFilters(FILTER_KEYS);
  const pipelines = usePipelines();
  const board = useCrm<BoardDto>(`/deals/board${query ? `?${query}` : ''}`, 'deals:read', { keepPrevious: true });
  const [dragging, setDragging] = useState<DealListItemDto | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [pending, setPending] = useState<{ deal: DealListItemDto; stage: StageDto } | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  if (!can('deals:read')) return <NoAccess title="Pipeline" what="deals" />;
  const canMove = can('deals:update');
  const stages = board.data?.columns.map((c) => c.stage) ?? [];

  const onDrop = (e: DragEvent, stage: StageDto) => {
    e.preventDefault();
    setOver(null);
    const deal = dragging;
    setDragging(null);
    if (deal && deal.stage.id !== stage.id) setPending({ deal, stage });
  };

  return (
    <PageContainer className="max-w-none">
      <PageHeader
        title="Pipeline"
        description="Drag a deal to another stage, or use “Move to…” on the card. Moving to Won or Lost asks for the close date (and reason). Totals are per currency."
        actions={
          can('deals:create') && (
            <Button size="sm" onClick={() => setCreating(board.data?.pipeline.id ?? '')}>
              <Plus className="size-3.5" aria-hidden /> Add deal
            </Button>
          )
        }
      />
      <CrmTabs />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Pipeline</span>
          <Select aria-label="Pipeline" className="w-48" value={params.get('pipelineId') ?? board.data?.pipeline.id ?? ''} onChange={(e) => set({ pipelineId: e.target.value || undefined })}>
            {pipelines.data?.pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.isActive ? '' : ' (inactive)'}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Owner</span>
          <MemberSelect label="Owner" includeAll includeUnassigned value={params.get('owners') ?? ''} onChange={(v) => set({ owners: v || undefined })} />
        </label>
      </div>
      {board.isPending ? (
        <LoadingState />
      ) : board.isError ? (
        <Card>
          <ErrorState error={board.error} onRetry={() => board.refetch()} />
        </Card>
      ) : !board.data.columns.some((c) => c.deals.length) && !params.get('owners') ? (
        <Card>
          <EmptyState icon={SquareKanban} title="No deals in this pipeline yet" description="Create a deal or convert a lead to start your pipeline." />
        </Card>
      ) : (
        <div className="relative flex gap-3 overflow-x-auto pb-3" role="list" aria-label={`${board.data.pipeline.name} stages`}>
          {board.data.columns.map((col) => (
            <section
              key={col.stage.id}
              role="listitem"
              aria-label={`${col.stage.name}, ${col.deals.length} deals`}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                setOver(col.stage.id);
              }}
              onDragLeave={() => setOver((o) => (o === col.stage.id ? null : o))}
              onDrop={(e) => onDrop(e, col.stage)}
              className={cn('flex w-72 shrink-0 flex-col rounded-xl border border-border bg-surface-muted/50', over === col.stage.id && 'ring-2 ring-primary/50')}
            >
              <header className="border-b border-border px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">{col.stage.name}</h2>
                  <span className="text-xs text-muted">
                    {col.stage.probability}% · {col.totals.reduce((a, t) => a + t.count, 0)}
                  </span>
                </div>
                <div className="mt-1 space-y-0.5 text-xs text-muted">
                  {col.totals.length ? (
                    col.totals.map((t) => (
                      <p key={t.currency} className="flex justify-between gap-2">
                        <Money value={t.amount} />
                        {col.stage.category === 'OPEN' && (
                          <span title="Weighted by probability">
                            ≈ <Money value={t.weighted} />
                          </span>
                        )}
                      </p>
                    ))
                  ) : (
                    <p>No valued deals</p>
                  )}
                </div>
                {col.stage.category !== 'OPEN' && <p className="mt-1 text-[11px] text-subtle">Closed in the last 30 days</p>}
              </header>
              <ul className="flex flex-1 flex-col gap-2 p-2">
                {col.deals.map((d) => (
                  <DealCard key={d.id} deal={d} stages={stages} canMove={canMove} onMove={(deal, stage) => setPending({ deal, stage })} onDragStart={setDragging} />
                ))}
                {!col.deals.length && <li className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-subtle">No deals</li>}
              </ul>
              {col.truncated && (
                <p className="px-3 pb-2 text-xs text-muted">
                  Showing the first 100.{' '}
                  <Link className="text-primary hover:underline" href={`/crm/deals?pipelineId=${board.data.pipeline.id}`}>
                    See all in the list
                  </Link>
                </p>
              )}
            </section>
          ))}
        </div>
      )}
      {board.data && !board.data.pipeline.isActive && <Alert tone="warning" className="mt-3">This pipeline is inactive; deals cannot be moved into it.</Alert>}
      <TransitionDialog deal={pending?.deal ?? null} target={pending?.stage ?? null} onClose={() => setPending(null)} />
      <DealForm open={creating !== null} onClose={() => setCreating(null)} defaults={{ pipelineId: creating ?? undefined }} />
    </PageContainer>
  );
}
