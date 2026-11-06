'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { CONSENT_STATES, LEAD_STATUSES } from '@mp/shared';
import { createLeadSchema } from '@mp/validators';
import { apiFormErrors, validateForm } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { useMembers } from '@/features/workspace/queries';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { useCreateLead } from './api';
import { NoLeadAccess } from './leads-list-page';
import { LEAD_STATUS_LABELS } from './presentation';
import { CampaignPicker } from './campaign-picker';

const CONSENT_LABELS = { GRANTED: 'Granted', DENIED: 'Declined', UNKNOWN: 'Not recorded' } as const;

export function NewLeadPage() {
  const { session, can } = useWorkspace();
  const router = useRouter();
  const members = useMembers();
  const create = useCreateLead();
  const [values, setValues] = useState<Record<string, string>>({ status: 'NEW', ownerId: session.user.id, consent: 'UNKNOWN' });
  const [campaign, setCampaign] = useState<{ campaignId: string; note: string } | null>(null);
  const [prefs, setPrefs] = useState<{ email: boolean | null; phone: boolean | null; sms: boolean | null }>({ email: null, phone: null, sms: null });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  if (!can('leads:create')) return <NoLeadAccess />;

  const set = (key: string) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value }));
  const text = (key: string, label: string, props: Record<string, unknown> = {}) => (
    <Field label={label} error={errors[key]}>
      {(field) => <Input {...field} {...props} value={values[key] ?? ''} onChange={set(key)} />}
    </Field>
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    const body = {
      fullName: values.fullName,
      email: values.email,
      phone: values.phone,
      company: values.company,
      jobTitle: values.jobTitle,
      message: values.message,
      origin: values.origin,
      notes: values.notes,
      status: values.status,
      ownerId: values.ownerId || null,
      consent: { marketing: values.consent, text: values.consentText },
      communicationPreferences: prefs,
      ...(campaign?.campaignId && { attribution: { campaignId: campaign.campaignId, note: campaign.note || undefined } }),
    };
    const result = validateForm(createLeadSchema, body);
    if (result.errors) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    create.mutate(result.data as unknown as Record<string, unknown>, {
      onSuccess: (r) => router.push(`/crm/leads/${r.leadId}${r.possibleDuplicate ? '?created=duplicate' : '?created=1'}`),
      onError: (error) => {
        const { fields, message: text } = apiFormErrors(error);
        setErrors(fields);
        setMessage(text);
      },
    });
  };

  return (
    <PageContainer className="max-w-3xl">
      <Link href="/crm/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> Leads
      </Link>
      <PageHeader title="Add a lead" description="For enquiries that reached you by phone, email or in person. Leads entered here are never merged automatically; possible duplicates are flagged for review." />
      <form onSubmit={submit} noValidate className="space-y-5">
        {message && <Alert tone="danger">{message}</Alert>}
        <Card>
          <CardHeader title="Contact" />
          <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            {text('fullName', 'Full name', { autoComplete: 'off' })}
            {text('company', 'Company')}
            {text('email', 'Email', { type: 'email', inputMode: 'email' })}
            {text('phone', 'Phone', { type: 'tel', inputMode: 'tel' })}
            {text('jobTitle', 'Job title')}
            {text('origin', 'How did they reach you?', { placeholder: 'e.g. Phone call, trade show' })}
            <Field label="Enquiry" error={errors.message} className="sm:col-span-2">
              {(field) => <textarea {...field} rows={3} value={values.message ?? ''} onChange={set('message')} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30" />}
            </Field>
          </div>
        </Card>

        <Card>
          <CardHeader title="Ownership & status" />
          <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            <Field label="Status" error={errors.status}>
              {(field) => (
                <Select {...field} value={values.status} onChange={set('status')}>
                  {LEAD_STATUSES.filter((s) => s !== 'ARCHIVED').map((s) => (
                    <option key={s} value={s}>
                      {LEAD_STATUS_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Owner" error={errors.ownerId}>
              {(field) => (
                <Select {...field} value={values.ownerId ?? ''} onChange={set('ownerId')}>
                  <option value="">Unassigned</option>
                  {(members.data ?? [])
                    .filter((m) => m.status === 'ACTIVE')
                    .map((m) => (
                      <option key={m.user.id} value={m.user.id}>
                        {m.user.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <Field label="Notes" error={errors.notes} className="sm:col-span-2">
              {(field) => <textarea {...field} rows={2} value={values.notes ?? ''} onChange={set('notes')} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30" />}
            </Field>
          </div>
        </Card>

        {can('campaigns:read') && (
          <Card>
            <CardHeader title="Campaign attribution (optional)" description="Recorded as manually assigned — it is never presented as verified by provider data." />
            <div className="p-5">
              <CampaignPicker value={campaign} onChange={setCampaign} error={errors['attribution.campaignId']} />
            </div>
          </Card>
        )}

        <Card>
          <CardHeader title="Consent & communication preferences" description="Record only what the person actually told you. Nothing is assumed." />
          <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            <Field label="Marketing consent">
              {(field) => (
                <Select {...field} value={values.consent} onChange={set('consent')}>
                  {CONSENT_STATES.map((s) => (
                    <option key={s} value={s}>
                      {CONSENT_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {text('consentText', 'How consent was given', { placeholder: 'e.g. Agreed on the phone on 6 Nov' })}
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 text-sm font-medium text-foreground">May we contact them by…</legend>
              <div className="flex flex-wrap gap-4">
                {(['email', 'phone', 'sms'] as const).map((channel) => (
                  <label key={channel} className="flex items-center gap-2 text-sm text-foreground">
                    <Select aria-label={`Contact by ${channel}`} className="w-32" value={prefs[channel] === null ? '' : prefs[channel] ? 'yes' : 'no'} onChange={(e) => setPrefs((p) => ({ ...p, [channel]: e.target.value === '' ? null : e.target.value === 'yes' }))}>
                      <option value="">Unknown</option>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </Select>
                    {channel === 'sms' ? 'SMS' : channel.charAt(0).toUpperCase() + channel.slice(1)}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </Card>

        <div className="flex justify-end gap-2">
          <Link href="/crm/leads" className="inline-flex h-9 items-center rounded-lg px-4 text-sm font-medium text-muted hover:bg-surface-hover">
            Cancel
          </Link>
          <Button type="submit" loading={create.isPending}>
            Create lead
          </Button>
        </div>
      </form>
    </PageContainer>
  );
}
