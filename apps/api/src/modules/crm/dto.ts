import { formatMinor, weightedMinor } from '@mp/shared';
import type { MoneyDto, Paginated } from '@mp/types';

export const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export function money(minor: number | null | undefined, currency: string): MoneyDto | null {
  if (minor === null || minor === undefined) return null;
  return { minor, value: formatMinor(minor, currency), currency };
}

export function moneyOf(minor: number, currency: string): MoneyDto {
  return { minor, value: formatMinor(minor, currency), currency };
}

export function weighted(amountMinor: number | null, probability: number, currency: string): MoneyDto | null {
  return amountMinor === null ? null : moneyOf(weightedMinor(amountMinor, probability), currency);
}

export function paginated<T>(items: T[], page: number, limit: number, total: number): Paginated<T> {
  return { items, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

export const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** CSV cell with spreadsheet formula neutralization (same rule as other exports). */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const toCsv = (header: string[], rows: unknown[][]) => [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');
