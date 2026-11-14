'use client';

import { useRef, useState } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { MARKET_FIELDS, MARKET_FIELD_LABELS, WORKBOOK_STATUS_LABELS, type MarketField } from '@mp/shared';
import type { MarketRecordsPageDto, MarketSummaryDto, WorkbookDetailDto, WorkbookVersionDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useApi, useApiMutation } from './api';
import { NoIntelAccess } from './competitors';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '—');
const size = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

function SheetMapping({ workbook }: { workbook: WorkbookDetailDto }) {
  const { can } = useWorkspace();
  const reprocess = useApiMutation<{ mapping: Record<string, unknown> }, { workbook: WorkbookDetailDto }>((b) => ({ path: `/market-intelligence/workbooks/${workbook.id}/reprocess`, method: 'POST', body: b }));
  const [edits, setEdits] = useState<Record<string, Record<string, MarketField | ''>>>({});
  const changed = Object.entries(edits).flatMap(([sheet, cols]) => Object.entries(cols).map(([i, v]) => [sheet, i, v] as const));
  const apply = () => {
    const mapping: Record<string, { columns: Record<string, MarketField | null> }> = {};
    for (const [sheet, i, v] of changed) (mapping[sheet] ??= { columns: {} }).columns[i] = v === '' ? null : v;
    reprocess.mutate({ mapping }, { onSuccess: () => setEdits({}) });
  };
  return (
    <div className="space-y-4">
      {workbook.sheets.map((s) => (
        <Card key={s.name} className="p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-foreground">{s.name}</h3>
            {s.hidden && <Badge>Hidden sheet</Badge>}
            {s.skipped ? <Badge tone="warning">Not imported</Badge> : <Badge tone="success">{s.imported} imported</Badge>}
            {s.duplicates > 0 && <Badge>{s.duplicates} duplicate(s) merged</Badge>}
            {s.skippedRows > 0 && <Badge>{s.skippedRows} empty/heading row(s) skipped</Badge>}
            {s.errorRows > 0 && <Badge tone="danger">{s.errorRows} unreadable row(s)</Badge>}
          </div>
          {s.reason && <p className="mt-2 text-sm text-muted">{s.reason}</p>}
          {s.warnings.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted">
              {s.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {s.columns.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Column mapping of sheet {s.name}</caption>
                <thead className="text-left text-xs text-subtle">
                  <tr>
                    <th className="py-1 pr-3 font-medium">Column in the file (header row {s.headerRow})</th>
                    <th className="py-1 pr-3 font-medium">Used as</th>
                    <th className="py-1 font-medium">Example values</th>
                  </tr>
                </thead>
                <tbody>
                  {s.columns.map((c) => {
                    const value = edits[s.name]?.[String(c.index)] ?? c.field ?? '';
                    return (
                      <tr key={c.index} className="border-t border-border align-top">
                        <td className="py-1.5 pr-3 font-medium text-foreground">{c.header}</td>
                        <td className="py-1.5 pr-3">
                          {can('settings:services_manage') ? (
                            <Select aria-label={`Field for column ${c.header}`} className="h-8 w-56" value={value} onChange={(e) => setEdits({ ...edits, [s.name]: { ...edits[s.name], [String(c.index)]: e.target.value as MarketField | '' } })}>
                              <option value="">Keep as extra data</option>
                              {MARKET_FIELDS.map((f) => (
                                <option key={f} value={f}>
                                  {MARKET_FIELD_LABELS[f]}
                                </option>
                              ))}
                            </Select>
                          ) : (
                            <span className="text-muted">{c.field ? MARKET_FIELD_LABELS[c.field] : 'Extra data'}</span>
                          )}
                          {c.source === 'manual' && <Badge className="ml-2">Set manually</Badge>}
                        </td>
                        <td className="py-1.5 text-xs text-muted">{c.samples.slice(0, 3).join(' · ') || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ))}
      {workbook.errors.length > 0 && (
        <Alert tone="warning" title={`${workbook.errors.length} row(s) could not be read`}>
          {workbook.errors.slice(0, 5).map((e) => `${e.sheet} row ${e.row}`).join('; ')}
        </Alert>
      )}
      {changed.length > 0 && (
        <div className="flex items-center gap-3">
          <Button loading={reprocess.isPending} onClick={apply}>
            Re-import with this mapping
          </Button>
          <p className="text-xs text-muted">Creates a new version from the stored original file. The current version stays available in the history.</p>
        </div>
      )}
      {reprocess.error && <Alert tone="danger" title={reprocess.error.message} />}
    </div>
  );
}

function Explorer({ summary }: { summary: MarketSummaryDto }) {
  const [brand, setBrand] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), pageSize: '15', ...(brand && { brand }), ...(q && { q }) });
  const records = useApi<MarketRecordsPageDto>(`/market-intelligence/records?${params.toString()}`, { keepPrevious: true });
  return (
    <section aria-labelledby="explorer" className="mt-8">
      <h2 id="explorer" className="mb-3 text-base font-semibold text-foreground">
        Brands and ads
      </h2>
      <div className="mb-3 flex flex-wrap gap-2">
        <Select aria-label="Brand" className="w-56" value={brand} onChange={(e) => { setBrand(e.target.value); setPage(1); }}>
          <option value="">All brands ({summary.totals.brands})</option>
          {summary.brands.map((b) => (
            <option key={b.brandKey} value={b.brand}>
              {b.brand} ({b.records})
            </option>
          ))}
        </Select>
        <Input aria-label="Search ads" className="w-64" placeholder="Search text, themes, platforms…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>
      {records.isPending ? (
        <LoadingState />
      ) : records.error ? (
        <ErrorState error={records.error} onRetry={() => records.refetch()} />
      ) : records.data.items.length === 0 ? (
        <EmptyState title="No ads match" description="Try another brand or search term." />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Imported advertising observations</caption>
            <thead className="text-left text-xs text-subtle">
              <tr>
                <th className="px-4 py-2 font-medium">Brand</th>
                <th className="px-3 py-2 font-medium">Platform · format</th>
                <th className="px-3 py-2 font-medium">Message</th>
                <th className="px-3 py-2 font-medium">Dates</th>
                <th className="px-3 py-2 font-medium">Source in workbook</th>
              </tr>
            </thead>
            <tbody>
              {records.data.items.map((r) => (
                <tr key={r.id} className="border-t border-border align-top">
                  <td className="px-4 py-2 font-medium text-foreground">
                    {r.brand ?? 'Unknown'} {r.inferred.includes('brand') && <Badge title="The brand came from the row above or the sheet name">inferred</Badge>}
                  </td>
                  <td className="px-3 py-2 text-muted">{[r.platform, r.format].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="max-w-md px-3 py-2 text-muted">
                    <p className="font-medium text-foreground">{r.headline ?? r.campaign ?? ''}</p>
                    <p className="line-clamp-3">{r.adText ?? r.positioning ?? r.notes ?? '—'}</p>
                    {r.creativeUrl && /^https?:\/\//.test(r.creativeUrl) && (
                      <a href={r.creativeUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline">
                        Open creative link
                      </a>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted">{[r.startDate, r.endDate].filter(Boolean).join(' → ') || 'No date'}</td>
                  <td className="px-3 py-2 text-xs text-muted">
                    v{r.provenance.workbookVersion} · {r.provenance.sheet} row {r.provenance.row}
                    {r.provenance.alsoAt.length > 0 && <span> (also row {r.provenance.alsoAt.map((a) => a.row).join(', ')})</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted">
            <span>
              {records.data.total} observation(s) · page {records.data.page}
            </span>
            <span className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button size="sm" variant="secondary" disabled={page * records.data.pageSize >= records.data.total} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </span>
          </div>
        </Card>
      )}
    </section>
  );
}

export function MarketWorkbookPage() {
  const { organization, can } = useWorkspace();
  const summary = useApi<MarketSummaryDto>('/market-intelligence/summary');
  const versions = useApi<{ items: WorkbookVersionDto[] }>('/market-intelligence/workbooks');
  const activeId = summary.data?.workbook?.id ?? null;
  const detail = useApi<{ workbook: WorkbookDetailDto }>(activeId ? `/market-intelligence/workbooks/${activeId}` : null);
  const input = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const admin = can('settings:services_manage');

  const send = async (file: File) => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await apiRequest<{ workbook: WorkbookDetailDto; unchanged: boolean }>('/market-intelligence/workbooks', { method: 'POST', organizationId: organization.id, file: { data: file, contentType: XLSX, name: file.name } });
      setNotice(r.unchanged ? { tone: 'info', text: 'This file is identical to the active version; nothing changed.' } : { tone: 'success', text: `Imported version ${r.workbook.version}: ${r.workbook.counts.records} records from ${r.workbook.counts.brands} brands.` });
      await Promise.all([summary.refetch(), versions.refetch()]);
    } catch (e) {
      setNotice({ tone: 'danger', text: (e as Error).message });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const download = async (id: string, name: string) => {
    const res = await fetch(`/api/v1/market-intelligence/workbooks/${id}/download`, { credentials: 'same-origin', headers: { 'X-Organization-Id': organization.id } });
    if (!res.ok) return setNotice({ tone: 'danger', text: 'The original file could not be downloaded.' });
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!can('intelligence:read'))
    return (
      <PageContainer>
        <NoIntelAccess />
      </PageContainer>
    );
  const s = summary.data;
  return (
    <PageContainer>
      <PageHeader
        title="Market workbook"
        description="The Brands to Ads workbook as a reusable intelligence source: brands, ad examples, platforms and creative patterns, each traceable to its sheet and row."
        actions={
          admin && (
            <>
              <input ref={input} type="file" accept=".xlsx" className="sr-only" aria-label="Choose workbook file" onChange={(e) => e.target.files?.[0] && void send(e.target.files[0])} />
              <Button loading={busy} onClick={() => input.current?.click()}>
                <Upload className="size-4" aria-hidden />
                {s?.available ? 'Replace workbook' : 'Upload workbook'}
              </Button>
            </>
          )
        }
      />
      {notice && <Alert tone={notice.tone} className="mb-4" title={notice.text} />}
      {summary.isPending ? (
        <LoadingState />
      ) : summary.error ? (
        <ErrorState error={summary.error} onRetry={() => summary.refetch()} />
      ) : !s?.available ? (
        <EmptyState
          title="No workbook has been imported yet"
          description={admin ? 'Upload the Brands to Ads .xlsx file. Every sheet is read, mapped to structured records and made available to research, strategy, content and chat.' : 'An administrator needs to upload the Brands to Ads workbook.'}
        />
      ) : (
        <>
          <Alert tone="info" className="mb-4" title="Workbook data are dated observations">
            {s.caveat}
          </Alert>
          <Card className="p-5" data-testid="workbook-status">
            <div className="flex flex-wrap items-center gap-2">
              <FileSpreadsheet className="size-5 text-muted" aria-hidden />
              <h2 className="font-semibold text-foreground">{s.workbook!.fileName}</h2>
              <Badge tone="success">Version {s.workbook!.version} · {WORKBOOK_STATUS_LABELS[s.workbook!.status]}</Badge>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div><dt className="text-xs text-subtle">Records</dt><dd className="font-medium tabular-nums">{s.totals.records}</dd></div>
              <div><dt className="text-xs text-subtle">Brands</dt><dd className="font-medium tabular-nums">{s.totals.brands}</dd></div>
              <div><dt className="text-xs text-subtle">Last updated</dt><dd className="font-medium">{when(s.workbook!.processedAt)}</dd></div>
              <div><dt className="text-xs text-subtle">Dates in the data</dt><dd className="font-medium">{s.dateSpan.from ? `${s.dateSpan.from} → ${s.dateSpan.to}` : 'None recorded'}</dd></div>
            </dl>
            <p className="mt-2 text-xs text-muted">
              {size(s.workbook!.sizeBytes)} · uploaded by {s.workbook!.uploadedBy?.name ?? 'a former member'}
              {s.workbook!.diff ? ` · vs v${s.workbook!.diff.previousVersion}: ${s.workbook!.diff.added} added, ${s.workbook!.diff.removed} removed, ${s.workbook!.diff.unchanged} unchanged` : ''}
              {s.workbook!.counts.duplicates ? ` · ${s.workbook!.counts.duplicates} exact duplicate(s) merged` : ''}
            </p>
            {admin && (
              <Button className="mt-3" size="sm" variant="secondary" onClick={() => void download(s.workbook!.id, s.workbook!.fileName)}>
                <Download className="size-4" aria-hidden />
                Download original
              </Button>
            )}
          </Card>

          <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
            {[['Platforms', s.platforms], ['Formats', s.formats], ['Themes and angles', s.themes]].map(([title, rows]) => (
              <Card key={title as string} className="p-4">
                <h3 className="text-sm font-semibold text-foreground">{title as string}</h3>
                {(rows as MarketSummaryDto['platforms']).length === 0 ? (
                  <p className="mt-1 text-xs text-muted">Not stated in the workbook.</p>
                ) : (
                  <ul className="mt-2 space-y-0.5 text-sm text-muted">
                    {(rows as MarketSummaryDto['platforms']).slice(0, 6).map((r) => (
                      <li key={r.name} className="flex justify-between gap-2">
                        <span className="truncate">{r.name}</span>
                        <span className="tabular-nums">{r.count}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>

          <Explorer summary={s} />

          <section aria-labelledby="sheets" className="mt-8">
            <h2 id="sheets" className="mb-3 text-base font-semibold text-foreground">
              Import details by sheet
            </h2>
            {detail.isPending ? <LoadingState /> : detail.error ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : <SheetMapping workbook={detail.data.workbook} />}
          </section>

          <section aria-labelledby="history" className="mt-8">
            <h2 id="history" className="mb-3 text-base font-semibold text-foreground">
              Version history
            </h2>
            <Card>
              <ul className="divide-y divide-border text-sm">
                {(versions.data?.items ?? []).map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center gap-2 px-5 py-2">
                    <span className="font-medium text-foreground">Version {v.version}</span>
                    <Badge tone={v.status === 'READY' ? 'success' : v.status === 'FAILED' ? 'danger' : 'neutral'}>{WORKBOOK_STATUS_LABELS[v.status]}</Badge>
                    <span className="text-muted">{v.fileName} · {when(v.uploadedAt)}</span>
                    {v.failure ? <span className="text-danger">{v.failure}</span> : <span className="text-muted">{v.counts.records} records</span>}
                  </li>
                ))}
              </ul>
            </Card>
          </section>
        </>
      )}
    </PageContainer>
  );
}
