'use client';

import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { useState } from 'react';
import { STAGE_CATEGORIES, type StageCategory } from '@mp/shared';
import type { PipelineDto, RetentionDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { useCrm, useCrmMutation, usePipelines } from './api';
import { CATEGORY_LABELS, ConfirmDialog, CrmTabs, dateTimeShort, errorMessage, NoAccess } from './presentation';

interface DraftStage {
  id?: string;
  name: string;
  category: StageCategory;
  probability: number;
  archived: boolean;
  requirements: { amount?: boolean; expectedCloseDate?: boolean; primaryContact?: boolean };
  openDeals: number;
}

function StageEditor({ pipeline }: { pipeline: PipelineDto }) {
  const initial = (): DraftStage[] => pipeline.stages.map((s) => ({ id: s.id, name: s.name, category: s.category, probability: s.probability, archived: s.archived, requirements: { ...s.requirements }, openDeals: s.openDeals }));
  const [stages, setStages] = useState(initial);
  const [migrations, setMigrations] = useState<Record<string, string>>({});
  const [seen, setSeen] = useState(pipeline.version);
  if (seen !== pipeline.version) {
    setSeen(pipeline.version);
    setStages(initial());
    setMigrations({});
  }
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const save = useCrmMutation(() => ({
    path: `/pipelines/${pipeline.id}/stages`,
    method: 'PUT',
    body: {
      stages: stages.map(({ openDeals: _open, ...s }) => s),
      migrations: Object.entries(migrations).filter(([, to]) => to).map(([fromStageId, toStageId]) => ({ fromStageId, toStageId })),
      version: pipeline.version,
    },
  }));
  const update = (i: number, patch: Partial<DraftStage>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...patch, requirements: { ...s.requirements, ...patch.requirements } } : s)));
  const move = (i: number, dir: -1 | 1) => {
    const next = [...stages];
    const [item] = next.splice(i, 1);
    next.splice(i + dir, 0, item!);
    setStages(next);
  };
  const archivingWithDeals = stages.filter((s) => s.id && s.archived && s.openDeals > 0 && !pipeline.stages.find((p) => p.id === s.id)?.archived);
  const targets = stages.filter((s) => s.id && !s.archived && s.category === 'OPEN');
  return (
    <div className="space-y-3 px-5 py-4">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Stages of {pipeline.name}</caption>
          <thead className="text-left text-xs text-muted">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">Order</th>
              <th scope="col" className="py-1 pr-2 font-medium">Stage</th>
              <th scope="col" className="py-1 pr-2 font-medium">Type</th>
              <th scope="col" className="py-1 pr-2 font-medium">Probability</th>
              <th scope="col" className="py-1 pr-2 font-medium">Requires</th>
              <th scope="col" className="py-1 pr-2 font-medium">Archived</th>
            </tr>
          </thead>
          <tbody>
            {stages.map((s, i) => (
              <tr key={s.id ?? `new-${i}`} className={s.archived ? 'opacity-60' : ''}>
                <td className="py-1.5 pr-2">
                  <div className="flex gap-0.5">
                    <Button size="icon" variant="ghost" className="size-7" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${s.name} up`}>
                      <ArrowUp className="size-3.5" aria-hidden />
                    </Button>
                    <Button size="icon" variant="ghost" className="size-7" disabled={i === stages.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${s.name} down`}>
                      <ArrowDown className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                </td>
                <td className="py-1.5 pr-2">
                  <Input aria-label="Stage name" className="h-8 min-w-36" value={s.name} maxLength={60} onChange={(e) => update(i, { name: e.target.value })} />
                  {s.openDeals > 0 && <span className="text-xs text-muted">{s.openDeals} open deal(s)</span>}
                </td>
                <td className="py-1.5 pr-2">
                  <Select aria-label="Stage type" className="h-8 w-24" value={s.category} disabled={Boolean(s.id) && (pipeline.stages.find((p) => p.id === s.id)?.totalDeals ?? 0) > 0} onChange={(e) => update(i, { category: e.target.value as StageCategory, probability: e.target.value === 'WON' ? 100 : e.target.value === 'LOST' ? 0 : s.probability })}>
                    {STAGE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
                    ))}
                  </Select>
                </td>
                <td className="py-1.5 pr-2">
                  <Input aria-label="Probability percent" type="number" min={0} max={100} className="h-8 w-20" disabled={s.category !== 'OPEN'} value={s.probability} onChange={(e) => update(i, { probability: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
                </td>
                <td className="py-1.5 pr-2">
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    {(['amount', 'expectedCloseDate', 'primaryContact'] as const).map((r) => (
                      <label key={r} className="flex items-center gap-1">
                        <input type="checkbox" checked={Boolean(s.requirements[r])} onChange={(e) => update(i, { requirements: { [r]: e.target.checked } })} />
                        {r === 'amount' ? 'Amount' : r === 'expectedCloseDate' ? 'Close date' : 'Contact'}
                      </label>
                    ))}
                  </div>
                </td>
                <td className="py-1.5 pr-2">
                  <input type="checkbox" aria-label={`Archive ${s.name}`} checked={s.archived} onChange={(e) => update(i, { archived: e.target.checked })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Button size="sm" variant="secondary" onClick={() => setStages([...stages, { name: 'New stage', category: 'OPEN', probability: 50, archived: false, requirements: {}, openDeals: 0 }])}>
        <Plus className="size-3.5" aria-hidden /> Add stage
      </Button>
      {archivingWithDeals.map((s) => (
        <Alert key={s.id} tone="warning" title={`“${s.name}” has ${s.openDeals} open deal(s)`}>
          <label className="mt-1 flex flex-wrap items-center gap-2">
            Move them to
            <Select aria-label={`Move deals from ${s.name}`} className="h-8 w-48" value={migrations[s.id!] ?? ''} onChange={(e) => setMigrations({ ...migrations, [s.id!]: e.target.value })}>
              <option value="">Choose a stage…</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </Select>
          </label>
        </Alert>
      ))}
      <p className="text-xs text-muted">Stages are never deleted — archive them instead. Probability changes apply to open deals without a manual override. A stage that has deals cannot change type.</p>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={() => { setStages(initial()); setMigrations({}); setMessage(null); }}>
          Reset
        </Button>
        <Button
          size="sm"
          loading={save.isPending}
          disabled={archivingWithDeals.some((s) => !migrations[s.id!])}
          onClick={async () => {
            setMessage(null);
            try {
              await save.mutateAsync(undefined);
              setMessage({ tone: 'success', text: 'Stages saved.' });
            } catch (e) {
              setMessage({ tone: 'danger', text: errorMessage(e) });
            }
          }}
        >
          Save stages
        </Button>
      </div>
    </div>
  );
}

function PipelineCard({ pipeline }: { pipeline: PipelineDto }) {
  const [name, setName] = useState(pipeline.name);
  const update = useCrmMutation((body: Record<string, unknown>) => ({ path: `/pipelines/${pipeline.id}`, method: 'PATCH', body: { ...body, version: pipeline.version } }));
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {pipeline.name}
            {pipeline.isDefault && <Badge tone="primary">Default</Badge>}
            {!pipeline.isActive && <Badge>Inactive</Badge>}
          </span>
        }
        description={pipeline.description ?? undefined}
        action={
          <div className="flex flex-wrap gap-2">
            {!pipeline.isDefault && pipeline.isActive && (
              <Button size="sm" variant="secondary" loading={update.isPending} onClick={() => update.mutate({ isDefault: true })}>
                Make default
              </Button>
            )}
            {!pipeline.isDefault && (
              <Button size="sm" variant="ghost" loading={update.isPending} onClick={() => update.mutate({ isActive: !pipeline.isActive })}>
                {pipeline.isActive ? 'Deactivate' : 'Activate'}
              </Button>
            )}
          </div>
        }
      />
      <div className="flex flex-wrap items-end gap-2 border-b border-border px-5 py-3">
        <Field label="Name" className="min-w-56 flex-1">
          {(p) => <Input {...p} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Button size="sm" variant="secondary" disabled={!name.trim() || name === pipeline.name} loading={update.isPending} onClick={() => update.mutate({ name })}>
          Rename
        </Button>
      </div>
      {update.isError && <Alert tone="danger" className="mx-5 mt-3">{errorMessage(update.error)}</Alert>}
      <StageEditor pipeline={pipeline} />
    </Card>
  );
}

function RetentionCard() {
  const retention = useCrm<RetentionDto>('/crm/retention', 'crm:retention_manage');
  const [form, setForm] = useState<{ inactiveMonths: string; anonymizeAfterMonths: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const save = useCrmMutation((body: { inactiveMonths: number | null; anonymizeAfterMonths: number | null }) => ({ path: '/crm/retention', method: 'PUT', body }));
  const run = useCrmMutation(() => ({ path: '/crm/retention/run', method: 'POST' }));
  if (retention.isPending) return <Card><LoadingState /></Card>;
  if (retention.isError) return <Card><ErrorState error={retention.error} /></Card>;
  const r = retention.data;
  const values = form ?? { inactiveMonths: r.policy.inactiveMonths ? String(r.policy.inactiveMonths) : '', anonymizeAfterMonths: r.policy.anonymizeAfterMonths ? String(r.policy.anonymizeAfterMonths) : '' };
  const toNum = (v: string) => (v.trim() ? Number(v) : null);
  return (
    <Card>
      <CardHeader title="Contact retention" description="Optional. Runs daily. Archiving hides inactive contacts (reversible); anonymizing removes personal data permanently. Deals and revenue history are never deleted." />
      <div className="space-y-3 px-5 py-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Archive contacts inactive for (months)" hint="Empty = never. Contacts on open deals are skipped.">
            {(p) => <Input {...p} type="number" min={1} max={120} value={values.inactiveMonths} onChange={(e) => setForm({ ...values, inactiveMonths: e.target.value })} />}
          </Field>
          <Field label="Anonymize archived contacts after (months)" hint="Empty = never. Irreversible.">
            {(p) => <Input {...p} type="number" min={1} max={120} value={values.anonymizeAfterMonths} onChange={(e) => setForm({ ...values, anonymizeAfterMonths: e.target.value })} />}
          </Field>
        </div>
        <p className="text-sm text-muted">
          With the saved policy: up to {r.preview.toArchive} contact(s) would be archived and {r.preview.toAnonymize} anonymized on the next run.
          {r.lastRunAt && ` Last run ${dateTimeShort(r.lastRunAt)}${r.lastResult ? ` (${r.lastResult.archived} archived, ${r.lastResult.anonymized} anonymized)` : ''}.`}
        </p>
        <Alert tone="info">This tool helps apply your own retention rules. It is not legal advice and does not by itself make you compliant with any privacy law.</Alert>
        {message && <Alert tone="success">{message}</Alert>}
        {(save.isError || run.isError) && <Alert tone="danger">{errorMessage(save.error ?? run.error)}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="secondary" disabled={!r.policy.inactiveMonths && !r.policy.anonymizeAfterMonths} onClick={() => setRunning(true)}>
            Run now
          </Button>
          <Button
            size="sm"
            loading={save.isPending}
            onClick={async () => {
              setMessage(null);
              await save.mutateAsync({ inactiveMonths: toNum(values.inactiveMonths), anonymizeAfterMonths: toNum(values.anonymizeAfterMonths) });
              setForm(null);
              setMessage('Retention policy saved.');
            }}
          >
            Save policy
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={running}
        onClose={() => setRunning(false)}
        title="Apply the retention policy now?"
        tone="danger"
        confirmLabel="Run now"
        description={`Up to ${r.preview.toArchive} contact(s) will be archived and ${r.preview.toAnonymize} anonymized. Anonymization cannot be undone.`}
        onConfirm={async () => {
          const res = (await run.mutateAsync(undefined)) as { result: { archived: number; anonymized: number } };
          setMessage(`Done: ${res.result.archived} archived, ${res.result.anonymized} anonymized.`);
        }}
      />
    </Card>
  );
}

function NewPipelineDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useCrmMutation((body: { name: string }) => ({ path: '/pipelines', method: 'POST', body }));
  return (
    <Dialog open={open} onClose={onClose} title="New pipeline" description="Starts with the standard stages; edit them after creating.">
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await create.mutateAsync({ name });
            setName('');
            onClose();
          } catch (err) {
            setError(apiFormErrors(err).message);
          }
        }}
      >
        <Field label="Name">{(p) => <Input {...p} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Create</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function CrmSettingsPage() {
  const { can } = useWorkspace();
  const pipelines = usePipelines();
  const [creating, setCreating] = useState(false);
  if (!can('pipelines:manage') && !can('crm:retention_manage')) return <NoAccess title="CRM settings" what="CRM settings" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="CRM settings"
        description="Pipelines and stages for your sales process, and contact retention."
        actions={can('pipelines:manage') && (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden /> New pipeline
          </Button>
        )}
      />
      <CrmTabs />
      <div className="space-y-5">
        {can('pipelines:manage') && (pipelines.isPending ? <LoadingState /> : pipelines.isError ? <Card><ErrorState error={pipelines.error} /></Card> : pipelines.data.pipelines.map((p) => <PipelineCard key={p.id} pipeline={p} />))}
        {can('crm:retention_manage') && <RetentionCard />}
      </div>
      <NewPipelineDialog open={creating} onClose={() => setCreating(false)} />
    </PageContainer>
  );
}
