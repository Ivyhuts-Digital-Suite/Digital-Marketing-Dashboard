'use client';

import { Lock, Trash2, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { SEGMENT_FIELDS, SEGMENT_FIELD_LABELS, type SegmentField } from '@mp/shared';
import type { AudienceCompareDto, AudienceExploreDto, AudienceScopeDto, PlatformAudienceDto, SavedSegmentDto, SegmentMetricsDto, SegmentRowDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage, MoneyList } from '@/features/crm/presentation';
import { formatCount, formatMoney, formatPercent, PROVIDER_LABELS } from '@/features/analytics/format';
import { useAi, useAiMutation } from '@/features/ai/api';
import { useRange } from './advanced';

const pct = (v: number | null) => (v === null ? '—' : `${v}%`);
type Tab = 'explore' | 'saved' | 'compare' | 'platform';

function MetricsCells({ m, showRevenue }: { m: SegmentMetricsDto; showRevenue: boolean }) {
  if (m.suppressed) return <td colSpan={showRevenue ? 7 : 6} className="px-3 py-2 text-muted">Fewer than 5 leads — suppressed for privacy</td>;
  return (
    <>
      <td className="px-3 py-2 text-right tabular-nums">{formatCount(m.size)}<span className="block text-xs text-muted">{pct(m.shareOfLeads)}</span></td>
      <td className="px-3 py-2 text-right tabular-nums">{pct(m.qualifiedRate)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{pct(m.conversionRate)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{pct(m.consentGrantedRate)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{m.medianDaysToConvert === null ? '—' : `${m.medianDaysToConvert} d`}</td>
      <td className="px-3 py-2 text-right tabular-nums">{m.wonDeals === null ? '—' : m.wonDeals}</td>
      {showRevenue && <td className="px-3 py-2 text-right"><MoneyList values={m.wonRevenue} /></td>}
    </>
  );
}

function SegmentTable({ rows, baseline, showRevenue }: { rows: SegmentRowDto[]; baseline: SegmentMetricsDto; showRevenue: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[52rem] text-sm">
        <caption className="sr-only">Segments</caption>
        <thead className="border-b border-border text-left text-xs text-muted">
          <tr>
            <th scope="col" className="px-5 py-2 font-medium">Segment</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Leads</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Qualified</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Converted</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Consent</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Days to convert</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Won deals</th>
            {showRevenue && <th scope="col" className="px-3 py-2 text-right font-medium">Won revenue</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          <tr className="bg-surface-muted/50"><th scope="row" className="px-5 py-2 text-left font-medium">All leads in scope</th><MetricsCells m={baseline} showRevenue={showRevenue} /></tr>
          {rows.map((s) => (
            <tr key={s.key}>
              <th scope="row" className="px-5 py-2 text-left font-normal">
                <span className="flex flex-wrap items-center gap-2">{s.label}{s.flag && <Badge tone={s.flag === 'HIGH_PERFORMING' ? 'success' : 'danger'}>{s.flag === 'HIGH_PERFORMING' ? 'High-performing' : 'Underperforming'}</Badge>}</span>
                {s.evidence && <span className="block text-xs text-muted">{s.evidence}</span>}
                {!s.flag && s.qualifiedIndex !== null && <span className="block text-xs text-muted">Qualified index {s.qualifiedIndex}</span>}
              </th>
              <MetricsCells m={s.metrics} showRevenue={showRevenue} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ScopeNotes({ s }: { s: AudienceScopeDto }) {
  return (
    <Alert tone="info" className="mt-4" title="Definition, freshness and limitations">
      <p>{s.definition}</p>
      <ul className="mt-1 list-disc pl-4">{s.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
      <p className="mt-1 text-xs">Computed {dateTimeShort(s.computedAt)}{s.latestLeadAt ? ` · newest lead ${dateTimeShort(s.latestLeadAt)}` : ''}</p>
    </Alert>
  );
}

function Explore({ range, consentedOnly }: { range: { from: string; to: string }; consentedOnly: boolean }) {
  const { can } = useWorkspace();
  const [dimension, setDimension] = useState<SegmentField>('channel');
  const fields = SEGMENT_FIELDS.filter((f) => f !== 'campaign' || can('campaigns:read'));
  const q = useAi<AudienceExploreDto>(`/audiences/explore?from=${range.from}&to=${range.to}&dimension=${dimension}&consentedOnly=${consentedOnly}`, ['audiences:read', 'leads:read'], { keepPrevious: true });
  return (
    <Card>
      <CardHeader title="Segments by dimension" action={<Select aria-label="Dimension" className="w-56" value={dimension} onChange={(e) => setDimension(e.target.value as SegmentField)}>{fields.map((f) => <option key={f} value={f}>{SEGMENT_FIELD_LABELS[f]}</option>)}</Select>} />
      {q.isPending ? <TableSkeleton rows={5} /> : q.isError ? <ErrorState error={q.error} /> : q.data.baseline.size === 0 ? (
        <EmptyState icon={UsersRound} title="No leads in this range" description="Segments are built from CRM leads received in the selected range." />
      ) : (
        <div className="pb-4">
          {q.data.crmScope === 'OWN' && <Alert tone="info" className="mx-5 mt-4">Only leads you own or that were shared with you are included.</Alert>}
          <SegmentTable rows={q.data.segments} baseline={q.data.baseline} showRevenue={can('deals:read')} />
          <div className="px-5"><ScopeNotes s={q.data} /></div>
        </div>
      )}
    </Card>
  );
}

function SegmentEditor({ onDone }: { onDone: () => void }) {
  const { can } = useWorkspace();
  const [name, setName] = useState('');
  const [rules, setRules] = useState<Array<{ field: SegmentField; op: 'in' | 'not_in'; values: string }>>([{ field: 'utm_source', op: 'in', values: '' }]);
  const create = useAiMutation(() => ({ path: '/audiences/segments', method: 'POST', body: { name, rules: rules.map((r) => ({ field: r.field, op: r.op, values: r.values.split(',').map((v) => v.trim()).filter(Boolean) })) } }));
  const fields = SEGMENT_FIELDS.filter((f) => f !== 'campaign' || can('campaigns:read'));
  return (
    <div className="space-y-3 border-t border-border px-5 py-4">
      <Field label="Segment name">{(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
      {rules.map((r, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2">
          <Select aria-label="Field" className="w-52" value={r.field} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, field: e.target.value as SegmentField } : x)))}>{fields.map((f) => <option key={f} value={f}>{SEGMENT_FIELD_LABELS[f]}</option>)}</Select>
          <Select aria-label="Operator" className="w-28" value={r.op} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, op: e.target.value as 'in' | 'not_in' } : x)))}><option value="in">is</option><option value="not_in">is not</option></Select>
          <Input aria-label="Values (comma-separated)" className="min-w-48 flex-1" placeholder="Values, comma-separated" value={r.values} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, values: e.target.value } : x)))} />
          {rules.length > 1 && <Button size="sm" variant="ghost" aria-label="Remove rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}><Trash2 className="size-3.5" aria-hidden /></Button>}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {rules.length < 5 && <Button size="sm" variant="secondary" onClick={() => setRules([...rules, { field: 'country', op: 'in', values: '' }])}>Add rule (AND)</Button>}
        <Button size="sm" disabled={!name.trim() || rules.some((r) => !r.values.trim())} loading={create.isPending} onClick={() => create.mutate(undefined, { onSuccess: onDone })}>Save segment</Button>
      </div>
      {create.isError && <Alert tone="danger">{errorMessage(create.error)}</Alert>}
    </div>
  );
}

function SavedSegments({ range, consentedOnly }: { range: { from: string; to: string }; consentedOnly: boolean }) {
  const { can } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useAi<{ items: SavedSegmentDto[] }>('/audiences/segments', 'audiences:read');
  const metrics = useAi<AudienceScopeDto & { baseline: SegmentMetricsDto; segment: SegmentRowDto }>(selected ? `/audiences/segments/${selected}/metrics?from=${range.from}&to=${range.to}&consentedOnly=${consentedOnly}` : null, ['audiences:read', 'leads:read']);
  const remove = useAiMutation((id: string) => ({ path: `/audiences/segments/${id}`, method: 'DELETE' }));
  return (
    <Card>
      <CardHeader title="Saved segments" description="Definitions over whitelisted lead fields. Segments stay in this platform; nothing is sent to ad platforms." action={can('audiences:manage') && !creating ? <Button size="sm" onClick={() => setCreating(true)}>New segment</Button> : undefined} />
      {creating && <SegmentEditor onDone={() => setCreating(false)} />}
      {list.isPending ? <TableSkeleton rows={3} /> : list.isError ? <ErrorState error={list.error} /> : !list.data.items.length ? (
        <EmptyState icon={UsersRound} title="No saved segments" description={can('audiences:manage') ? 'Create a segment from lead source, UTM, channel, country, status or consent.' : 'A marketing manager or analyst can create segments.'} />
      ) : (
        <ul className="divide-y divide-border">
          {list.data.items.map((s) => (
            <li key={s.id} className="px-5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" className="text-left" onClick={() => setSelected(selected === s.id ? null : s.id)} aria-expanded={selected === s.id}>
                  <span className="block font-medium text-primary hover:underline">{s.name}</span>
                  <span className="text-xs text-muted">{s.definition}</span>
                </button>
                {can('audiences:manage') && <Button size="sm" variant="ghost" loading={remove.isPending && remove.variables === s.id} onClick={() => remove.mutate(s.id)}>Delete</Button>}
              </div>
              {selected === s.id && (
                <div className="mt-3">
                  {metrics.isPending ? <TableSkeleton rows={2} /> : metrics.isError ? <ErrorState error={metrics.error} /> : <SegmentTable rows={[metrics.data.segment]} baseline={metrics.data.baseline} showRevenue={can('deals:read')} />}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.isError && <Alert tone="danger" className="m-5">{errorMessage(remove.error)}</Alert>}
    </Card>
  );
}

function Compare({ range, consentedOnly }: { range: { from: string; to: string }; consentedOnly: boolean }) {
  const { can } = useWorkspace();
  const saved = useAi<{ items: SavedSegmentDto[] }>('/audiences/segments', 'audiences:read');
  const [refs, setRefs] = useState<string[]>([]);
  const [dimField, setDimField] = useState<SegmentField>('utm_source');
  const [dimValue, setDimValue] = useState('');
  const q = useAi<AudienceCompareDto>(refs.length ? `/audiences/compare?from=${range.from}&to=${range.to}&consentedOnly=${consentedOnly}&refs=${encodeURIComponent(refs.join(','))}` : null, ['audiences:read', 'leads:read']);
  const add = (ref: string) => setRefs(refs.includes(ref) || refs.length >= 4 ? refs : [...refs, ref]);
  return (
    <Card>
      <CardHeader title="Compare segments" description="Up to 4 segments, each against all other leads in scope." />
      <div className="space-y-3 px-5 py-4">
        <div className="flex flex-wrap items-end gap-2">
          <Select aria-label="Add saved segment" className="w-56" value="" onChange={(e) => e.target.value && add(`seg:${e.target.value}`)}>
            <option value="">Add a saved segment…</option>
            {saved.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Select aria-label="Dimension" className="w-48" value={dimField} onChange={(e) => setDimField(e.target.value as SegmentField)}>{SEGMENT_FIELDS.filter((f) => f !== 'campaign' || can('campaigns:read')).map((f) => <option key={f} value={f}>{SEGMENT_FIELD_LABELS[f]}</option>)}</Select>
          <Input aria-label="Value" className="w-48" placeholder="Value" value={dimValue} onChange={(e) => setDimValue(e.target.value)} />
          <Button size="sm" variant="secondary" disabled={!dimValue.trim()} onClick={() => { add(`dim:${dimField}:${dimValue.trim()}`); setDimValue(''); }}>Add</Button>
          {refs.length > 0 && <Button size="sm" variant="ghost" onClick={() => setRefs([])}>Clear</Button>}
        </div>
      </div>
      {!refs.length ? <EmptyState icon={UsersRound} title="Add segments to compare" /> : q.isPending ? <TableSkeleton rows={3} /> : q.isError ? <ErrorState error={q.error} /> : (
        <div className="pb-4"><SegmentTable rows={q.data.segments} baseline={q.data.baseline} showRevenue={can('deals:read')} /><div className="px-5"><ScopeNotes s={q.data} /></div></div>
      )}
    </Card>
  );
}

function PlatformAudiences({ range }: { range: { from: string; to: string } }) {
  const q = useAi<PlatformAudienceDto>(`/audiences/platform?from=${range.from}&to=${range.to}`, ['audiences:read', 'campaigns:read'], { keepPrevious: true });
  const groups = new Map<string, PlatformAudienceDto['rows']>();
  for (const r of q.data?.rows ?? []) {
    const k = `${r.provider}|${r.breakdownType}|${r.currency}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return (
    <div className="space-y-5">
      {q.isPending ? <Card><TableSkeleton rows={4} /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : !groups.size ? (
        <Card><EmptyState icon={UsersRound} title="No platform breakdown data in this range" description="Breakdowns appear after Google Ads or Meta performance data has synced." /></Card>
      ) : (
        [...groups.entries()].map(([k, rows]) => {
          const [provider, type, currency] = k.split('|') as [keyof typeof PROVIDER_LABELS, string, string];
          return (
            <Card key={k}>
              <CardHeader title={`${PROVIDER_LABELS[provider]} · ${type.replace(/_/g, ' ')}`} description={currency} />
              <div className="overflow-x-auto">
                <table className="w-full min-w-[44rem] text-sm">
                  <caption className="sr-only">{`${PROVIDER_LABELS[provider]} ${type}`}</caption>
                  <thead className="border-b border-border text-left text-xs text-muted"><tr><th scope="col" className="px-5 py-2 font-medium">Value</th><th scope="col" className="px-3 py-2 text-right font-medium">Spend</th><th scope="col" className="px-3 py-2 text-right font-medium">Share of spend</th><th scope="col" className="px-3 py-2 text-right font-medium">Share of results</th><th scope="col" className="px-3 py-2 text-right font-medium">Efficiency</th><th scope="col" className="px-3 py-2 text-right font-medium">CTR</th><th scope="col" className="px-5 py-2 text-right font-medium">CPL</th></tr></thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((r) => (
                      <tr key={r.value}>
                        <th scope="row" className="px-5 py-2 text-left font-normal">{r.value}</th>
                        <td className="px-3 py-2 text-right tabular-nums">{formatMoney(r.spendMicros, r.currency)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{pct(r.shareOfSpend)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{pct(r.shareOfConversions)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.efficiencyIndex === null ? '—' : <Badge tone={r.efficiencyIndex >= 1.2 ? 'success' : r.efficiencyIndex <= 0.8 ? 'warning' : 'neutral'}>{r.efficiencyIndex.toFixed(2)}</Badge>}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatPercent(r.ctr)}</td>
                        <td className="px-5 py-2 text-right tabular-nums">{formatMoney(r.cplMicros, r.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          );
        })
      )}
      {q.data && <Alert tone="info" title="About platform audiences"><ul className="list-disc pl-4">{q.data.notes.map((n) => <li key={n}>{n}</li>)}</ul></Alert>}
    </div>
  );
}

export function AudiencePage() {
  const { can } = useWorkspace();
  const { range, picker } = useRange(90);
  const [consentedOnly, setConsentedOnly] = useState(false);
  const leadsTabs: Array<[Tab, string]> = can('leads:read') ? [['explore', 'Explore'], ['saved', 'Saved segments'], ['compare', 'Compare']] : [];
  const tabs: Array<[Tab, string]> = [...leadsTabs, ...(can('campaigns:read') ? ([['platform', 'Platform audiences']] as Array<[Tab, string]>) : [])];
  const [tab, setTab] = useState<Tab>(tabs[0]?.[0] ?? 'explore');
  if (!can('audiences:read') || !tabs.length) {
    return <PageContainer><PageHeader title="Audience Intelligence" /><Card><EmptyState icon={Lock} title="You don't have access to audience intelligence" description="Ask an administrator for a role that includes it." /></Card></PageContainer>;
  }
  return (
    <PageContainer className="max-w-375">
      <PageHeader title="Audience Intelligence" description="Aggregate segments of your CRM leads and platform-reported audience breakdowns. No individual records, no inferred personal characteristics, and nothing is sent to ad platforms." />
      <Card className="mb-5">
        <div className="flex flex-wrap items-end justify-between gap-3 px-5 py-4">
          {picker}
          {tab !== 'platform' && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4" checked={consentedOnly} onChange={(e) => setConsentedOnly(e.target.checked)} />
              Only leads with marketing consent
            </label>
          )}
        </div>
      </Card>
      <div role="tablist" aria-label="Audience views" className="mb-4 inline-flex flex-wrap gap-1 rounded-lg bg-surface-muted p-1">
        {tabs.map(([value, label]) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)} className={`rounded-md px-3 py-1.5 text-sm font-medium ${tab === value ? 'bg-surface text-foreground shadow-xs' : 'text-muted hover:text-foreground'}`}>{label}</button>
        ))}
      </div>
      {tab === 'explore' && <Explore range={range} consentedOnly={consentedOnly} />}
      {tab === 'saved' && <SavedSegments range={range} consentedOnly={consentedOnly} />}
      {tab === 'compare' && <Compare range={range} consentedOnly={consentedOnly} />}
      {tab === 'platform' && <PlatformAudiences range={range} />}
    </PageContainer>
  );
}
