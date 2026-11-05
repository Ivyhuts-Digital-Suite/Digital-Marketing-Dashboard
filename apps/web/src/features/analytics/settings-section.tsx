'use client';

import { useState, type FormEvent } from 'react';
import {
  GOOGLE_CONVERSION_CATEGORIES,
  META_CONVERSION_EVENTS,
  META_EVENT_KEYS,
  type AlertThresholds,
  type ConversionSettings,
  type GoogleConversionCategory,
  type MetaConversionEvent,
} from '@mp/shared';
import { analyticsSettingsSchema } from '@mp/validators';
import { apiFormErrors, validateForm } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, TableSkeleton } from '@/components/ui/states';
import { useAnalyticsSettings, useUpdateAnalyticsSettings } from './api';
import { humanize } from './format';

const THRESHOLD_FIELDS: Array<{ key: keyof AlertThresholds; label: string; hint: string; group: string }> = [
  { key: 'baselineDays', label: 'Baseline days', hint: 'Days averaged as the comparison baseline', group: 'General' },
  { key: 'cooldownHours', label: 'Cooldown (hours)', hint: 'Do not repeat the same alert within', group: 'General' },
  { key: 'staleAfterHours', label: 'Stale data after (hours)', hint: 'Without a successful sync', group: 'General' },
  { key: 'spendIncreasePct', label: 'Spend increase %', hint: 'Day vs. baseline average', group: 'Spend' },
  { key: 'minSpendForSpike', label: 'Minimum spend for spike', hint: 'Account currency, major units', group: 'Spend' },
  { key: 'noConversionSpend', label: 'Spend without conversions', hint: 'Account currency, major units', group: 'Spend' },
  { key: 'noConversionDays', label: 'No-conversion window (days)', hint: 'Days with spend and zero conversions', group: 'Spend' },
  { key: 'impressionDropPct', label: 'Impression drop %', hint: '', group: 'Delivery' },
  { key: 'minBaselineImpressions', label: 'Minimum baseline impressions', hint: 'Over the baseline window', group: 'Delivery' },
  { key: 'ctrDropPct', label: 'CTR drop %', hint: '', group: 'Efficiency' },
  { key: 'cpcIncreasePct', label: 'CPC increase %', hint: '', group: 'Efficiency' },
  { key: 'minBaselineClicks', label: 'Minimum baseline clicks', hint: 'Over the baseline window', group: 'Efficiency' },
  { key: 'conversionDropPct', label: 'Conversion drop %', hint: '', group: 'Conversions' },
  { key: 'minBaselineConversions', label: 'Minimum baseline conversions', hint: 'Over the baseline window', group: 'Conversions' },
  { key: 'cplIncreasePct', label: 'CPL increase %', hint: '', group: 'Conversions' },
  { key: 'minBaselineLeads', label: 'Minimum baseline leads', hint: 'Over the baseline window', group: 'Conversions' },
];

function CheckboxGroup<T extends string>({ legend, options, value, onChange, disabled, hint }: { legend: string; options: Array<{ value: T; label: string }>; value: T[]; onChange: (v: T[]) => void; disabled: boolean; hint?: string }) {
  const set = new Set(value);
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-foreground">{legend}</legend>
      {hint && <p className="text-xs text-muted">{hint}</p>}
      <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {options.map((o) => (
          <label key={o.value} className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              disabled={disabled}
              checked={set.has(o.value)}
              onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const metaOptions = META_EVENT_KEYS.map((key) => ({ value: key, label: META_CONVERSION_EVENTS[key].label }));
const googleOptions = GOOGLE_CONVERSION_CATEGORIES.map((c) => ({ value: c, label: humanize(c) }));

function SettingsForm({ conversions, thresholds, updatedAt }: { conversions: ConversionSettings; thresholds: AlertThresholds; updatedAt: string | null }) {
  const { can } = useWorkspace();
  const editable = can('analytics:manage');
  const update = useUpdateAnalyticsSettings();
  const [conv, setConv] = useState(conversions);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(thresholds).map(([k, v]) => [k, String(v)])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const setMeta = (key: keyof ConversionSettings['meta'], v: MetaConversionEvent[]) => setConv((c) => ({ ...c, meta: { ...c.meta, [key]: v } }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    const body = { conversions: conv, alertThresholds: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim() === '' ? Number.NaN : Number(v)])) };
    const result = validateForm(analyticsSettingsSchema, body);
    if (result.errors) {
      setErrors(result.errors);
      setMessage({ tone: 'danger', text: 'Check the highlighted fields.' });
      return;
    }
    update.mutate(result.data as Parameters<typeof update.mutate>[0], {
      onSuccess: () => {
        setErrors({});
        setMessage({ tone: 'success', text: 'Saved. Conversion figures are recalculated from stored data; dashboards update immediately.' });
      },
      onError: (error) => {
        const { fields, message: text } = apiFormErrors(error);
        setErrors(fields);
        setMessage({ tone: 'danger', text });
      },
    });
  };

  const groups = [...new Set(THRESHOLD_FIELDS.map((f) => f.group))];
  return (
    <form onSubmit={submit} className="space-y-6 p-5" noValidate>
      {!editable && (
        <Alert tone="info">You can view these settings. Changing them requires the analytics management permission.</Alert>
      )}
      <div className="space-y-5">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Meta conversion definitions</h3>
        <CheckboxGroup legend="Count as conversions" options={metaOptions} value={conv.meta.conversionEvents} onChange={(v) => setMeta('conversionEvents', v)} disabled={!editable} hint="Each event is counted once, even when Meta reports it under several action types." />
        {errors['conversions.meta.conversionEvents'] && <p className="text-xs text-danger">{errors['conversions.meta.conversionEvents']}</p>}
        <CheckboxGroup legend="Count as leads" options={metaOptions} value={conv.meta.leadEvents} onChange={(v) => setMeta('leadEvents', v)} disabled={!editable} hint="Nothing is a lead unless selected here." />
        <CheckboxGroup legend="Use for conversion value (ROAS)" options={metaOptions} value={conv.meta.valueEvents} onChange={(v) => setMeta('valueEvents', v)} disabled={!editable} />
      </div>
      <div className="space-y-3 border-t border-border pt-5">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Google Ads lead definitions</h3>
        <CheckboxGroup<GoogleConversionCategory>
          legend="Conversion action categories counted as leads"
          options={googleOptions}
          value={conv.google.leadCategories}
          onChange={(v) => setConv((c) => ({ ...c, google: { leadCategories: v } }))}
          disabled={!editable}
          hint="Google conversions themselves follow your Google Ads primary conversion actions."
        />
      </div>
      <div className="space-y-4 border-t border-border pt-5">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Alert thresholds</h3>
        {groups.map((group) => (
          <fieldset key={group}>
            <legend className="mb-2 text-sm font-medium text-foreground">{group}</legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {THRESHOLD_FIELDS.filter((f) => f.group === group).map((f) => (
                <Field key={f.key} label={f.label} hint={f.hint || undefined} error={errors[`alertThresholds.${f.key}`]}>
                  {(props) => <Input {...props} type="number" inputMode="decimal" min={0} disabled={!editable} value={values[f.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />}
                </Field>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
        <p className="text-xs text-muted">{updatedAt ? `Last changed ${new Date(updatedAt).toLocaleString()}` : 'Using platform defaults'}</p>
        {editable && (
          <Button type="submit" loading={update.isPending}>
            Save analytics settings
          </Button>
        )}
      </div>
    </form>
  );
}

/** Conversion definitions and alert thresholds (Workspace → Settings). */
export function AnalyticsSettingsSection() {
  const settings = useAnalyticsSettings();
  return (
    <Card id="analytics" className="scroll-mt-20">
      <CardHeader title="Analytics" description="Which platform events count as conversions and leads, and when performance alerts are raised." />
      {settings.isPending ? (
        <TableSkeleton rows={3} />
      ) : settings.error ? (
        <ErrorState error={settings.error} onRetry={() => settings.refetch()} />
      ) : (
        // Not keyed on updatedAt: a save refetches settings, and remounting would discard the confirmation.
        <SettingsForm conversions={settings.data.conversions} thresholds={settings.data.alertThresholds} updatedAt={settings.data.updatedAt} />
      )}
    </Card>
  );
}
