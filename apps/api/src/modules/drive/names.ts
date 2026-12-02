import { createHash } from 'node:crypto';
import { DRIVE_LIMITS } from '@mp/shared';

export const shortHash = (...parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40);

/**
 * A file or folder name taken from user text: no path separators, reserved or control characters, no leading or trailing
 * dots, and a bounded length. Letters of every script are kept.
 */
export function safeName(value: string, fallback = 'Untitled', max: number = DRIVE_LIMITS.folderName): string {
  const cleaned = String(value ?? '')
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = Array.from(cleaned).slice(0, max).join('');
  return cut.replace(/^[.\s]+|[.\s]+$/g, '') || fallback;
}

/** A file name with its extension preserved, and a revision marker for a newer version of the same file. */
export function fileName(stem: string, extension: string, revision = 1): string {
  const suffix = `${revision > 1 ? ` (v${revision})` : ''}.${extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin'}`;
  return `${safeName(stem, 'file', DRIVE_LIMITS.fileName - suffix.length)}${suffix}`;
}

export function extensionFor(mimeType: string | null | undefined, storageKey = ''): string {
  const known: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'application/pdf': 'pdf' };
  return known[mimeType ?? ''] ?? /\.([a-z0-9]{1,5})$/i.exec(storageKey)?.[1]?.toLowerCase() ?? 'bin';
}
