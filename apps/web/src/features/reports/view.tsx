'use client';

import { API_PREFIX, ORGANIZATION_HEADER } from '@mp/shared';
import type { ReportDocumentDto, ReportSectionDto, ReportValueOrigin } from '@mp/types';
import { Alert, Badge, Card, CardHeader, type BadgeTone } from '@/components/ui/primitives';
import { dateTimeShort } from '@/features/crm/presentation';

const ORIGIN: Record<ReportValueOrigin, { label: string; tone: BadgeTone }> = {
  PLATFORM: { label: 'Platform-reported', tone: 'primary' },
  CRM: { label: 'CRM', tone: 'success' },
  COMPUTED: { label: 'Computed', tone: 'neutral' },
};
export const OriginBadge = ({ origin }: { origin: ReportValueOrigin }) => <Badge tone={ORIGIN[origin].tone}>{ORIGIN[origin].label}</Badge>;
const NA = <span className="text-muted">unavailable</span>;

/** Downloads a generated file (POST with a JSON body, or GET) using the session cookie. */
export async function downloadFile(organizationId: string, path: string, body?: unknown) {
  const res = await fetch(`${API_PREFIX}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { [ORGANIZATION_HEADER]: organizationId, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    credentials: 'same-origin',
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    const parsed = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(parsed?.error?.message ?? 'The download failed.');
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'report';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function Section({ s }: { s: ReportSectionDto }) {
  return (
    <Card>
      <CardHeader title={s.title} description={s.reason ?? undefined} />
      {s.included && (
        <div className="space-y-5 px-5 py-4">
          {s.kpis.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <caption className="sr-only">{`${s.title} measures`}</caption>
                <thead className="border-b border-border text-left text-xs text-muted"><tr><th scope="col" className="py-1.5 pr-3 font-medium">Measure</th><th scope="col" className="py-1.5 pr-3 text-right font-medium">Value</th><th scope="col" className="py-1.5 pr-3 text-right font-medium">Comparison</th><th scope="col" className="py-1.5 pr-3 text-right font-medium">Change</th><th scope="col" className="py-1.5 font-medium">Source</th></tr></thead>
                <tbody className="divide-y divide-border">
                  {s.kpis.map((k, i) => (
                    <tr key={i}>
                      <th scope="row" className="py-1.5 pr-3 text-left font-normal">{k.label}</th>
                      <td className="py-1.5 pr-3 text-right font-medium tabular-nums">{k.value ?? NA}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums text-muted">{k.previous ?? '—'}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{k.changePercent === null ? '—' : `${k.changePercent > 0 ? '+' : ''}${k.changePercent}%`}</td>
                      <td className="py-1.5"><OriginBadge origin={k.origin} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {s.charts.map((c) => {
            const max = Math.max(...c.points.map((p) => p.value ?? 0), 0);
            return (
              <figure key={c.title}>
                <figcaption className="mb-2 flex flex-wrap items-center gap-2 text-sm font-medium">{c.title}<OriginBadge origin={c.origin} /></figcaption>
                <ul className="space-y-1.5">
                  {c.points.map((p) => (
                    <li key={p.label} className="grid grid-cols-[minmax(0,10rem)_1fr] items-center gap-3 text-xs sm:grid-cols-[minmax(0,14rem)_1fr]">
                      <span className="truncate" title={p.label}>{p.label}</span>
                      <span className="flex items-center gap-2">
                        <span className="h-2.5 rounded-sm bg-primary" style={{ width: `${max > 0 && p.value ? Math.max(1, (p.value / max) * 70) : 0}%` }} aria-hidden />
                        <span className="tabular-nums">{p.display ?? 'unavailable'}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </figure>
            );
          })}
          {s.tables.map((t) => (
            <div key={t.title}>
              <h3 className="mb-1 text-sm font-medium">{t.title}</h3>
              {t.rows.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[36rem] text-sm">
                    <caption className="sr-only">{t.title}</caption>
                    <thead className="border-b border-border text-left text-xs text-muted"><tr>{t.columns.map((c) => <th key={c} scope="col" className="py-1.5 pr-3 font-medium">{c}</th>)}</tr></thead>
                    <tbody className="divide-y divide-border">{t.rows.map((r, i) => <tr key={i}>{r.map((cell, j) => <td key={j} className="py-1.5 pr-3 tabular-nums">{cell ?? NA}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              ) : <p className="text-sm text-muted">No rows.</p>}
              {t.note && <p className="mt-1 text-xs text-muted">{t.note}</p>}
            </div>
          ))}
          {s.explanations.map((e) => <p key={e} className="text-sm">{e}</p>)}
          {s.sources.length > 0 && <p className="text-xs text-muted">Sources: {s.sources.join('; ')}</p>}
          {s.limitations.map((l) => <p key={l} className="text-xs text-muted">Limitation: {l}</p>)}
        </div>
      )}
    </Card>
  );
}

export function ReportView({ report }: { report: ReportDocumentDto }) {
  return (
    <div className="space-y-4">
      <Card>
        <div className="px-5 py-4">
          <h2 className="text-lg font-semibold">{report.title}</h2>
          <p className="text-sm text-muted">{report.organizationName} · {report.range.from} – {report.range.to}{report.comparison ? ` (vs ${report.comparison.from} – ${report.comparison.to})` : ''}</p>
          <p className="text-xs text-muted">Generated {dateTimeShort(report.generatedAt)} for {report.generatedFor} · {report.timezone}{report.filters.currency ? ` · ${report.filters.currency} only` : ''}</p>
        </div>
      </Card>
      {report.crmScope === 'OWN' && <Alert tone="info">CRM figures in this report include only records you own or that were shared with you.</Alert>}
      {report.sections.map((s) => <Section key={s.key} s={s} />)}
      <Alert tone="info" title="Limitations"><ul className="list-disc pl-4">{report.limitations.map((l) => <li key={l}>{l}</li>)}</ul></Alert>
    </div>
  );
}
