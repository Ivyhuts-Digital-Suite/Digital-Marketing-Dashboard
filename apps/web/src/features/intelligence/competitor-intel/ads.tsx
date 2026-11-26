'use client';

import { useDeferredValue, useState } from 'react';
import { ExternalLink, ImageOff, LayoutGrid, List, Search } from 'lucide-react';
import { AD_FORMATS } from '@mp/shared';
import type { CompetitorAdDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { Segmented } from '@/components/ui/tabs';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { useApi } from '../api';
import { INTEL_BASE, shortDate, useAds } from './hooks';

const NA = <span className="text-subtle">Not available from the Ad Library</span>;

function StatusBadge({ ad }: { ad: Pick<CompetitorAdDto, 'isActive'> }) {
  if (ad.isActive === true) return <Badge tone="success">Running</Badge>;
  if (ad.isActive === false) return <Badge>Stopped</Badge>;
  return <Badge>Status unavailable</Badge>;
}

/** Creative media is not exposed by the Ad Library API: say so, and link to Meta’s public library for the real creative. */
function CreativeSlot({ ad }: { ad: CompetitorAdDto }) {
  return (
    <div className="flex aspect-video flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border bg-surface-muted p-3 text-center">
      <ImageOff className="size-5 text-subtle" aria-hidden />
      <p className="text-xs text-muted">Creative preview is not provided by the Ad Library API.</p>
      <a href={ad.libraryUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
        View creative on Meta <ExternalLink className="size-3" aria-hidden />
      </a>
    </div>
  );
}

function AdCard({ ad, selected, onSelect, onOpen, gallery }: { ad: CompetitorAdDto; selected: boolean; onSelect: () => void; onOpen: () => void; gallery: boolean }) {
  const headline = ad.titles[0];
  const copy = ad.bodies[0];
  return (
    <Card className="flex flex-col gap-2 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{ad.competitorName}</span>
        <StatusBadge ad={ad} />
      </div>
      {gallery && <CreativeSlot ad={ad} />}
      {headline && <p className="text-sm font-medium">{headline}</p>}
      <p className={gallery ? 'line-clamp-4 text-sm text-muted' : 'line-clamp-2 text-sm text-muted'}>{copy ?? 'No ad copy was exposed for this ad.'}</p>
      <p className="flex flex-wrap gap-1.5 text-xs">
        {ad.platforms.map((p) => <Badge key={p}>{p}</Badge>)}
        {ad.captions[0] && <Badge tone="primary">{ad.captions[0]}</Badge>}
      </p>
      <p className="text-xs text-subtle">{ad.startedAt ? `Started ${shortDate(ad.startedAt)}` : 'Start date unavailable'}{ad.stoppedAt ? ` · ended ${shortDate(ad.stoppedAt)}` : ''}</p>
      <div className="mt-auto flex items-center justify-between gap-2 pt-1">
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" checked={selected} onChange={onSelect} className="size-3.5 accent-[var(--color-primary)]" />
          Compare
        </label>
        <span className="flex gap-1">
          <a href={ad.libraryUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex h-8 items-center rounded-lg px-2 text-xs text-muted hover:bg-surface-hover hover:text-foreground" aria-label={`Open ad ${ad.externalId} in the Meta Ad Library`}>
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
          <Button size="sm" variant="secondary" onClick={onOpen}>Details</Button>
        </span>
      </div>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[10rem_1fr] sm:gap-3">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

/** Progressive disclosure: everything the source exposed for one ad, with unavailable data labelled rather than hidden. */
export function AdDetailDialog({ adId, onClose }: { adId: string | null; onClose: () => void }) {
  const q = useApi<{ ad: CompetitorAdDto }>(adId ? `${INTEL_BASE}/ads/${adId}` : null);
  const ad = q.data?.ad;
  return (
    <Dialog open={Boolean(adId)} onClose={onClose} size="lg" title={ad ? `${ad.competitorName} — ad ${ad.externalId}` : 'Ad details'} description="Public information from the Meta Ad Library. Spend, reach, results and targeting are not published for these ads.">
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !ad ? (
        <LoadingState />
      ) : (
        <div className="space-y-3">
          <CreativeSlot ad={ad} />
          <dl className="divide-y divide-border">
            <Row label="Status"><StatusBadge ad={ad} /></Row>
            <Row label="Headline">{ad.titles.length ? ad.titles.join(' · ') : NA}</Row>
            <Row label="Ad copy">{ad.bodies.length ? <div className="space-y-2">{ad.bodies.map((b, i) => <p key={i} className="whitespace-pre-wrap">{b}</p>)}</div> : NA}</Row>
            {ad.descriptions.length > 0 && <Row label="Description">{ad.descriptions.join(' · ')}</Row>}
            <Row label="Call to action">{ad.callToAction ?? NA}</Row>
            <Row label="Destination">{ad.landingUrl ? <a href={ad.landingUrl} className="text-primary hover:underline" target="_blank" rel="noopener noreferrer nofollow">{ad.landingUrl}</a> : ad.captions.length ? <span>{ad.captions.join(', ')} <span className="text-xs text-subtle">(link caption shown on the ad; the exact landing URL is not exposed)</span></span> : NA}</Row>
            <Row label="Format">{ad.format === 'UNKNOWN' ? NA : ad.format.toLowerCase()}</Row>
            <Row label="Platforms">{ad.platforms.length ? ad.platforms.join(', ') : NA}</Row>
            <Row label="Languages">{ad.languages.length ? ad.languages.join(', ') : NA}</Row>
            <Row label="Dates">{ad.startedAt ? `Started ${shortDate(ad.startedAt)}` : 'Start date unavailable'}{ad.stoppedAt ? ` · ended ${shortDate(ad.stoppedAt)}` : ''}</Row>
            {ad.bylines && <Row label="Paid for by">{ad.bylines}</Row>}
            <Row label="Collected">First seen {shortDate(ad.firstSeenAt)} · last seen {shortDate(ad.lastSeenAt)}</Row>
            {ad.revisions.length > 0 && (
              <Row label="Changes observed">
                <ul className="list-disc space-y-0.5 pl-4">{ad.revisions.map((r) => <li key={r.at}>{shortDate(r.at)}: {r.changed.length ? r.changed.join(', ') : 'details updated'}</li>)}</ul>
              </Row>
            )}
            <Row label="Source"><a href={ad.libraryUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-primary hover:underline">Open in the Meta Ad Library <ExternalLink className="size-3" aria-hidden /></a></Row>
          </dl>
          <p className="text-xs text-subtle">Not provided by the source: {ad.unavailable.join(', ')}.</p>
        </div>
      )}
    </Dialog>
  );
}

function CompareAdsDialog({ ads, onClose }: { ads: CompetitorAdDto[]; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} size="lg" title="Compare ads" description="Side-by-side public copy. Longevity or repetition is not evidence that an ad performs well.">
      <div className="grid gap-3 sm:grid-cols-2">
        {ads.map((a) => (
          <div key={a.id} className="rounded-lg border border-border p-3 text-sm">
            <div className="mb-1 flex items-center justify-between gap-2"><span className="font-medium">{a.competitorName}</span><StatusBadge ad={a} /></div>
            <p className="font-medium">{a.titles[0] ?? 'No headline'}</p>
            <p className="mt-1 whitespace-pre-wrap text-muted">{a.bodies[0] ?? 'No ad copy exposed.'}</p>
            <p className="mt-2 text-xs text-subtle">{a.platforms.join(', ') || 'Platform unavailable'} · {a.startedAt ? `since ${shortDate(a.startedAt)}` : 'start unavailable'} · {a.captions[0] ?? 'no link caption'}</p>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

/** Browse, filter, search and compare collected ads as a list or a creative gallery. */
export function AdExplorer({ initialView = 'gallery' }: { initialView?: 'gallery' | 'list' }) {
  const [view, setView] = useState<'gallery' | 'list'>(initialView);
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const [f, setF] = useState({ competitorId: '', status: '', platform: '', format: '', from: '', to: '', sort: 'startedAt', order: 'desc', page: 1 });
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<CompetitorAdDto[]>([]);
  const [comparing, setComparing] = useState(false);
  const set = (patch: Partial<typeof f>) => setF((cur) => ({ ...cur, page: 1, ...patch }));
  const params = new URLSearchParams({ sort: f.sort, order: f.order, page: String(f.page), limit: view === 'gallery' ? '12' : '20' });
  for (const [k, v] of Object.entries({ q, competitorIds: f.competitorId, status: f.status, platform: f.platform, format: f.format, from: f.from, to: f.to })) if (v) params.set(k, v);
  const ads = useAds(params.toString());
  const data = ads.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const toggle = (ad: CompetitorAdDto) => setPicked((cur) => (cur.some((a) => a.id === ad.id) ? cur.filter((a) => a.id !== ad.id) : cur.length >= 4 ? cur : [...cur, ad]));
  const filtered = Boolean(q || f.competitorId || f.status || f.platform || f.format || f.from || f.to);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-subtle" aria-hidden />
          <Input aria-label="Search ad copy" placeholder="Search ad copy, headlines, links" className="pl-8" value={text} onChange={(e) => { setText(e.target.value); setF((c) => ({ ...c, page: 1 })); }} />
        </div>
        <Select aria-label="Competitor" value={f.competitorId} onChange={(e) => set({ competitorId: e.target.value })} className="w-40">
          <option value="">All competitors</option>
          {data?.facets.competitors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select aria-label="Status" value={f.status} onChange={(e) => set({ status: e.target.value })} className="w-32">
          <option value="">Any status</option>
          <option value="active">Running</option>
          <option value="inactive">Stopped</option>
        </Select>
        <Select aria-label="Platform" value={f.platform} onChange={(e) => set({ platform: e.target.value })} className="w-36">
          <option value="">Any platform</option>
          {data?.facets.platforms.map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
        <Select aria-label="Creative format" value={f.format} onChange={(e) => set({ format: e.target.value })} className="w-36" title="The Ad Library API does not report creative format, so ads are not classified by it.">
          <option value="">Format unavailable</option>
          {AD_FORMATS.filter((x) => x !== 'UNKNOWN').map((x) => <option key={x} value={x}>{x.toLowerCase()}</option>)}
        </Select>
        <Input aria-label="Started from" type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} className="w-36" />
        <Input aria-label="Started until" type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} className="w-36" />
        <Select aria-label="Sort" value={`${f.sort}:${f.order}`} onChange={(e) => { const [sort, order] = e.target.value.split(':') as [string, string]; set({ sort, order }); }} className="w-44">
          <option value="startedAt:desc">Newest start date</option>
          <option value="startedAt:asc">Oldest start date</option>
          <option value="firstSeenAt:desc">Recently detected</option>
          <option value="lastSeenAt:desc">Recently seen</option>
        </Select>
        <Segmented<'gallery' | 'list'> label="Layout" value={view} onChange={setView} options={[{ value: 'gallery', label: 'Gallery' }, { value: 'list', label: 'List' }]} />
      </div>
      {picked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-muted px-3 py-2 text-sm">
          <span>{picked.length} ad(s) selected</span>
          <Button size="sm" disabled={picked.length < 2} onClick={() => setComparing(true)}>Compare selected</Button>
          <Button size="sm" variant="ghost" onClick={() => setPicked([])}>Clear</Button>
          <span className="text-xs text-subtle">Up to 4 ads, from any competitors.</span>
        </div>
      )}
      {ads.isError ? (
        <ErrorState error={ads.error} onRetry={() => void ads.refetch()} />
      ) : !data ? (
        <LoadingState label="Loading ads…" />
      ) : data.items.length === 0 ? (
        <Card>
          <EmptyState
            icon={filtered ? Search : view === 'gallery' ? LayoutGrid : List}
            title={filtered ? 'No ads match these filters' : 'No ads collected yet'}
            description={filtered ? 'Clear or widen the filters.' : 'Confirm a competitor, add its Facebook page and collect ads. Meta only exposes ads that reached the EU/UK or concern social issues, elections or politics, so some competitors will have none.'}
          />
        </Card>
      ) : (
        <>
          <p className="text-xs text-subtle" aria-live="polite">{data.total} ad(s){filtered ? ' match' : ' collected'}. Page {data.page} of {pages}.</p>
          <div className={view === 'gallery' ? 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'grid gap-2'}>
            {data.items.map((a) => (
              <AdCard key={a.id} ad={a} gallery={view === 'gallery'} selected={picked.some((p) => p.id === a.id)} onSelect={() => toggle(a)} onOpen={() => setOpen(a.id)} />
            ))}
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2">
              <Button size="sm" variant="secondary" disabled={f.page <= 1} onClick={() => setF((c) => ({ ...c, page: c.page - 1 }))}>Previous</Button>
              <Button size="sm" variant="secondary" disabled={f.page >= pages} onClick={() => setF((c) => ({ ...c, page: c.page + 1 }))}>Next</Button>
            </div>
          )}
        </>
      )}
      <Alert tone="info">Media files, call-to-action buttons, spend, reach and results are not provided by the Meta Ad Library API for these ads, so they are marked unavailable rather than estimated.</Alert>
      <AdDetailDialog adId={open} onClose={() => setOpen(null)} />
      {comparing && <CompareAdsDialog ads={picked} onClose={() => setComparing(false)} />}
    </div>
  );
}
