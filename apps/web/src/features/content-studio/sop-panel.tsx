'use client';

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Upload } from 'lucide-react';
import type { VideoSopDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { apiFormErrors } from '@/lib/forms';
import { orgKey, useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { errorMessage } from '@/features/crm/presentation';
import { useApiMutation } from '@/features/intelligence/api';
import { Section } from './shared';

const size = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

function SopCard({ sop }: { sop: VideoSopDto }) {
  const { can, organization } = useWorkspace();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const manage = can('content:settings_manage');
  const upload = async (f: File) => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/video/sops/${sop.id}/document`, { method: 'POST', organizationId: organization.id, file: { data: f, contentType: 'application/pdf', name: f.name } });
      await qc.invalidateQueries({ queryKey: orgKey(organization.id) });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    const res = await fetch(`/api/v1/video/sops/${sop.id}/document`, { credentials: 'same-origin', headers: { 'X-Organization-Id': organization.id } });
    if (!res.ok) return setError('The document could not be downloaded.');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = sop.document?.fileName ?? 'sop.pdf';
    a.click();
    URL.revokeObjectURL(url);
  };
  const p = sop.policy;
  return (
    <li className="rounded-lg border border-border p-3" data-sop={sop.name}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{sop.name}</span>
        {sop.isDefault && <Badge>Default</Badge>}
        {p && <Badge tone="primary">{p.workflow.length}-phase workflow · {p.claimRules.length} claim rules</Badge>}
      </div>
      <span className="block text-xs text-muted">
        {sop.format.width}×{sop.format.height}, {sop.format.fps} FPS · {sop.durationRange.min}–{sop.durationRange.max} s · {sop.structure.join(' → ')}
        {sop.bannedElements.length ? ` · never: ${sop.bannedElements.slice(0, 4).join(', ')}…` : ''}
      </span>
      {sop.sourceNote && <span className="mt-1 block text-xs text-muted">{sop.sourceNote}</span>}

      {p && (
        <details className="mt-2 text-xs text-muted">
          <summary className="cursor-pointer font-medium text-foreground">Enforced rules</summary>
          <div className="mt-2 space-y-2">
            <p>Based on {p.basedOn}. Platform: {p.platform}.</p>
            {p.tagline && <p>Exact closing tagline: <strong className="text-foreground">{p.tagline}</strong></p>}
            <p className="flex flex-wrap items-center gap-1.5">
              Palette:
              {p.palette.map((c) => (
                <span key={c.hex} title={`${c.hex} — ${c.role}`} className="inline-flex items-center gap-1">
                  <span className="inline-block size-4 rounded border border-border" style={{ backgroundColor: c.hex }} aria-hidden />
                  {c.hex}
                </span>
              ))}
            </p>
            <ul className="list-disc space-y-0.5 pl-4">
              {p.claimRules.map((r) => (
                <li key={r.id}>
                  <Badge tone={r.severity === 'BLOCKER' ? 'danger' : 'warning'}>{r.severity === 'BLOCKER' ? 'Blocks rendering' : 'Warning'}</Badge> {r.label}
                </li>
              ))}
            </ul>
            <p>QA checklist before approval: {p.qaChecklist.reduce((n, g) => n + g.items.length, 0)} items. Voice-over and the final human check are manual phases.</p>
          </div>
        </details>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <FileText className="size-4 text-muted" aria-hidden />
        {sop.document ? (
          <>
            <span className="text-foreground">{sop.document.fileName}</span>
            <span className="text-muted">{size(sop.document.sizeBytes)} · sha256 {sop.document.sha256.slice(0, 12)}…</span>
            <Badge tone={sop.document.contentCheck === 'MATCHED' ? 'success' : 'warning'}>{sop.document.contentCheck === 'MATCHED' ? 'Content matches' : 'Content not confirmed'}</Badge>
            <Button size="sm" variant="ghost" onClick={() => void download()}>
              <Download className="size-3.5" aria-hidden /> Download
            </Button>
          </>
        ) : (
          <span className="text-warning">No source document attached. Attach the SOP PDF so the exact document is stored with these rules.</span>
        )}
        {manage && (
          <>
            <input ref={file} type="file" accept="application/pdf,.pdf" className="sr-only" aria-label={`Choose the source PDF for ${sop.name}`} onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
            <Button size="sm" variant="secondary" loading={busy} onClick={() => file.current?.click()}>
              <Upload className="size-3.5" aria-hidden /> {sop.document ? 'Replace PDF' : 'Attach PDF'}
            </Button>
          </>
        )}
      </div>
      {sop.document?.contentCheck === 'NOT_CONFIRMED' && <p className="mt-1 text-xs text-warning">{sop.document.contentCheckNote}</p>}
      {error && <Alert tone="danger" className="mt-2">{error}</Alert>}
    </li>
  );
}

export function SopSection({ sops }: { sops: VideoSopDto[] }) {
  const { can } = useWorkspace();
  const [form, setForm] = useState({ template: 'DEFAULT', brandName: '' });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const create = useApiMutation((body: unknown) => ({ path: '/video/sops', method: 'POST', body }));
  return (
    <Section title={sops.length ? 'Production SOPs' : 'Set up your production SOP'} description="Every video follows your organization's SOP: format, duration, story structure, banned elements, claim rules and caption rules. SOPs apply only to this organization.">
      {sops.length > 0 && <ul className="mb-4 space-y-2 text-sm">{sops.map((s) => <SopCard key={s.id} sop={s} />)}</ul>}
      {can('content:settings_manage') ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setErrors(null);
            try {
              await create.mutateAsync(form);
              setForm({ ...form, brandName: '' });
            } catch (err) {
              setErrors(apiFormErrors(err));
            }
          }}
        >
          <Field label="Template">
            {(p) => (
              <Select {...p} value={form.template} onChange={(e) => setForm({ ...form, template: e.target.value })}>
                <option value="DEFAULT">Standard vertical explainer</option>
                <option value="IVYHUTS">IVYHUTS video production SOP v2.0</option>
              </Select>
            )}
          </Field>
          <Field label="Brand name" error={errors?.fields.brandName}>
            {(p) => <Input {...p} required value={form.brandName} onChange={(e) => setForm({ ...form, brandName: e.target.value })} />}
          </Field>
          <Button type="submit" loading={create.isPending}>{sops.length ? 'Add SOP' : 'Create SOP'}</Button>
          {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        </form>
      ) : (
        !sops.length && <p className="text-sm text-muted">Ask a member with content settings permission to set up the SOP.</p>
      )}
    </Section>
  );
}
