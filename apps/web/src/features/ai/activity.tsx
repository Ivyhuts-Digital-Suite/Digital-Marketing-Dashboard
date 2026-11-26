'use client';

import { Activity, Eye } from 'lucide-react';
import { useState } from 'react';
import { AI_AGENT_IDS, AI_AGENT_LABELS, AI_PROVIDER_LABELS, AUTOPILOT_CADENCE_RANGE, AUTOPILOT_JOB_LABELS, AUTOPILOT_JOBS, type AiAgentId } from '@mp/shared';
import type { AiExecutionDto, AiExecutionTraceDto, AiSettingsDto, AiUsageDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage, Pagination } from '@/features/crm/presentation';
import { useAi, useAiMutation, useAiStatus } from './api';
import { AiNoAccess, AiTabs } from './shared';

const STATUS_TONES = { SUCCEEDED: 'success', FAILED: 'danger', BLOCKED: 'warning', CANCELLED: 'neutral', RUNNING: 'primary' } as const;

function UsageCard() {
  const usage = useAi<AiUsageDto>('/ai/usage', 'ai:usage_read');
  if (usage.isPending) return <Card><TableSkeleton rows={2} /></Card>;
  if (usage.isError) return <Card><ErrorState error={usage.error} /></Card>;
  const u = usage.data;
  return (
    <Card>
      <CardHeader title={`Usage — ${u.month}`} description="Tokens are counted for every attempt, including failed and retried ones." />
      <div className="space-y-4 px-5 py-4">
        {u.warning && <Alert tone="warning">{u.warning}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <div><p className="text-xs text-muted">Tokens used</p><p className="text-2xl font-semibold tabular-nums">{u.used.tokens.toLocaleString()}</p><p className="text-xs text-muted">Budget {u.limits.monthlyTokens === null ? 'unlimited' : u.limits.monthlyTokens.toLocaleString()}</p></div>
          <div><p className="text-xs text-muted">Estimated cost</p><p className="text-2xl font-semibold tabular-nums">{u.byProvider.length > 0 && u.byProvider.every((p) => p.provider === 'test') ? 'n/a (test provider)' : u.used.unpricedTokens && Number(u.used.costUsd) === 0 ? 'Unknown' : `${u.used.costUsd}`}</p><p className="text-xs text-muted">{u.used.unpricedTokens ? `${u.used.unpricedTokens.toLocaleString()} tokens on models without configured pricing` : u.limits.monthlyCostUsd ? `Budget $${u.limits.monthlyCostUsd}` : 'No cost budget'}</p></div>
          <div><p className="text-xs text-muted">In progress (reserved)</p><p className="text-2xl font-semibold tabular-nums">{u.used.reservedTokens.toLocaleString()}</p>{u.percentUsed !== null && <p className="text-xs text-muted">{u.percentUsed}% of budget used</p>}</div>
        </div>
        {u.percentUsed !== null && (
          <div className="h-2 overflow-hidden rounded-full bg-surface-muted" role="img" aria-label={`${u.percentUsed}% of the monthly AI budget used`}>
            <div className={cn('h-full rounded-full', u.percentUsed >= 100 ? 'bg-danger' : u.percentUsed >= u.limits.warnAtPercent ? 'bg-warning' : 'bg-primary')} style={{ width: `${Math.min(100, u.percentUsed)}%` }} />
          </div>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <table className="w-full text-sm">
            <caption className="mb-1 text-left text-xs font-medium text-muted">By agent</caption>
            <thead className="text-left text-xs text-muted"><tr><th scope="col" className="py-1 font-medium">Agent</th><th scope="col" className="py-1 text-right font-medium">Runs</th><th scope="col" className="py-1 text-right font-medium">Failures</th><th scope="col" className="py-1 text-right font-medium">Tokens</th></tr></thead>
            <tbody>{u.byAgent.map((a) => <tr key={a.agentId}><th scope="row" className="py-1 text-left font-normal">{AI_AGENT_LABELS[a.agentId]}</th><td className="py-1 text-right tabular-nums">{a.runs}</td><td className="py-1 text-right tabular-nums">{a.failures}</td><td className="py-1 text-right tabular-nums">{a.tokens.toLocaleString()}{a.limit ? ` / ${a.limit.toLocaleString()}` : ''}</td></tr>)}</tbody>
          </table>
          <table className="w-full text-sm">
            <caption className="mb-1 text-left text-xs font-medium text-muted">By provider and model</caption>
            <thead className="text-left text-xs text-muted"><tr><th scope="col" className="py-1 font-medium">Model</th><th scope="col" className="py-1 text-right font-medium">Runs</th><th scope="col" className="py-1 text-right font-medium">Tokens</th><th scope="col" className="py-1 text-right font-medium">Cost</th></tr></thead>
            <tbody>
              {u.byProvider.length ? u.byProvider.map((p) => <tr key={`${p.provider}:${p.model}`}><th scope="row" className="py-1 text-left font-normal">{p.provider === 'test' ? 'Test provider' : AI_PROVIDER_LABELS[p.provider as keyof typeof AI_PROVIDER_LABELS] ?? p.provider} · {p.model}</th><td className="py-1 text-right tabular-nums">{p.runs}</td><td className="py-1 text-right tabular-nums">{p.tokens.toLocaleString()}</td><td className="py-1 text-right tabular-nums">{p.provider === 'test' ? 'n/a (test)' : p.costUsd === null ? 'unknown' : `${p.costUsd}`}</td></tr>) : <tr><td colSpan={4} className="py-2 text-muted">No model usage yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted">{u.pricing.length ? `Pricing configured for ${u.pricing.map((p) => `${p.key} (as of ${p.asOf})`).join(', ')}.` : 'No provider pricing is configured, so costs are not estimated.'}</p>
      </div>
    </Card>
  );
}

function ExecutionsCard() {
  const { can } = useWorkspace();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [traceId, setTraceId] = useState<string | null>(null);
  const list = useAi<{ items: AiExecutionDto[]; pagination: { page: number; limit: number; total: number; totalPages: number } }>(`/ai/executions?page=${page}&limit=20${status ? `&status=${status}` : ''}`, 'ai:usage_read', { keepPrevious: true });
  const trace = useAi<{ trace: AiExecutionTraceDto }>(traceId ? `/ai/executions/${traceId}/trace` : null, 'ai:settings_manage');
  return (
    <Card>
      <CardHeader
        title="Recent agent runs"
        action={
          <Select aria-label="Status" className="w-36" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All</option>
            <option value="SUCCEEDED">Succeeded</option>
            <option value="FAILED">Failed</option>
            <option value="BLOCKED">Blocked</option>
            <option value="CANCELLED">Cancelled</option>
            <option value="RUNNING">Running</option>
          </Select>
        }
      />
      {list.isPending ? <TableSkeleton rows={4} /> : list.isError ? <ErrorState error={list.error} /> : !list.data.items.length ? (
        <EmptyState icon={Activity} title="No AI runs yet" />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Agent runs</caption>
              <thead className="border-b border-border text-left text-xs text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">Run</th>
                  <th scope="col" className="px-3 py-2 font-medium">Status</th>
                  <th scope="col" className="px-3 py-2 font-medium">Provider / model</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Tokens</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Cost</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Duration</th>
                  <th scope="col" className="px-4 py-2"><span className="sr-only">Inspect</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.data.items.map((e) => (
                  <tr key={e.id}>
                    <th scope="row" className="px-4 py-2 text-left font-normal">
                      <span className="block font-medium">{AI_AGENT_LABELS[e.agentId]} · {e.operation.toLowerCase().replace('_', ' ')}</span>
                      <span className="text-xs text-muted">{dateTimeShort(e.startedAt)} · {e.actor.user?.name ?? 'System'} · v{e.agentVersion}{e.toolCalls.length ? ` · ${e.toolCalls.length} tool call(s)${e.toolCalls.some((t) => !t.ok) ? `, ${e.toolCalls.filter((t) => !t.ok).length} refused` : ''}` : ''}</span>
                      {e.error && <span className="block text-xs text-danger">{e.error.category}: {e.error.message}</span>}
                    </th>
                    <td className="px-3 py-2"><Badge tone={STATUS_TONES[e.status]}>{e.status.toLowerCase()}</Badge>{e.attempts > 1 && <span className="ml-1 text-xs text-muted">{e.attempts} model calls</span>}</td>
                    <td className="px-3 py-2 text-muted">{e.provider ? `${e.provider === 'test' ? 'test' : e.provider} · ${e.model}` : 'no model call'}{e.fallbackFrom && <span className="block text-xs text-warning">fallback from {e.fallbackFrom}</span>}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{e.usage.totalTokens.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{e.provider === 'test' ? 'n/a (test)' : e.cost.priced ? `${e.cost.usd}` : e.usage.totalTokens ? 'unknown' : '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted">{e.durationMs === null ? '—' : `${(e.durationMs / 1000).toFixed(1)} s`}</td>
                    <td className="px-4 py-2 text-right">{can('ai:settings_manage') && e.hasTrace && <Button size="sm" variant="ghost" onClick={() => setTraceId(e.id)} aria-label="Inspect redacted prompt and response"><Eye className="size-3.5" aria-hidden /></Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination {...list.data.pagination} onPage={setPage} />
        </>
      )}
      <Dialog open={Boolean(traceId)} onClose={() => setTraceId(null)} size="lg" title="Redacted execution trace" description="Emails, phone numbers and secrets are removed. This view is recorded in the audit log.">
        {trace.isPending ? <LoadingState /> : trace.isError ? <ErrorState error={trace.error} /> : trace.data ? (
          <div className="space-y-3">
            <div><h3 className="text-sm font-semibold">Prompt (excerpt)</h3><pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-muted p-3 text-xs">{trace.data.trace.prompt}</pre></div>
            <div><h3 className="text-sm font-semibold">Response (excerpt)</h3><pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-muted p-3 text-xs">{trace.data.trace.response}</pre></div>
          </div>
        ) : null}
      </Dialog>
    </Card>
  );
}

function SettingsCard() {
  const status = useAiStatus();
  const settings = useAi<{ settings: AiSettingsDto }>('/ai/settings', 'ai:settings_manage');
  const [draft, setDraft] = useState<AiSettingsDto | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [checks, setChecks] = useState<Record<string, string>>({});
  const save = useAiMutation((body: Record<string, unknown>) => ({ path: '/ai/settings', method: 'PUT', body }));
  const check = useAiMutation((p: string) => ({ path: `/ai/providers/${p}/check`, method: 'POST' }));
  if (settings.isPending || status.isPending) return <Card><LoadingState /></Card>;
  if (settings.isError) return <Card><ErrorState error={settings.error} /></Card>;
  const s = draft ?? settings.data.settings;
  const setAgent = (id: AiAgentId, patch: Partial<AiSettingsDto['agents'][AiAgentId]>) => setDraft({ ...s, agents: { ...s.agents, [id]: { ...s.agents[id], ...patch } } });
  return (
    <Card>
      <CardHeader title="Providers & settings" description="One AI provider serves the whole organization. Choose it and manage its API key in Integration & AI settings; keys are encrypted and never shown here." />
      <div className="space-y-5 px-5 py-4">
        <div>
          <h3 className="mb-2 text-sm font-semibold">Providers</h3>
          <ul className="space-y-1 text-sm">
            {status.data?.providers.map((p) => (
              <li key={p.provider} className="flex flex-wrap items-center justify-between gap-2">
                <span>{p.label}{p.model ? ` · ${p.model}` : ''}{p.configured && p.provider !== 'test' && <Badge tone="primary" className="ml-2">Active</Badge>}</span>
                <span className="flex items-center gap-2">
                  {p.configured ? <Badge tone="success">In use</Badge> : <Badge>{p.reason ?? 'Not the active provider'}</Badge>}
                  {p.configured && p.provider !== 'test' && (
                    <Button size="sm" variant="ghost" loading={check.isPending && check.variables === p.provider} onClick={async () => {
                      try {
                        const r = (await check.mutateAsync(p.provider)) as { check: { ok: boolean; latencyMs: number; category: string | null } };
                        setChecks({ ...checks, [p.provider]: r.check.ok ? `Live check passed (${r.check.latencyMs} ms)` : `Live check failed: ${r.check.category}` });
                      } catch (e) {
                        setChecks({ ...checks, [p.provider]: errorMessage(e) });
                      }
                    }}>Live check</Button>
                  )}
                  {checks[p.provider] && <span className="text-xs text-muted">{checks[p.provider]}</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-muted">Research search: {status.data?.search.configured ? status.data.search.provider : 'not configured (research uses model knowledge only)'} · No automatic fallback: if the active provider fails, the error is shown and nothing is sent elsewhere. {status.data?.unavailableReason ? `Unavailable: ${status.data.unavailableReason}` : ''}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Monthly token budget" hint="Empty = unlimited">{(p) => <Input {...p} type="number" min={1000} value={s.budgets.monthlyTokens ?? ''} onChange={(e) => setDraft({ ...s, budgets: { ...s.budgets, monthlyTokens: e.target.value ? Number(e.target.value) : null } })} />}</Field>
          <Field label="Monthly cost budget (USD)" hint="Needs configured pricing">{(p) => <Input {...p} type="number" min={0.01} step="0.01" value={s.budgets.monthlyCostUsd ?? ''} onChange={(e) => setDraft({ ...s, budgets: { ...s.budgets, monthlyCostUsd: e.target.value ? Number(e.target.value) : null } })} />}</Field>
          <Field label="Warn at (%)">{(p) => <Input {...p} type="number" min={10} max={100} value={s.budgets.warnAtPercent} onChange={(e) => setDraft({ ...s, budgets: { ...s.budgets, warnAtPercent: Number(e.target.value) } })} />}</Field>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="mb-1 text-left text-xs font-medium text-muted">Agents</caption>
            <thead className="text-left text-xs text-muted"><tr><th scope="col" className="py-1 font-medium">Agent</th><th scope="col" className="py-1 font-medium">Enabled</th><th scope="col" className="py-1 font-medium">Provider</th><th scope="col" className="py-1 font-medium">Model override</th><th scope="col" className="py-1 font-medium">Monthly tokens</th></tr></thead>
            <tbody>
              {AI_AGENT_IDS.map((id) => (
                <tr key={id}>
                  <th scope="row" className="py-1 pr-2 text-left font-normal">{AI_AGENT_LABELS[id]}</th>
                  <td className="py-1 pr-2"><input type="checkbox" aria-label={`Enable ${AI_AGENT_LABELS[id]}`} checked={s.agents[id].enabled} onChange={(e) => setAgent(id, { enabled: e.target.checked })} /></td>
                  <td className="py-1 pr-2">
                    <span className="text-xs text-muted">{status.data?.activeProvider ? AI_PROVIDER_LABELS[status.data.activeProvider] : 'No active provider'}</span>
                  </td>
                  <td className="py-1 pr-2"><Input aria-label={`${AI_AGENT_LABELS[id]} model`} className="h-8 w-44" value={s.agents[id].model ?? ''} onChange={(e) => setAgent(id, { model: e.target.value || null })} placeholder="Provider default" /></td>
                  <td className="py-1"><Input aria-label={`${AI_AGENT_LABELS[id]} monthly tokens`} type="number" min={1000} className="h-8 w-32" value={s.agents[id].monthlyTokens ?? ''} onChange={(e) => setAgent(id, { monthlyTokens: e.target.value ? Number(e.target.value) : null })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.brainAutoRefresh} onChange={(e) => setDraft({ ...s, brainAutoRefresh: e.target.checked })} /> Refresh the Marketing Brain automatically</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.autopilot} onChange={(e) => setDraft({ ...s, autopilot: e.target.checked })} /> Autopilot: research, analyse and recommend automatically, then wait for my approval</label>
        {s.autopilot && (
          <fieldset className="rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-medium">How often Autopilot repeats each job (hours)</legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {AUTOPILOT_JOBS.map((job) => (
                <label key={job} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-muted">{AUTOPILOT_JOB_LABELS[job]}</span>
                  <input type="number" min={AUTOPILOT_CADENCE_RANGE.min} max={AUTOPILOT_CADENCE_RANGE.max} aria-label={`${AUTOPILOT_JOB_LABELS[job]} interval in hours`} className="w-24 rounded-md border border-border bg-surface px-2 py-1 text-right tabular-nums" value={s.autopilotCadenceHours[job]} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (Number.isFinite(n)) setDraft({ ...s, autopilotCadenceHours: { ...s.autopilotCadenceHours, [job]: Math.min(AUTOPILOT_CADENCE_RANGE.max, Math.max(AUTOPILOT_CADENCE_RANGE.min, n)) } }); }} />
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">Defaults: analysis and optimization daily, research every 12 h, scans weekly, strategy review monthly. Evidence-based recommendations are re-checked every hour regardless.</p>
          </fieldset>
        )}
        <p className="text-xs text-muted">Limits: {s.limits.maxConcurrent} concurrent runs, {s.limits.maxRunsPerHour} runs/hour, {s.limits.maxOutputTokens.toLocaleString()} output tokens per response (server configuration).</p>
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={!draft} onClick={() => { setDraft(null); setMessage(null); }}>Reset</Button>
          <Button loading={save.isPending} disabled={!draft} onClick={async () => {
            setMessage(null);
            try {
              await save.mutateAsync({ budgets: s.budgets, agents: Object.fromEntries(AI_AGENT_IDS.map((id) => [id, { enabled: s.agents[id].enabled, provider: null, model: s.agents[id].model, monthlyTokens: s.agents[id].monthlyTokens }])), brainAutoRefresh: s.brainAutoRefresh, autopilot: s.autopilot, autopilotCadenceHours: s.autopilotCadenceHours, version: s.version });
              setDraft(null);
              setMessage({ tone: 'success', text: 'AI settings saved.' });
            } catch (e) {
              setMessage({ tone: 'danger', text: errorMessage(e) });
            }
          }}>Save settings</Button>
        </div>
      </div>
    </Card>
  );
}

export function AiActivityPage() {
  const { can } = useWorkspace();
  if (!can('ai:usage_read')) return <AiNoAccess title="AI activity" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader title="AI activity" description="Every agent run with provider, model, tokens, estimated cost and outcome." />
      <AiTabs />
      <div className="space-y-5">
        <UsageCard />
        <ExecutionsCard />
        {can('ai:settings_manage') && <SettingsCard />}
      </div>
    </PageContainer>
  );
}
