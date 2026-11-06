'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Copy, Eye, FileWarning, ShieldAlert, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { LEAD_STATUSES } from '@mp/shared';
import type { LeadDetailDto } from '@mp/types';
import { ApiError } from '@/lib/api-client';
import { apiFormErrors } from '@/lib/forms';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { useMembers } from '@/features/workspace/queries';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { LeadConversionCard } from '@/features/crm/conversion';
import { useEraseLead, useLead, useLeadAttribution, useRawPayloads, useResolveDuplicate, useUpdateLead } from './api';
import { CampaignPicker } from './campaign-picker';
import { NoLeadAccess } from './leads-list-page';
import { ATTRIBUTION_HELP, AttributionBadge, CHANNEL_LABELS, CONFIDENCE_LABELS, LEAD_STATUS_LABELS, LeadStatusBadge, dateTime, relativeTime, sourceLabel } from './presentation';

const AUDIT_LABELS: Record<string, string> = {
  'lead.create': 'created the lead',
  'lead.ingest': 'Lead received',
  'lead.import': 'Lead imported',
  'lead.merge_submission': 'Another submission was added (same person)',
  'lead.update': 'updated the lead',
  'lead.assign': 'changed the owner',
  'lead.attribution_update': 'changed the attribution',
  'lead.duplicate_resolve': 'resolved a duplicate',
  'lead.raw_payload_view': 'viewed the raw provider data',
  'lead.erase': 'erased personal data',
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children ?? <span className="text-subtle">—</span>}</dd>
    </div>
  );
}

const yesNo = (v: boolean | null) => (v === null ? 'Unknown' : v ? 'Yes' : 'No');

function ContactCard({ lead, canEdit }: { lead: LeadDetailDto; canEdit: boolean }) {
  const update = useUpdateLead(lead.id);
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const fields = [
    ['fullName', 'Name'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['company', 'Company'],
    ['jobTitle', 'Job title'],
    ['city', 'City'],
    ['country', 'Country'],
  ] as const;
  const start = () => {
    setValues(Object.fromEntries(fields.map(([k]) => [k, lead.contact[k] ?? ''])));
    setErrors({});
    setMessage(null);
    setEditing(true);
  };
  const save = () => {
    const patch = Object.fromEntries(fields.filter(([k]) => (values[k] ?? '') !== (lead.contact[k] ?? '')).map(([k]) => [k, values[k] ?? '']));
    if (!Object.keys(patch).length) return setEditing(false);
    update.mutate(
      { ...patch, version: lead.version },
      {
        onSuccess: () => setEditing(false),
        onError: (error) => {
          const { fields: f, message: m } = apiFormErrors(error);
          setErrors(f);
          setMessage(m);
        },
      },
    );
  };
  return (
    <Card>
      <CardHeader
        title="Contact"
        action={
          canEdit && !lead.erased && !editing ? (
            <Button variant="ghost" size="sm" onClick={start}>
              Edit
            </Button>
          ) : undefined
        }
      />
      <div className="px-5 py-3">
        {editing ? (
          <div className="space-y-3 py-2">
            {message && <Alert tone="danger">{message}</Alert>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {fields.map(([key, label]) => (
                <Field key={key} label={label} error={errors[key]}>
                  {(field) => <Input {...field} value={values[key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))} />}
                </Field>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button size="sm" loading={update.isPending} onClick={save}>
                Save
              </Button>
            </div>
          </div>
        ) : (
          <dl>
            <Row label="Name">{lead.contact.fullName}</Row>
            <Row label="Email">{lead.contact.email && <a className="text-primary hover:underline" href={`mailto:${lead.contact.email}`}>{lead.contact.email}</a>}</Row>
            <Row label="Phone">{lead.contact.phone && <span>{lead.contact.phone}{lead.contact.phoneE164 && lead.contact.phoneE164 !== lead.contact.phone && <span className="text-muted"> ({lead.contact.phoneE164})</span>}</span>}</Row>
            <Row label="Company">{lead.contact.company}</Row>
            <Row label="Job title">{lead.contact.jobTitle}</Row>
            <Row label="Location">{[lead.contact.city, lead.contact.country, lead.contact.postalCode].filter(Boolean).join(', ') || null}</Row>
          </dl>
        )}
      </div>
    </Card>
  );
}

function StatusOwnerCard({ lead, canEdit }: { lead: LeadDetailDto; canEdit: boolean }) {
  const update = useUpdateLead(lead.id);
  const members = useMembers();
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Record<string, unknown>) => {
    setError(null);
    update.mutate({ ...patch, version: lead.version }, { onError: (e) => setError(e instanceof ApiError ? e.message : 'Could not save') });
  };
  return (
    <Card>
      <CardHeader title="Status & owner" />
      <div className="space-y-3 p-5">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Status">
          {(field) => (
            <Select {...field} value={lead.status} disabled={!canEdit || lead.erased || update.isPending} onChange={(e) => change({ status: e.target.value })}>
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {LEAD_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Owner">
          {(field) => (
            <Select {...field} value={lead.owner?.id ?? ''} disabled={!canEdit || lead.erased || update.isPending} onChange={(e) => change({ ownerId: e.target.value || null })}>
              <option value="">Unassigned</option>
              {lead.owner && !(members.data ?? []).some((m) => m.user.id === lead.owner!.id) && <option value={lead.owner.id}>{lead.owner.name}</option>}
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
        {!canEdit && <p className="text-xs text-muted">Your role can view but not edit leads.</p>}
      </div>
    </Card>
  );
}

function AttributionCard({ lead, canManage }: { lead: LeadDetailDto; canManage: boolean }) {
  const a = lead.attribution;
  const mutate = useLeadAttribution(lead.id);
  const [assigning, setAssigning] = useState(false);
  const [campaign, setCampaign] = useState<{ campaignId: string; note: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (body: Record<string, unknown>) => {
    setError(null);
    mutate.mutate(body, { onSuccess: () => setAssigning(false), onError: (e) => setError(e instanceof ApiError ? e.message : 'Could not update attribution') });
  };
  const entity = (label: string, ref: LeadDetailDto['attribution']['campaign'], href?: string) =>
    ref ? (
      <Row label={label}>
        {ref.id && href ? <Link href={href} className="text-primary hover:underline">{ref.name}</Link> : ref.name ?? <span className="text-muted">ID {ref.externalId} (not in synced hierarchy)</span>}
        {ref.externalId && ref.name && <span className="text-xs text-subtle"> · ID {ref.externalId}</span>}
      </Row>
    ) : null;
  return (
    <Card>
      <CardHeader title="Attribution" description={ATTRIBUTION_HELP[a.status]} action={<AttributionBadge status={a.status} />} />
      <div className="px-5 py-3">
        {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
        <dl>
          <Row label="Evidence strength">{CONFIDENCE_LABELS[a.confidence]}</Row>
          <Row label="Model">{a.status === 'MANUAL' ? 'Manual assignment' : `${a.model === 'LAST_TOUCH' ? 'Last touch' : 'First touch'} · ${a.lookbackDays}-day window`}</Row>
          <Row label="Channel">{CHANNEL_LABELS[a.channel]}{a.provider && <span className="text-muted"> · {a.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads'}</span>}</Row>
          {a.adAccount && <Row label="Ad account">{a.adAccount.name}</Row>}
          {entity('Campaign', a.campaign, a.campaign?.id ? `/campaigns/${a.campaign.id}` : undefined)}
          {entity(a.provider === 'META_ADS' ? 'Ad set' : 'Ad group', a.adGroup)}
          {entity('Ad', a.ad)}
          {a.manual && <Row label="Assigned by">{a.manual.assignedBy?.name ?? 'Former member'} · {dateTime(a.manual.assignedAt)}</Row>}
        </dl>
        <h3 className="mt-3 text-xs font-semibold uppercase tracking-wide text-muted">Evidence</h3>
        <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-sm text-foreground">
          {a.evidence.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-subtle">Calculated {dateTime(a.calculatedAt)}</p>
        {canManage && !lead.erased && (
          <div className="mt-4 border-t border-border pt-4">
            {assigning ? (
              <div className="space-y-3">
                <CampaignPicker value={campaign} onChange={setCampaign} />
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setAssigning(false)}>
                    Cancel
                  </Button>
                  <Button size="sm" disabled={!campaign} loading={mutate.isPending} onClick={() => campaign && run({ action: 'assign', campaignId: campaign.campaignId, note: campaign.note || undefined })}>
                    Assign campaign
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => setAssigning(true)}>
                  {a.manual ? 'Change manual attribution' : 'Assign campaign manually'}
                </Button>
                {a.manual && (
                  <Button variant="ghost" size="sm" loading={mutate.isPending} onClick={() => run({ action: 'clear_manual' })}>
                    Remove manual attribution
                  </Button>
                )}
                <Button variant="ghost" size="sm" loading={mutate.isPending} onClick={() => run({ action: 'recalculate' })}>
                  Recalculate
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function Touchpoints({ lead }: { lead: LeadDetailDto }) {
  return (
    <Card>
      <CardHeader title="Touchpoints" description="Original evidence, kept unchanged so attribution can be recalculated." />
      <ol className="divide-y divide-border">
        {lead.touchpoints.map((t, i) => {
          const clickIds = Object.entries(t.clickIds).filter(([, v]) => v);
          const utm = Object.entries(t.utm).filter(([, v]) => v);
          const credited = i === lead.attribution.touchIndex;
          return (
            <li key={i} className={cn('px-5 py-3 text-sm', credited && 'bg-primary-soft/40')}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{CHANNEL_LABELS[t.channel]}</span>
                <span className="text-muted">· {sourceLabel(t.sourceType)}</span>
                {credited && <Badge tone="primary">Credited</Badge>}
                <time className="ml-auto text-xs text-subtle" dateTime={t.occurredAt}>
                  {dateTime(t.occurredAt)}
                </time>
              </div>
              <p className="mt-0.5 text-muted">{t.reason}</p>
              <dl className="mt-1 text-xs text-muted">
                {t.campaignExternalId && <div>Provider IDs: campaign {t.campaignExternalId}{t.adGroupExternalId && ` · ad group/set ${t.adGroupExternalId}`}{t.adExternalId && ` · ad ${t.adExternalId}`}</div>}
                {utm.length > 0 && <div>UTM: {utm.map(([k, v]) => `${k}=${v}`).join(' · ')}</div>}
                {clickIds.length > 0 && <div>Click IDs: {clickIds.map(([k]) => k).join(', ')}</div>}
                {t.landingPageUrl && <div className="truncate">Landing page: {t.landingPageUrl}</div>}
                {t.referrer && <div className="truncate">Referrer: {t.referrer}</div>}
              </dl>
            </li>
          );
        })}
        {lead.touchpoints.length === 0 && <li className="px-5 py-6 text-center text-sm text-muted">No touchpoints recorded.</li>}
      </ol>
    </Card>
  );
}

function DuplicatePanel({ lead, canManage }: { lead: LeadDetailDto; canManage: boolean }) {
  const resolve = useResolveDuplicate(lead.id);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  if (lead.duplicate.status === 'MERGED' && lead.duplicate.mergedInto) {
    return (
      <Alert tone="info" title="Merged into another lead" className="mb-5">
        This record was merged on {dateTime(lead.duplicate.resolvedAt)}. Its submissions and evidence now belong to{' '}
        <Link href={`/crm/leads/${lead.duplicate.mergedInto.id}`} className="font-medium text-primary hover:underline">
          {lead.duplicate.mergedInto.name ?? 'the surviving lead'}
        </Link>
        .
      </Alert>
    );
  }
  if (lead.duplicate.status !== 'POSSIBLE') return null;
  return (
    <Card className="mb-5 border-warning/40">
      <CardHeader title={<span className="flex items-center gap-2"><Copy className="size-4 text-warning" aria-hidden />Possible duplicate</span>} description="These records share an identifier but not enough to merge them automatically." />
      <div className="space-y-3 p-5">
        {error && <Alert tone="danger">{error}</Alert>}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {lead.duplicate.candidates.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <Link href={`/crm/leads/${c.id}`} className="font-medium text-primary hover:underline">
                  {c.name ?? c.email ?? 'Unnamed lead'}
                </Link>
                <p className="text-muted">{[c.email, c.phone].filter(Boolean).join(' · ')} {c.receivedAt && `· received ${relativeTime(c.receivedAt)}`}</p>
                <p className="text-xs text-subtle">{c.reasons.join('; ')}</p>
              </div>
              {canManage && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={resolve.isPending}
                  onClick={() => resolve.mutate({ action: 'merge', targetLeadId: c.id }, { onSuccess: () => router.push(`/crm/leads/${c.id}`), onError: (e) => setError(e instanceof ApiError ? e.message : 'Merge failed') })}
                >
                  Merge into this lead
                </Button>
              )}
            </li>
          ))}
        </ul>
        {canManage ? (
          <Button variant="ghost" size="sm" loading={resolve.isPending} onClick={() => resolve.mutate({ action: 'not_duplicate' }, { onError: (e) => setError(e instanceof ApiError ? e.message : 'Could not update') })}>
            Not a duplicate
          </Button>
        ) : (
          <p className="text-xs text-muted">Resolving duplicates requires the lead management permission.</p>
        )}
      </div>
    </Card>
  );
}

function RawPayloads({ leadId }: { leadId: string }) {
  const [show, setShow] = useState(false);
  const raw = useRawPayloads(leadId, show);
  return (
    <Card>
      <CardHeader title="Raw provider data" description="As received from the source. May contain personal data." />
      <div className="p-5">
        {!show ? (
          <Button variant="secondary" size="sm" onClick={() => setShow(true)}>
            <Eye className="size-3.5" aria-hidden />
            Show raw data
          </Button>
        ) : raw.isPending ? (
          <LoadingState />
        ) : raw.error ? (
          <ErrorState error={raw.error} />
        ) : raw.data.length === 0 ? (
          <p className="text-sm text-muted">No raw payloads are stored for this lead (manual entry, or removed after the retention period).</p>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted">This view was recorded in the audit log.</p>
            {raw.data.map((p) => (
              <details key={p.eventId} className="rounded-lg border border-border">
                <summary className="cursor-pointer px-3 py-2 text-sm text-foreground">
                  {sourceLabel(p.sourceType)} · {dateTime(p.receivedAt)}
                </summary>
                {p.purged ? (
                  <p className="px-3 pb-3 text-sm text-muted">Removed after the retention period.</p>
                ) : (
                  <pre className="max-h-80 overflow-auto border-t border-border bg-surface-muted p-3 text-xs text-foreground">{JSON.stringify(p.payload, null, 2)}</pre>
                )}
              </details>
            ))}
            <Button variant="ghost" size="sm" onClick={() => setShow(false)}>
              Hide
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

export function LeadDetailPage({ leadId }: { leadId: string }) {
  const { can } = useWorkspace();
  const lead = useLead(leadId);
  const params = useSearchParams();
  const erase = useEraseLead(leadId);
  const [confirmErase, setConfirmErase] = useState(false);
  if (!can('leads:read')) return <NoLeadAccess />;
  if (lead.isPending) return <LoadingState label="Loading lead…" />;
  if (lead.error) {
    const notFound = lead.error instanceof ApiError && lead.error.status === 404;
    return (
      <PageContainer>
        <Link href="/crm/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Leads
        </Link>
        <Card>
          <ErrorState error={lead.error} title={notFound ? 'Lead not found' : undefined} onRetry={notFound ? undefined : () => lead.refetch()} />
        </Card>
      </PageContainer>
    );
  }
  const l = lead.data;
  const canEdit = can('leads:update');
  const canManage = can('leads:manage');
  const created = params.get('created');

  return (
    <PageContainer className="max-w-350">
      <Link href="/crm/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> Leads
      </Link>
      <PageHeader
        title={l.erased ? 'Erased lead' : (l.contact.fullName ?? l.contact.email ?? l.contact.company ?? 'Unnamed lead')}
        badge={
          <span className="flex items-center gap-1.5">
            <LeadStatusBadge status={l.status} />
            {l.isTest && <Badge>Test</Badge>}
          </span>
        }
        description={`${sourceLabel(l.source.type)}${l.source.sourceName ? ` · ${l.source.sourceName}` : ''} · received ${dateTime(l.receivedAt)}`}
        actions={
          can('leads:delete') && !l.erased ? (
            <Button variant="ghost" size="sm" onClick={() => setConfirmErase(true)}>
              <Trash2 className="size-3.5" aria-hidden />
              Erase personal data
            </Button>
          ) : undefined
        }
      />
      {created === '1' && <Alert tone="success" className="mb-5">Lead created.</Alert>}
      {created === 'duplicate' && <Alert tone="warning" className="mb-5" title="Lead created and flagged as a possible duplicate">Review the match below; nothing was merged.</Alert>}
      {l.erased && (
        <Alert tone="warning" title="Personal data erased" className="mb-5">
          Contact details, messages and raw payloads were removed. Source, status and attribution are kept so totals stay correct.
        </Alert>
      )}
      <DuplicatePanel lead={l} canManage={canManage} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <ContactCard lead={l} canEdit={canEdit} />
          {(l.message || l.submissions.some((s) => s.message)) && (
            <Card>
              <CardHeader title="Enquiry" />
              <div className="space-y-3 p-5">
                {l.submissions.filter((s) => s.message).map((s, i) => (
                  <div key={i}>
                    <p className="text-xs text-muted">{sourceLabel(s.sourceType)} · {dateTime(s.submittedAt)}</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-foreground">{s.message}</p>
                  </div>
                ))}
                {!l.submissions.some((s) => s.message) && <p className="whitespace-pre-wrap text-sm text-foreground">{l.message}</p>}
              </div>
            </Card>
          )}
          <AttributionCard lead={l} canManage={canManage} />
          <Touchpoints lead={l} />
          <Card>
            <CardHeader title="Submissions" description="Every delivery that belongs to this person (provenance)." />
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border text-xs text-muted">
                  <tr>
                    <th scope="col" className="px-5 py-2 text-left font-medium">Submitted</th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">Source</th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">Provider lead ID</th>
                    <th scope="col" className="px-5 py-2 text-left font-medium">How it joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {l.submissions.map((s, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap px-5 py-2.5">{dateTime(s.submittedAt)}</td>
                      <td className="px-3 py-2.5">{sourceLabel(s.sourceType)}{s.sourceName && <span className="text-muted"> · {s.sourceName}</span>}</td>
                      <td className="px-3 py-2.5 font-mono text-xs">{s.providerLeadId ?? '—'}</td>
                      <td className="px-5 py-2.5 text-muted">{{ created: 'Created the lead', email_match: 'Same email', phone_match: 'Same phone', manual_merge: 'Merged by a member' }[s.joinedBy]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card>
            <CardHeader title="Activity" />
            <ul className="divide-y divide-border">
              {l.activity.map((a) => (
                <li key={a.id} className="flex gap-3 px-5 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 text-foreground">
                    {a.actor ? <span className="font-medium">{a.actor.name} </span> : null}
                    {AUDIT_LABELS[a.action] ?? a.action}
                    {Array.isArray(a.metadata.fields) && <span className="text-muted"> ({(a.metadata.fields as string[]).map((f) => f.replace('contact.', '')).join(', ')})</span>}
                  </span>
                  <time className="shrink-0 text-xs text-subtle" dateTime={a.createdAt}>{relativeTime(a.createdAt)}</time>
                </li>
              ))}
              {l.activity.length === 0 && <li className="px-5 py-6 text-center text-sm text-muted">No activity yet.</li>}
            </ul>
          </Card>
        </div>

        <div className="space-y-5">
          <LeadConversionCard leadId={leadId} erased={l.erased} />
          <StatusOwnerCard lead={l} canEdit={canEdit} />
          <Card>
            <CardHeader title="Source & ingestion" />
            <dl className="px-5 py-3">
              <Row label="Source">{sourceLabel(l.source.type)}</Row>
              {l.source.sourceName && <Row label="Configured source">{l.source.sourceName}</Row>}
              {l.source.platform && <Row label="Platform">{l.source.platform.charAt(0).toUpperCase() + l.source.platform.slice(1)}{l.source.isOrganic ? ' (organic)' : ''}</Row>}
              {l.source.providerLeadId && <Row label="Provider lead ID"><span className="font-mono text-xs">{l.source.providerLeadId}</span></Row>}
              {l.source.formId && <Row label="Form">{l.source.formName ?? l.source.formId}</Row>}
              {l.source.pageId && <Row label="Meta Page ID"><span className="font-mono text-xs">{l.source.pageId}</span></Row>}
              {l.source.origin && <Row label="Origin">{l.source.origin}</Row>}
              {l.landingPageUrl && <Row label="Landing page"><span className="break-all">{l.landingPageUrl}</span></Row>}
              {l.referrer && <Row label="Referrer"><span className="break-all">{l.referrer}</span></Row>}
              <Row label="Submitted">{dateTime(l.submittedAt)}</Row>
              <Row label="Received">{dateTime(l.receivedAt)}</Row>
              {l.createdBy && <Row label="Created by">{l.createdBy.name}</Row>}
            </dl>
          </Card>
          <Card>
            <CardHeader title="Consent & preferences" />
            <dl className="px-5 py-3">
              <Row label="Marketing consent">
                <Badge tone={l.consent.marketing === 'GRANTED' ? 'success' : l.consent.marketing === 'DENIED' ? 'danger' : 'neutral'}>{{ GRANTED: 'Granted', DENIED: 'Declined', UNKNOWN: 'Not recorded' }[l.consent.marketing]}</Badge>
              </Row>
              {l.consent.capturedAt && <Row label="Captured">{dateTime(l.consent.capturedAt)} · {l.consent.method.replace('_', ' ')}</Row>}
              {l.consent.text && <Row label="Wording">{l.consent.text}</Row>}
              <Row label="Email">{yesNo(l.communicationPreferences.email)}</Row>
              <Row label="Phone">{yesNo(l.communicationPreferences.phone)}</Row>
              <Row label="SMS">{yesNo(l.communicationPreferences.sms)}</Row>
            </dl>
            {l.consent.marketing === 'UNKNOWN' && <p className="px-5 pb-4 text-xs text-muted">No consent was recorded. Do not assume permission to market to this person.</p>}
          </Card>
          {Object.keys(l.customFields).length > 0 && (
            <Card>
              <CardHeader title="Additional answers" />
              <dl className="px-5 py-3">
                {Object.entries(l.customFields).map(([k, v]) => (
                  <Row key={k} label={k.replace(/_/g, ' ')}>{String(v)}</Row>
                ))}
              </dl>
            </Card>
          )}
          {l.notes && (
            <Card>
              <CardHeader title="Notes" />
              <p className="whitespace-pre-wrap p-5 text-sm text-foreground">{l.notes}</p>
            </Card>
          )}
          {l.canViewRawPayload ? (
            <RawPayloads leadId={l.id} />
          ) : (
            <Card>
              <div className="flex gap-3 p-5 text-sm text-muted">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                Raw provider data is visible only to members who manage leads.
              </div>
            </Card>
          )}
        </div>
      </div>

      <Dialog open={confirmErase} onClose={() => setConfirmErase(false)} title="Erase this lead's personal data?" description="Use this for data-deletion requests. It cannot be undone.">
        <div className="space-y-4">
          <Alert tone="warning" title="What happens">
            Name, contact details, messages, notes, custom answers, click identifiers and raw provider payloads are removed. A record without personal data stays so that reports and counts remain correct.
          </Alert>
          {erase.error && <Alert tone="danger">{erase.error instanceof ApiError ? erase.error.message : 'Erasure failed'}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmErase(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={erase.isPending} onClick={() => erase.mutate(undefined, { onSuccess: () => setConfirmErase(false) })}>
              <FileWarning className="size-4" aria-hidden />
              Erase personal data
            </Button>
          </div>
        </div>
      </Dialog>
    </PageContainer>
  );
}

