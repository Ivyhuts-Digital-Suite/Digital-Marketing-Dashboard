'use client';

import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { DatePreset, IntegrationProvider } from '@mp/shared';
import { Select, Input } from '@/components/ui/form';
import { PopoverMenu } from '@/components/ui/menu';
import { cn } from '@/lib/cn';
import { usePerformanceSyncStatus, type AnalyticsFilters } from './api';
import { PROVIDER_LABELS } from './format';

export const PRESET_LABELS: Record<DatePreset, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  last_7_days: 'Last 7 days',
  last_14_days: 'Last 14 days',
  last_30_days: 'Last 30 days',
  last_90_days: 'Last 90 days',
  this_month: 'This month',
  previous_month: 'Previous month',
  custom: 'Custom range',
};

const controlLabel = 'text-xs font-medium text-muted';

function DateControls({ filters, onChange }: { filters: AnalyticsFilters; onChange: (patch: Partial<AnalyticsFilters>) => void }) {
  const [from, setFrom] = useState(filters.from ?? '');
  const [to, setTo] = useState(filters.to ?? '');
  const [custom, setCustom] = useState(filters.preset === 'custom');
  // Re-sync local inputs when the URL changes (back/forward, reset), during render.
  const urlKey = `${filters.preset}|${filters.from ?? ''}|${filters.to ?? ''}`;
  const [seenKey, setSeenKey] = useState(urlKey);
  if (seenKey !== urlKey) {
    setSeenKey(urlKey);
    setFrom(filters.from ?? '');
    setTo(filters.to ?? '');
    setCustom(filters.preset === 'custom');
  }

  const invalid = Boolean(from && to && from > to);
  return (
    <>
      <label className="flex flex-col gap-1">
        <span className={controlLabel}>Date range</span>
        <Select
          aria-label="Date range"
          className="w-40"
          value={custom ? 'custom' : filters.preset}
          onChange={(e) => {
            const preset = e.target.value as DatePreset;
            if (preset === 'custom') setCustom(true);
            else {
              setCustom(false);
              onChange({ preset, from: undefined, to: undefined });
            }
          }}
        >
          {(Object.keys(PRESET_LABELS) as DatePreset[]).map((preset) => (
            <option key={preset} value={preset}>
              {PRESET_LABELS[preset]}
            </option>
          ))}
        </Select>
      </label>
      {custom && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (from && to && !invalid) onChange({ preset: 'custom', from, to });
          }}
        >
          <label className="flex flex-col gap-1">
            <span className={controlLabel}>From</span>
            <Input type="date" aria-label="From date" className="w-38" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-1">
            <span className={controlLabel}>To</span>
            <Input type="date" aria-label="To date" className="w-38" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-invalid={invalid || undefined} required />
          </label>
          <button
            type="submit"
            disabled={!from || !to || invalid}
            className="h-9 rounded-lg border border-border bg-surface px-3 text-sm font-medium text-foreground shadow-xs hover:bg-surface-hover disabled:opacity-50"
          >
            Apply
          </button>
        </form>
      )}
    </>
  );
}

function AccountPicker({ filters, onChange, provider }: { filters: AnalyticsFilters; onChange: (patch: Partial<AnalyticsFilters>) => void; provider?: IntegrationProvider }) {
  const status = usePerformanceSyncStatus();
  const accounts = (status.data?.accounts ?? []).filter((a) => (provider ? a.provider === provider : !filters.providers.length || filters.providers.includes(a.provider)));
  const selected = new Set(filters.accountIds);
  const label = selected.size === 0 ? 'All accounts' : selected.size === 1 ? (accounts.find((a) => selected.has(a.adAccountId))?.name ?? '1 account') : `${selected.size} accounts`;

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange({ accountIds: [...next] });
  };

  return (
    <div className="flex flex-col gap-1">
      <span className={controlLabel} id="account-filter-label">
        Accounts
      </span>
      <PopoverMenu
        label="Filter by ad account"
        role="dialog"
        align="start"
        className="w-72"
        trigger={(props) => (
          <button
            type="button"
            {...props}
            aria-labelledby="account-filter-label"
            aria-describedby="account-filter-value"
            className="inline-flex h-9 w-48 items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 text-sm text-foreground shadow-xs hover:border-border-strong"
          >
            <span id="account-filter-value" className="truncate">
              {label}
            </span>
            <ChevronDown className="size-4 shrink-0 text-subtle" aria-hidden />
          </button>
        )}
      >
        {() => (
          <div className="max-h-72 overflow-y-auto p-1">
            {accounts.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted">No selected ad accounts.</p>
            ) : (
              accounts.map((account) => (
                <label key={account.adAccountId} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm hover:bg-surface-hover">
                  <input type="checkbox" className="size-4 accent-primary" checked={selected.has(account.adAccountId)} onChange={() => toggle(account.adAccountId)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-foreground">{account.name}</span>
                    <span className="block text-xs text-muted">
                      {PROVIDER_LABELS[account.provider]}
                      {account.currency ? ` · ${account.currency}` : ''}
                    </span>
                  </span>
                </label>
              ))
            )}
            {selected.size > 0 && (
              <button type="button" className="mt-1 w-full rounded-md px-2 py-1.5 text-left text-xs font-medium text-primary hover:bg-surface-hover" onClick={() => onChange({ accountIds: [] })}>
                Clear selection
              </button>
            )}
          </div>
        )}
      </PopoverMenu>
    </div>
  );
}

/**
 * One filter row above the charts: date range, comparison, platform, account and currency.
 * Every control writes to the URL, so a filtered view can be reloaded or shared.
 */
export function AnalyticsFilterBar({
  filters,
  onChange,
  currencies,
  provider,
  showPlatform = true,
  showCompare = true,
  showDates = true,
  showAccounts = true,
  className,
}: {
  filters: AnalyticsFilters;
  onChange: (patch: Partial<AnalyticsFilters>) => void;
  /** Currencies present in the data; the selector appears when there is more than one. */
  currencies?: string[];
  /** Fixes the platform (platform pages): hides the platform selector, scopes accounts. */
  provider?: IntegrationProvider;
  showPlatform?: boolean;
  showCompare?: boolean;
  showDates?: boolean;
  showAccounts?: boolean;
  className?: string;
}) {
  const currencyOptions = [...new Set([...(currencies ?? []), ...(filters.currency ? [filters.currency] : [])])].sort();
  return (
    <div className={cn('mb-6 flex flex-wrap items-end gap-3', className)} role="group" aria-label="Filters">
      {showDates && <DateControls filters={filters} onChange={onChange} />}
      {showCompare && (
        <label className="flex h-9 items-center gap-2 self-end rounded-lg border border-border bg-surface px-3 text-sm text-foreground shadow-xs">
          <input type="checkbox" className="size-4 accent-primary" checked={filters.compare} onChange={(e) => onChange({ compare: e.target.checked })} />
          Compare to previous period
        </label>
      )}
      {showPlatform && !provider && (
        <label className="flex flex-col gap-1">
          <span className={controlLabel}>Platform</span>
          <Select
            aria-label="Platform"
            className="w-40"
            value={filters.providers.length === 1 ? filters.providers[0] : ''}
            onChange={(e) => onChange({ providers: e.target.value ? [e.target.value as IntegrationProvider] : [], accountIds: [] })}
          >
            <option value="">All platforms</option>
            <option value="GOOGLE_ADS">Google Ads</option>
            <option value="META_ADS">Meta Ads</option>
          </Select>
        </label>
      )}
      {showAccounts && <AccountPicker filters={filters} onChange={onChange} {...(provider && { provider })} />}
      {currencyOptions.length > 1 && (
        <label className="flex flex-col gap-1">
          <span className={controlLabel}>Currency</span>
          <Select aria-label="Currency" className="w-40" value={filters.currency ?? ''} onChange={(e) => onChange({ currency: e.target.value || undefined })}>
            <option value="">All currencies</option>
            {currencyOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </label>
      )}
    </div>
  );
}
