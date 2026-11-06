'use client';

import Link from 'next/link';
import { Info } from 'lucide-react';
import { useState } from 'react';
import { ATTRIBUTION_MODELS, type AttributionModel } from '@mp/shared';
import { ApiError } from '@/lib/api-client';
import { useWorkspace } from '@/lib/session';
import { ProviderDot } from '@/features/analytics/charts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { useAttributionSettings, useReconciliation, useUpdateAttributionSettings } from './api';
import { LeadsTabs, NoLeadAccess } from './leads-list-page';
import { sourceLabel } from './presentation';

const day = (d: Date) => d.toISOString().slice(0, 10);
const PLATFORM = { GOOGLE_ADS: 'Google Ads', META_ADS: 'Meta Ads' } as const;
const fmt = (n: number | null) => (n === null ? '—' : Number.isInteger(n) ? n.toLocaleString() : n.toFixed(2));

function AttributionSettingsCard() {
  const { can } = useWorkspace();
  const settings = useAttributionSettings();
  const update = useUpdateAttributionSettings();
  const [draft, setDraft] = useState<{ model: AttributionModel; lookbackDays: string } | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  if (!settings.data) return null;
  const current = draft ?? { model: settings.data.model, lookbackDays: String(settings.data.lookbackDays) };
  const editable = can('leads:manage');
  const days = Number(current.lookbackDays);
  return (
    <Card>
      <CardHeader title="Lead attribution settings" description="Applied to every lead; changing them recalculates attribution from stored touchpoints. Manual attributions are kept." />
      <div className="grid grid-cols-1 items-end gap-4 p-5 sm:grid-cols-[1fr_1fr_auto]">
        <Field label="Model">
          {(field) => (
            <Select {...field} disabled={!editable} value={current.model} onChange={(e) => setDraft({ ...current, model: e.target.value as AttributionModel })}>
              {ATTRIBUTION_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m === 'LAST_TOUCH' ? 'Last touch (most recent non-direct)' : 'First touch'}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Attribution window (days)" error={draft && (!Number.isInteger(days) || days < 1 || days > 90) ? 'Between 1 and 90' : undefined}>
          {(field) => <Input {...field} disabled={!editable} type="number" min={1} max={90} value={current.lookbackDays} onChange={(e) => setDraft({ ...current, lookbackDays: e.target.value })} />}
        </Field>
        {editable && (
          <Button
            disabled={!draft || !Number.isInteger(days) || days < 1 || days > 90}
            loading={update.isPending}
            onClick={() =>
              update.mutate(
                { model: current.model, lookbackDays: days },
                {
                  onSuccess: (r) => {
                    setDraft(null);
                    setNotice({ tone: 'success', text: `Saved. Attribution recalculated for ${r.recalculated} leads.` });
                  },
                  onError: (e) => setNotice({ tone: 'danger', text: e instanceof ApiError ? e.message : 'Could not save' }),
                },
              )
            }
          >
            Save & recalculate
          </Button>
        )}
      </div>
      {notice && <Alert tone={notice.tone} className="mx-5 mb-5">{notice.text}</Alert>}
    </Card>
  );
}

export function ReconciliationPage() {
  const { can } = useWorkspace();
  const today = new Date();
  const [range, setRange] = useState({ from: day(new Date(today.getTime() - 29 * 86_400_000)), to: day(today) });
  const rec = useReconciliation(range.from, range.to);
  if (!can('leads:read')) return <NoLeadAccess />;
  if (!can('campaigns:read')) {
    return (
      <PageContainer>
        <PageHeader title="Lead reconciliation" />
        <LeadsTabs />
        <Card>
          <EmptyState title="Campaign access required" description="Reconciliation compares leads with campaign data, which your role cannot view." />
        </Card>
      </PageContainer>
    );
  }
  const data = rec.data;
  const invalid = range.from > range.to;

  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Lead reconciliation" description="Individually received CRM leads next to the lead counts the ad platforms report. They are different measurements and are never added together." />
      <LeadsTabs />
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">From</span>
          <Input type="date" aria-label="From" className="w-40" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">To</span>
          <Input type="date" aria-label="To" className="w-40" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        {data && <p className="pb-2 text-xs text-muted">CRM leads by submission time ({data.timezone}).</p>}
      </div>

      {invalid ? (
        <Alert tone="warning">The start date must be before the end date.</Alert>
      ) : rec.error && !data ? (
        <Card>
          <ErrorState error={rec.error} onRetry={() => rec.refetch()} />
        </Card>
      ) : !data ? (
        <Card>
          <TableSkeleton rows={5} />
        </Card>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {[
              ['CRM leads', data.totals.crmLeads, 'Individual records received'],
              ['Attributed', data.totals.attributed, 'Campaign identified'],
              ['Partial', data.totals.partial, 'Platform known, campaign not'],
              ['Manual', data.totals.manual, 'Assigned by a member'],
              ['Organic / referral', data.totals.organicOrReferral, 'Incl. direct'],
              ['Unattributed', data.totals.unattributed, 'No evidence'],
              ['Qualified', data.totals.qualified, 'Status qualified or converted'],
            ].map(([label, value, hint]) => (
              <Card key={label as string} className="p-4">
                <p className="text-xs font-medium text-muted">{label}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{(value as number).toLocaleString()}</p>
                <p className="mt-0.5 text-xs text-subtle">{hint}</p>
              </Card>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="By platform" description="Platform-reported leads use the definitions in Settings → Analytics." />
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border text-xs text-muted">
                    <tr>
                      <th scope="col" className="px-5 py-2 text-left font-medium">Platform</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Platform-reported leads</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">CRM leads from its lead forms</th>
                      <th scope="col" className="px-5 py-2 text-right font-medium">CRM leads attributed to it</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.platforms.map((p) => (
                      <tr key={p.provider}>
                        <th scope="row" className="px-5 py-2.5 text-left font-medium text-foreground">
                          <span className="flex items-center gap-2">
                            <ProviderDot provider={p.provider} />
                            {PLATFORM[p.provider]}
                          </span>
                        </th>
                        <td className="px-3 py-2.5 text-right tabular-nums">{p.platformReportedLeads === null ? <span className="text-subtle" title="No lead tracking reported for this period">not reported</span> : fmt(p.platformReportedLeads)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{p.crmLeadsFromProviderForms}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums">{p.crmLeadsAttributed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            <Card>
              <CardHeader title="CRM leads by source" />
              <ul className="divide-y divide-border">
                {data.totals.bySource.map((s) => (
                  <li key={s.sourceType} className="flex justify-between px-5 py-2.5 text-sm">
                    <span className="text-foreground">{sourceLabel(s.sourceType)}</span>
                    <span className="font-semibold tabular-nums text-foreground">{s.count}</span>
                  </li>
                ))}
                {data.totals.bySource.length === 0 && <li className="px-5 py-6 text-center text-sm text-muted">No leads in this period.</li>}
              </ul>
            </Card>
          </div>

          <Card>
            <CardHeader title="By campaign" description="Difference = CRM leads − platform-reported leads." />
            {data.campaigns.length === 0 ? (
              <EmptyState title="No campaign-level leads in this period" description="Neither the platforms nor the CRM recorded leads for a specific campaign." className="py-8" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border text-xs text-muted">
                    <tr>
                      <th scope="col" className="px-5 py-2 text-left font-medium">Campaign</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Platform-reported</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">CRM leads</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">CRM qualified</th>
                      <th scope="col" className="px-5 py-2 text-right font-medium">Difference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.campaigns.map((c) => (
                      <tr key={c.campaignId}>
                        <th scope="row" className="max-w-80 px-5 py-2.5 text-left font-medium">
                          <span className="flex min-w-0 items-center gap-2">
                            <ProviderDot provider={c.provider} />
                            <Link href={`/campaigns/${c.campaignId}`} className="truncate text-foreground hover:text-primary">{c.name}</Link>
                          </span>
                        </th>
                        <td className="px-3 py-2.5 text-right tabular-nums">{fmt(c.platformReportedLeads)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <Link href={`/crm/leads?campaignIds=${c.campaignId}`} className="text-primary hover:underline">{c.crmLeads}</Link>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{c.crmQualified}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums text-muted">{c.difference === null ? '—' : c.difference > 0 ? `+${fmt(c.difference)}` : fmt(c.difference)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Alert tone="info" title="Why the numbers differ">
            <ul className="list-disc space-y-1 pl-4">
              {data.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </Alert>
          <AttributionSettingsCard />
        </div>
      )}
      <p className="mt-4 flex items-center gap-1.5 text-xs text-muted">
        <Info className="size-3.5" aria-hidden /> A lead counts once even if it submitted several times; test leads are excluded.
      </p>
    </PageContainer>
  );
}
