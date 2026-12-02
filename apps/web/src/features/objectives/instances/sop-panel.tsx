'use client';

import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Trash2, Upload } from 'lucide-react';
import { OBJECTIVE_SOP_LIMITS, type ObjectiveSopDto } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/primitives';
import { friendlyError } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

/**
 * The objective's own standard operating procedure, shown on every step: upload, read, replace or remove it. AI work for
 * the objective follows it; work done by hand and the automatic checks do not enforce it, and the panel says so.
 */
export function ObjectiveSopPanel({ objective, stepLabel, editable }: { objective: ObjectiveDto; stepLabel: string; editable: boolean }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const queryKey = orgKey(organization.id, 'objectives', 'sop', objective.id);
  const path = `/objectives/${objective.id}/sop`;
  const q = useQuery({ queryKey, queryFn: () => apiRequest<{ sop: ObjectiveSopDto | null }>(path, { organizationId: organization.id }) });
  const change = useMutation({
    mutationFn: (upload: File | null) => apiRequest<{ sop: ObjectiveSopDto | null }>(path, upload
      ? { method: 'POST', organizationId: organization.id, file: { data: upload, contentType: 'application/octet-stream', name: upload.name } }
      : { method: 'DELETE', organizationId: organization.id }),
    onSuccess: (data, upload) => {
      queryClient.setQueryData(queryKey, data);
      toast.show(upload ? 'SOP uploaded. New AI work will follow it.' : 'SOP removed');
    },
    onError: (e) => toast.show(friendlyError(e).message, 'danger'),
  });
  const sop = q.data?.sop;
  const choose = (picked: File | undefined) => {
    if (!picked) return;
    if (picked.size > OBJECTIVE_SOP_LIMITS.fileBytes) toast.show('The file is larger than 5 MB.', 'danger');
    else change.mutate(picked);
  };

  return (
    <section aria-label="Standard operating procedure" className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold"><FileText className="size-4" aria-hidden />SOP{sop && <Badge tone="success">Followed by AI</Badge>}</h3>
          <p className="mt-0.5 break-words text-xs text-muted">
            {q.isError ? 'The SOP could not be loaded.' : !sop ? `Upload your procedure (Word, PDF, text or Markdown) and AI work in every step of this objective will follow it.` : `${sop.fileName} · ${sop.characters.toLocaleString()} characters · uploaded ${new Date(sop.uploadedAt).toLocaleDateString()}`}
          </p>
        </div>
        {editable && (
          <span className="flex items-center gap-2">
            <input ref={file} type="file" accept=".docx,.pdf,.txt,.md" aria-label="Choose an SOP file" className="sr-only" tabIndex={-1} onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
            <Button size="sm" variant="secondary" loading={change.isPending} disabled={change.isPending || q.isPending} onClick={() => file.current?.click()}><Upload className="size-3.5" aria-hidden />{sop ? 'Replace' : 'Upload SOP'}</Button>
            {sop && <Button size="icon" variant="ghost" aria-label="Remove SOP" disabled={change.isPending} onClick={() => change.mutate(null)}><Trash2 className="size-3.5" aria-hidden /></Button>}
          </span>
        )}
      </div>
      {sop && (
        <>
          <p className="mt-2 text-xs text-muted">On “{stepLabel}”: anything generated with AI follows this SOP. What you write by hand and the automatic checks do not enforce it, so check them against it. Work made before the upload is unchanged until you regenerate it.</p>
          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-medium text-primary">Read the SOP as it was understood</summary>
            <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-muted p-3 font-sans text-xs">{sop.text}</pre>
          </details>
        </>
      )}
    </section>
  );
}
