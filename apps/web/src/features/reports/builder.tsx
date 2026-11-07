'use client';

import Link from 'next/link';
import { FileChartColumn, Lock } from 'lucide-react';
import { useState } from 'react';
import { REPORT_RANGE_LABELS, REPORT_RANGE_PRESETS, REPORT_SECTION_LABELS, REPORT_SECTIONS, REPORT_TEMPLATES, type ReportRangePreset, type ReportSection } from '@mp/shared';
import type { ReportDefinitionDto, ReportDocumentDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, TableSkeleton } from '@/components/ui/states';
import { errorMessage } from '@/features/crm/presentation';
import { useAi, useAiMutation } from '@/features/ai/api';
import { downloadFile, ReportView } from './view';

export interface ReportConfig {
  title: string;
  sections: ReportSection[];
  rangePreset: ReportRangePreset;
  from?: string;
  to?: string;
  compare: boolean;
  currency?: string;
}

export function ReportsTabs({ active }: { active: 'build' | 'scheduled' }) {
  return (
    <nav aria-label="Reports sections" className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
      {([['build', '/reports', 'Build & export'], ['scheduled', '/reports/scheduled', 'Scheduled reports']] as const).map(([k, href, label]) => (
        <Link key={k} href={href} aria-current={active === k ? 'page' : undefined} className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${active === k ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground'}`}>{label}</Link>
      ))}
    </nav>
  );
}

export function NoReportAccess({ title }: { title: string }) {
  return <PageContainer><PageHeader title={title} /><Card><EmptyState icon={Lock} title="You don't have access to reports" description="Ask an administrator for a role that includes reports." /></Card></PageContainer>;
}

/** Report content editor shared by the builder and the schedule form. */
export function ConfigEditor({ value, onChange, allowCustomRange = true }: { value: ReportConfig; onChange: (v: ReportConfig) => void; allowCustomRange?: boolean }) {
  const toggle = (s: ReportSection) => onChange({ ...value, sections: value.sections.includes(s) ? value.sections.filter((x) => x !== s) : [...value.sections, s] });
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 sm:col-span-2"><span className="text-xs font-medium text-muted">Report title</span><Input value={value.title} maxLength={150} onChange={(e) => onChange({ ...value, title: e.target.value })} /></label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Period</span>
          <Select aria-label="Period" value={value.rangePreset} onChange={(e) => onChange({ ...value, rangePreset: e.target.value as ReportRangePreset })}>
            {[...REPORT_RANGE_PRESETS, ...(allowCustomRange ? (['custom'] as const) : [])].map((p) => <option key={p} value={p}>{REPORT_RANGE_LABELS[p]}</option>)}
          </Select>
        </label>
        <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">Currency (optional)</span><Input value={value.currency ?? ''} maxLength={3} placeholder="All" onChange={(e) => onChange({ ...value, currency: e.target.value.toUpperCase() || undefined })} /></label>
        {value.rangePreset === 'custom' && (
          <>
            <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">From</span><Input type="date" value={value.from ?? ''} onChange={(e) => onChange({ ...value, from: e.target.value })} /></label>
            <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">To</span><Input type="date" value={value.to ?? ''} onChange={(e) => onChange({ ...value, to: e.target.value })} /></label>
          </>
        )}
      </div>
      <fieldset>
        <legend className="text-sm font-medium">Sections</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {REPORT_SECTIONS.map((s) => (
            <label key={s} className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={value.sections.includes(s)} onChange={() => toggle(s)} />{REPORT_SECTION_LABELS[s]}</label>
          ))}
        </div>
      </fieldset>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={value.compare} onChange={(e) => onChange({ ...value, compare: e.target.checked })} />Compare with the previous period</label>
    </div>
  );
}

export const cleanConfig = (c: ReportConfig) => ({ title: c.title.trim(), sections: c.sections, rangePreset: c.rangePreset, compare: c.compare, ...(c.rangePreset === 'custom' && { from: c.from, to: c.to }), ...(c.currency && { currency: c.currency }) });
export const fromTemplate = (key: string): ReportConfig => {
  const t = REPORT_TEMPLATES.find((x) => x.key === key) ?? REPORT_TEMPLATES[0]!;
  return { title: t.name, sections: [...t.sections], rangePreset: t.rangePreset, compare: t.compare };
};

export function ReportsPage() {
  const { can, organization } = useWorkspace();
  const [config, setConfig] = useState<ReportConfig>(() => fromTemplate('executive'));
  const [report, setReport] = useState<ReportDocumentDto | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const saved = useAi<{ items: ReportDefinitionDto[] }>('/reports/definitions', 'reports:read');
  const preview = useAiMutation((c: ReportConfig) => ({ path: '/reports/preview', method: 'POST', body: { config: cleanConfig(c) } }));
  const save = useAiMutation((c: ReportConfig) => ({ path: '/reports/definitions', method: 'POST', body: { config: cleanConfig(c) } }));
  const remove = useAiMutation((id: string) => ({ path: `/reports/definitions/${id}`, method: 'DELETE' }));
  if (!can('reports:read')) return <NoReportAccess title="Reports" />;
  const download = async (format: 'pdf' | 'csv') => {
    setDownloading(format);
    setDownloadError(null);
    try {
      await downloadFile(organization.id, `/reports/export?format=${format}`, { config: cleanConfig(config) });
    } catch (e) {
      setDownloadError((e as Error).message);
    } finally {
      setDownloading(null);
    }
  };
  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Reports" description="Build a report from templates or your own configuration, preview it, and download it as PDF or CSV. Every value shows whether it is platform-reported, from your CRM, or computed." />
      <ReportsTabs active="build" />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader
            title="Report configuration"
            action={
              <Select aria-label="Start from a template" className="w-56" value="" onChange={(e) => e.target.value && (setConfig(fromTemplate(e.target.value)), setReport(null))}>
                <option value="">Start from a template…</option>
                {REPORT_TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
              </Select>
            }
          />
          <div className="space-y-4 px-5 py-4">
            <ConfigEditor value={config} onChange={setConfig} />
            <div className="flex flex-wrap gap-2 border-t border-border pt-4">
              <Button disabled={!config.sections.length || !config.title.trim()} loading={preview.isPending} onClick={() => preview.mutate(config, { onSuccess: (r) => setReport((r as { report: ReportDocumentDto }).report) })}>Preview</Button>
              <Button variant="secondary" disabled={!config.sections.length} loading={downloading === 'pdf'} onClick={() => download('pdf')}>Download PDF</Button>
              <Button variant="secondary" disabled={!config.sections.length} loading={downloading === 'csv'} onClick={() => download('csv')}>Download CSV</Button>
              {can('reports:manage') && <Button variant="ghost" loading={save.isPending} onClick={() => save.mutate(config)}>Save report</Button>}
            </div>
            {preview.isError && <Alert tone="danger">{errorMessage(preview.error)}</Alert>}
            {downloadError && <Alert tone="danger">{downloadError}</Alert>}
            {save.isSuccess && <p className="text-sm text-success">Saved.</p>}
            {save.isError && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
          </div>
        </Card>
        <Card>
          <CardHeader title="Saved reports" />
          {saved.isPending ? <TableSkeleton rows={3} /> : !saved.data?.items.length ? (
            <EmptyState icon={FileChartColumn} title="No saved reports" description={can('reports:manage') ? 'Save a configuration to reuse it or schedule it.' : 'Report managers can save reports.'} />
          ) : (
            <ul className="divide-y divide-border">
              {saved.data.items.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 px-5 py-2.5">
                  <button type="button" className="min-w-0 text-left" onClick={() => { setConfig(d.config as unknown as ReportConfig); setReport(null); }}>
                    <span className="block truncate font-medium text-primary hover:underline">{d.config.title}</span>
                    <span className="text-xs text-muted">{d.config.sections.length} section(s)</span>
                  </button>
                  {can('reports:manage') && <Button size="sm" variant="ghost" loading={remove.isPending && remove.variables === d.id} onClick={() => remove.mutate(d.id)}>Delete</Button>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <div className="mt-5">{report ? <ReportView report={report} /> : <Card><EmptyState icon={FileChartColumn} title="No preview yet" description="Choose sections and a period, then select Preview." /></Card>}</div>
    </PageContainer>
  );
}
