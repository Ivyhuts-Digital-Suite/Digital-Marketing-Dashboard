'use client';

import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { API_PREFIX, ORGANIZATION_HEADER } from '@mp/shared';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { Button } from './button';
import { useToast } from './toast';
import { copyText, fileName, saveBlob } from './outputs-text';

/** Copy and download controls shared by every place that shows an output. */

export function CopyButton({ text, label = 'Copy', what, iconOnly = false, className }: { text: string; label?: string; /** Names what is copied, for the button of an icon and the confirmation. */ what?: string; iconOnly?: boolean; className?: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  const copy = async () => {
    const ok = await copyText(text);
    if (!ok) return toast.show('Could not copy. Select the text and copy it instead.', 'danger');
    toast.show(`${what ?? 'Text'} copied`);
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  const Icon = done ? Check : Copy;
  return (
    <Button type="button" size={iconOnly ? 'icon' : 'sm'} variant="ghost" disabled={!text.trim()} className={cn(iconOnly && 'size-6', className)} aria-label={iconOnly ? `Copy ${what ?? 'text'}` : undefined} title={iconOnly ? `Copy ${what ?? 'text'}` : undefined} onClick={() => void copy()}>
      <Icon className="size-3.5" aria-hidden />{iconOnly ? null : label}
    </Button>
  );
}

/** Saves text the screen already holds as a file. */
export function DownloadText({ text, name, label = 'Download', type = 'text/plain' }: { text: string; name: string; label?: string; type?: string }) {
  return (
    <Button type="button" size="sm" variant="ghost" disabled={!text.trim()} onClick={() => saveBlob(new Blob([text], { type: `${type};charset=utf-8` }), name)}>
      <Download className="size-3.5" aria-hidden />{label}
    </Button>
  );
}

/** Downloads an organization's file from the API (images, videos, footage), named after it. */
export function DownloadFile({ path, name, label = 'Download', iconOnly = false }: { path: string; name: string; label?: string; iconOnly?: boolean }) {
  const { organization } = useWorkspace();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const res = await fetch(`${API_PREFIX}${path}`, { headers: { [ORGANIZATION_HEADER]: organization.id }, credentials: 'same-origin' });
      if (!res.ok) throw new Error('failed');
      const blob = await res.blob();
      saveBlob(blob, fileName(name, blob.type));
    } catch {
      toast.show('The download failed', 'danger');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" size={iconOnly ? 'icon' : 'sm'} variant="secondary" loading={busy} disabled={busy} aria-label={iconOnly ? `Download ${name}` : undefined} title={iconOnly ? `Download ${name}` : undefined} onClick={() => void download()}>
      <Download className="size-3.5" aria-hidden />{iconOnly ? null : label}
    </Button>
  );
}
