'use client';

import { useState } from 'react';
import { ImageIcon } from 'lucide-react';
import type { ContentAssetDto, ContentItemDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { errorMessage } from '@/features/crm/presentation';
import { useMediaUrl } from '@/features/intelligence/media';
import { useCs, useCsMutation } from './api';
import { Section, textarea } from './shared';
import { CopyButton, DownloadFile } from '@/components/ui/outputs';

interface AssetsResponse {
  items: ContentAssetDto[];
  media: { image: { available: boolean; provider: string | null; model: string | null; placeholder: boolean; reason: string | null }; monthlyImageLimit: number };
  note: string | null;
}

function Preview({ asset }: { asset: ContentAssetDto }) {
  const media = useMediaUrl(asset.fileUrl);
  if (!asset.fileUrl) return null;
  if (!media.url) return <div className="flex aspect-square items-center justify-center rounded-lg bg-surface-muted text-xs text-muted">{media.error ? 'Could not load' : 'Loading…'}</div>;
  // eslint-disable-next-line @next/next/no-img-element -- object URL of an authenticated file; next/image cannot load it.
  return <img src={media.url} alt={`Generated image: ${asset.prompt.slice(0, 80)}`} className="w-full rounded-lg border border-border object-cover" />;
}

/** Images for a content item: prompts, generation, variations and approval (lineage kept). */
export function ImageAssets({ item }: { item: ContentItemDto }) {
  const { can } = useWorkspace();
  const data = useCs<AssetsResponse>(`/items/${item.id}/assets`, { refetchInterval: (d) => (d?.items.some((a) => a.status === 'PENDING') ? 1500 : false) });
  const body = item.body as { imagePrompt?: string; featuredImage?: { prompt?: string } };
  const [prompt, setPrompt] = useState(body.imagePrompt || body.featuredImage?.prompt || '');
  const [error, setError] = useState<string | null>(null);
  const act = useCsMutation((b: { path: string; body?: unknown }) => ({ path: b.path, method: 'POST', body: b.body ?? {} }));
  const run = async (path: string, b?: unknown) => {
    setError(null);
    try {
      return (await act.mutateAsync({ path, body: b })) as { asset: ContentAssetDto };
    } catch (err) {
      setError(errorMessage(err));
      return null;
    }
  };
  const images = (data.data?.items ?? []).filter((a) => a.kind === 'IMAGE');
  const media = data.data?.media.image;
  const manage = can('content:assets_manage') && !item.archivedAt;
  return (
    <Section title="Images" description={media?.available ? `Generated with ${media.provider} (${media.model}) using your brand guidelines. Logos are never drawn; add the official logo in design.` : undefined}>
      <div className="space-y-3">
        {data.data?.note && <Alert tone="info">{data.data.note}</Alert>}
        {media?.placeholder && <Alert tone="warning">Test mode: images are labeled placeholders, not AI-generated art.</Alert>}
        {error && <Alert tone="danger">{error}</Alert>}
        {manage && (
          <form
            className="space-y-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const created = await run(`/items/${item.id}/assets`, { kind: 'IMAGE', prompt });
              if (created && media?.available) await run(`/assets/${created.asset.id}/generate`, {});
            }}
          >
            <Field label="Image prompt">{(p) => <textarea {...p} rows={3} required minLength={3} maxLength={2000} className={textarea} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}</Field>
            <Button type="submit" size="sm" loading={act.isPending}><ImageIcon className="size-3.5" aria-hidden /> {media?.available ? 'Generate image' : 'Save prompt'}</Button>
          </form>
        )}
        <ul className="grid gap-3 sm:grid-cols-2">
          {images.map((a) => (
            <li key={a.id} className="space-y-2 rounded-lg border border-border p-2">
              {a.status === 'GENERATED' ? <Preview asset={a} /> : <p className="rounded-lg bg-surface-muted p-3 text-xs text-muted">{a.status === 'PENDING' ? 'Generating…' : a.status === 'FAILED' ? `Failed: ${a.error}` : 'Prompt only — not generated.'}</p>}
              <div className="flex items-start gap-1"><p className="line-clamp-3 min-w-0 flex-1 text-xs text-muted">{a.prompt}</p><CopyButton iconOnly text={a.prompt} what="image prompt" /></div>
              {a.status === 'GENERATED' && a.fileUrl && <DownloadFile path={a.fileUrl} name={`${item.title} image`} label="Download image" />}
              <div className="flex flex-wrap items-center gap-1.5">
                {a.approved ? <Badge tone="success">Approved by {a.approved.by?.name ?? '—'}</Badge> : a.status === 'GENERATED' && <Badge tone="warning">Not approved</Badge>}
                {a.variantOf && <Badge>Variation</Badge>}
                {a.placeholder && <Badge>Placeholder</Badge>}
              </div>
              {manage && media?.available && a.status !== 'PENDING' && (
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" onClick={() => void run(`/assets/${a.id}/generate`, {})}>{a.status === 'GENERATED' ? 'Regenerate' : 'Generate'}</Button>
                  {a.status === 'GENERATED' && <Button size="sm" variant="ghost" onClick={() => void run(`/assets/${a.id}/generate`, { variation: true })}>Variation</Button>}
                </div>
              )}
              {can('content:approve') && a.status === 'GENERATED' && !a.approved && <Button size="sm" variant="secondary" onClick={() => void run(`/assets/${a.id}/approve`)}>Approve image</Button>}
            </li>
          ))}
        </ul>
        {!images.length && <p className="text-sm text-muted">No images yet.</p>}
      </div>
    </Section>
  );
}
