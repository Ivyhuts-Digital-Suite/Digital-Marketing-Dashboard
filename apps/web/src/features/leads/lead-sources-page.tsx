'use client';

import Link from 'next/link';
import { CheckCircle2, CircleAlert, Clock, Copy, KeyRound, Plug, Plus, RefreshCw, RotateCw } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { INGESTION_EVENT_STATUSES, type IngestionEventStatus } from '@mp/shared';
import type { LeadSourceDto } from '@mp/types';
import { createLeadSourceSchema } from '@mp/validators';
import { ApiError } from '@/lib/api-client';
import { apiFormErrors, validateForm } from '@/lib/forms';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { useIntegrationStatus, useProviderAccounts } from '@/features/integrations/api';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { useCreateLeadSource, useIngestionEvents, useLeadSources, useMetaPages, usePollSource, useResubscribe, useRetryEvent, useRotateKey, useUpdateLeadSource } from './api';
import { LeadsTabs, NoLeadAccess } from './leads-list-page';
import { dateTime, relativeTime, sourceLabel } from './presentation';

const HEALTH: Record<LeadSourceDto['health']['state'], { label: string; tone: BadgeTone; icon: typeof CheckCircle2 }> = {
  healthy: { label: 'Healthy', tone: 'success', icon: CheckCircle2 },
  never_received: { label: 'Waiting for first lead', tone: 'neutral', icon: Clock },
  failing: { label: 'Failing', tone: 'danger', icon: CircleAlert },
  disabled: { label: 'Disabled', tone: 'neutral', icon: Clock },
};

const EVENT_TONES: Record<IngestionEventStatus, BadgeTone> = { RECEIVED: 'primary', PROCESSING: 'primary', SUCCEEDED: 'success', DUPLICATE: 'neutral', SKIPPED: 'neutral', FAILED: 'danger' };

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-xs font-medium text-muted">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface-muted px-2 py-1.5 text-xs text-foreground">{value}</code>
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Copy ${label}`}
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          <Copy className="size-3.5" aria-hidden />
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

function embedSnippet(endpoint: string) {
  return `<form id="enquiry">
  <input name="name" required> <input name="email" type="email" required>
  <input name="phone"> <textarea name="message"></textarea>
  <label><input type="checkbox" name="consent"> I agree to be contacted about offers</label>
  <input name="_hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <button>Send</button>
</form>
<script>
  const started = Date.now();
  document.getElementById('enquiry').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    await fetch('${endpoint}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...data,
        consent: data.consent === 'on',
        landingPageUrl: location.href,          // UTMs and click IDs are read from it
        referrer: document.referrer || undefined,
        submissionId: crypto.randomUUID(),      // makes retries safe
        _elapsedMs: Date.now() - started,       // bots submit instantly
      }),
    });
  });
</script>`;
}

function SourceCard({ source, onSecret }: { source: LeadSourceDto; onSecret: (key: string, source: LeadSourceDto) => void }) {
  const { can } = useWorkspace();
  const manage = can('lead_sources:manage');
  const update = useUpdateLeadSource(source.id);
  const rotate = useRotateKey(source.id);
  const resubscribe = useResubscribe(source.id);
  const poll = usePollSource(source.id);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);
  const health = HEALTH[source.health.state];
  const fail = (e: unknown) => setNotice({ tone: 'danger', text: e instanceof ApiError ? e.message : 'Action failed' });
  const pollable = (source.type === 'GOOGLE_ADS_LEAD_FORM' && (source.google?.adAccounts.length ?? 0) > 0) || (source.type === 'META_LEAD_AD' && (source.meta?.pages.length ?? 0) > 0);

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {source.name}
            <Badge>{sourceLabel(source.type)}</Badge>
            <Badge tone={health.tone}>
              <health.icon className="size-3" aria-hidden />
              {health.label}
            </Badge>
          </span>
        }
        description={`Added ${dateTime(source.createdAt)}`}
        action={
          manage ? (
            <Button variant="ghost" size="sm" loading={update.isPending} onClick={() => update.mutate({ status: source.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }, { onError: fail })}>
              {source.status === 'ACTIVE' ? 'Disable' : 'Enable'}
            </Button>
          ) : undefined
        }
      />
      <div className="space-y-4 p-5">
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted">Leads (30 days)</dt>
            <dd className="font-semibold tabular-nums text-foreground">{source.health.leadsLast30Days}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Last received</dt>
            <dd className="text-foreground">{relativeTime(source.health.lastReceivedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Last success</dt>
            <dd className="text-foreground">{relativeTime(source.health.lastSucceededAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Failed (open)</dt>
            <dd className={cn('font-semibold tabular-nums', source.health.failedEventsOpen ? 'text-danger' : 'text-foreground')}>{source.health.failedEventsOpen}</dd>
          </div>
        </dl>
        {source.health.lastError && source.health.state === 'failing' && (
          <Alert tone="danger" title={`Last error · ${dateTime(source.health.lastError.at)}`}>
            {source.health.lastError.message} <span className="font-mono text-xs">({source.health.lastError.code})</span>
          </Alert>
        )}

        {source.type === 'WEBSITE_FORM' && source.endpointUrl && (
          <>
            <CopyField label="Submission endpoint" value={source.endpointUrl} />
            <p className="text-sm text-muted">
              Allowed websites: {source.website?.allowedOrigins.length ? source.website.allowedOrigins.join(', ') : <span className="text-warning">none — browser submissions are refused until you add one</span>}
              {source.website?.requireConsent && ' · consent required'}
            </p>
            <details className="rounded-lg border border-border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-foreground">Embed example</summary>
              <pre className="max-h-72 overflow-auto border-t border-border bg-surface-muted p-3 text-xs text-foreground">{embedSnippet(source.endpointUrl)}</pre>
              <p className="px-3 pb-3 pt-2 text-xs text-muted">See docs/WEBSITE_FORM_INTEGRATION.md for all fields, custom fields and error responses.</p>
            </details>
          </>
        )}

        {source.type === 'GOOGLE_ADS_LEAD_FORM' && source.endpointUrl && (
          <>
            <CopyField label="Webhook URL (Google Ads → lead form → Webhook integration)" value={source.endpointUrl} />
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <KeyRound className="size-4" aria-hidden /> Key ending in <code className="font-mono">…{source.google?.webhookKeyHint}</code>
              {source.health.lastTestAt && <Badge tone="success">Test delivery received {relativeTime(source.health.lastTestAt)}</Badge>}
              {manage && (
                <Button variant="ghost" size="sm" loading={rotate.isPending} onClick={() => rotate.mutate(undefined, { onSuccess: (r) => r.webhookKey && onSecret(r.webhookKey, r.source), onError: fail })}>
                  <RotateCw className="size-3.5" aria-hidden /> Rotate key
                </Button>
              )}
            </p>
            <p className="text-sm text-muted">
              API polling: {source.google?.adAccounts.length ? `${source.google.adAccounts.map((a) => a.name).join(', ')} · last polled ${relativeTime(source.google.lastPolledAt)}` : 'off (no Google Ads account selected)'}
            </p>
          </>
        )}

        {source.type === 'META_LEAD_AD' && source.meta && (
          <div>
            <p className="mb-2 text-xs font-medium text-muted">Facebook Pages</p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {source.meta.pages.map((p) => (
                <li key={p.pageId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate text-foreground">{p.name ?? p.pageId}</span>
                  {p.subscribed ? <Badge tone="success">Webhook subscribed</Badge> : <Badge tone="danger">Not subscribed</Badge>}
                  <span className="text-xs text-subtle">polled {relativeTime(p.lastPolledAt)}</span>
                  {p.lastError && <span className="w-full text-xs text-danger">{p.lastError.message}</span>}
                </li>
              ))}
              {source.meta.pages.length === 0 && <li className="px-3 py-2 text-sm text-muted">No Pages selected.</li>}
            </ul>
            {manage && source.meta.pages.some((p) => !p.subscribed) && (
              <Button variant="secondary" size="sm" className="mt-2" loading={resubscribe.isPending} onClick={() => resubscribe.mutate(undefined, { onError: fail })}>
                Retry webhook subscription
              </Button>
            )}
          </div>
        )}

        {manage && pollable && source.status === 'ACTIVE' && (
          <Button
            variant="secondary"
            size="sm"
            loading={poll.isPending}
            onClick={() =>
              poll.mutate(undefined, {
                onSuccess: (r) => setNotice({ tone: 'success', text: r.summary ? `Checked: ${r.summary.received} found, ${r.summary.newEvents} new.` : r.queued ? 'Check queued.' : 'A check is already queued.' }),
                onError: fail,
              })
            }
          >
            <RefreshCw className="size-3.5" aria-hidden /> Check for missed leads now
          </Button>
        )}
      </div>
    </Card>
  );
}

function AddSourceDialog({ open, onClose, onSecret }: { open: boolean; onClose: () => void; onSecret: (key: string, source: LeadSourceDto) => void }) {
  const create = useCreateLeadSource();
  const integrations = useIntegrationStatus();
  const googleAccounts = useProviderAccounts('google', open);
  const [type, setType] = useState<'WEBSITE_FORM' | 'GOOGLE_ADS_LEAD_FORM' | 'META_LEAD_AD'>('WEBSITE_FORM');
  const [name, setName] = useState('');
  const [origins, setOrigins] = useState('');
  const [requireConsent, setRequireConsent] = useState(false);
  const [consentText, setConsentText] = useState('');
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [integrationId, setIntegrationId] = useState<string | null>(null);
  const [pageIds, setPageIds] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const metaConnections = (integrations.data ?? []).find((p) => p.provider === 'META_ADS')?.connections.filter((c) => c.status === 'ACTIVE') ?? [];
  const pages = useMetaPages(type === 'META_LEAD_AD' ? integrationId : null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    const body =
      type === 'WEBSITE_FORM'
        ? { type, name, allowedOrigins: origins.split(/[\s,]+/).filter(Boolean), requireConsent, consentText: consentText || undefined }
        : type === 'GOOGLE_ADS_LEAD_FORM'
          ? { type, name, adAccountIds: accountIds }
          : { type, name, integrationId: integrationId ?? '', pageIds };
    const result = validateForm(createLeadSourceSchema, body);
    if (result.errors) return setErrors(result.errors);
    setErrors({});
    create.mutate(result.data as unknown as Record<string, unknown>, {
      onSuccess: (r) => {
        onClose();
        setName('');
        if (r.webhookKey) onSecret(r.webhookKey, r.source);
      },
      onError: (error) => {
        const { fields, message: text } = apiFormErrors(error);
        setErrors(fields);
        setMessage(text);
      },
    });
  };

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <Dialog open={open} onClose={onClose} title="Add a lead source">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {message && <Alert tone="danger">{message}</Alert>}
        <Field label="Type">
          {(field) => (
            <Select {...field} value={type} onChange={(e) => setType(e.target.value as typeof type)}>
              <option value="WEBSITE_FORM">Website form</option>
              <option value="GOOGLE_ADS_LEAD_FORM">Google Ads lead forms</option>
              <option value="META_LEAD_AD">Meta lead ads (Facebook & Instagram)</option>
            </Select>
          )}
        </Field>
        <Field label="Name" error={errors.name}>
          {(field) => <Input {...field} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Website contact form" />}
        </Field>
        {type === 'WEBSITE_FORM' && (
          <>
            <Field label="Allowed websites" error={errors['allowedOrigins.0'] ?? errors.allowedOrigins} hint="Origins that may submit from a browser, e.g. https://www.example.com (comma separated).">
              {(field) => <Input {...field} value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://www.example.com" />}
            </Field>
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" className="size-4 accent-primary" checked={requireConsent} onChange={(e) => setRequireConsent(e.target.checked)} />
              Require marketing consent to submit
            </label>
            <Field label="Consent wording (stored with each lead)">
              {(field) => <Input {...field} value={consentText} onChange={(e) => setConsentText(e.target.value)} />}
            </Field>
          </>
        )}
        {type === 'GOOGLE_ADS_LEAD_FORM' && (
          <fieldset>
            <legend className="text-sm font-medium text-foreground">Poll these accounts through the API (optional)</legend>
            <p className="mb-2 text-xs text-muted">Webhooks work without this. Polling catches deliveries the webhook missed.</p>
            {(googleAccounts.data ?? []).filter((a) => a.selected).map((a) => (
              <label key={a.id} className="flex items-center gap-2 py-1 text-sm text-foreground">
                <input type="checkbox" className="size-4 accent-primary" checked={accountIds.includes(a.id)} onChange={() => setAccountIds((l) => toggle(l, a.id))} />
                {a.name} <span className="text-xs text-muted">{a.externalId}</span>
              </label>
            ))}
            {!(googleAccounts.data ?? []).some((a) => a.selected) && <p className="text-sm text-muted">No synchronized Google Ads accounts.</p>}
          </fieldset>
        )}
        {type === 'META_LEAD_AD' && (
          <>
            <Field label="Meta connection" error={errors.integrationId}>
              {(field) => (
                <Select {...field} value={integrationId ?? ''} onChange={(e) => setIntegrationId(e.target.value || null)}>
                  <option value="">Select a connection</option>
                  {metaConnections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {metaConnections.length === 0 && (
              <Alert tone="info">
                Connect Meta first under <Link href="/workspace/integrations/meta" className="text-primary hover:underline">Integrations</Link>. Lead Ads also needs the leads_retrieval and Page permissions (see docs/META_LEAD_ADS_INGESTION.md).
              </Alert>
            )}
            {integrationId && (
              <fieldset>
                <legend className="mb-1 text-sm font-medium text-foreground">Facebook Pages</legend>
                {pages.isPending ? (
                  <p className="text-sm text-muted">Loading Pages…</p>
                ) : pages.error ? (
                  <Alert tone="warning">{pages.error instanceof ApiError ? pages.error.message : 'Could not load Pages'}</Alert>
                ) : (
                  (pages.data ?? []).map((p) => (
                    <label key={p.id} className="flex items-center gap-2 py-1 text-sm text-foreground">
                      <input type="checkbox" className="size-4 accent-primary" disabled={Boolean(p.linkedSourceId) || !p.canRetrieveLeads} checked={pageIds.includes(p.id)} onChange={() => setPageIds((l) => toggle(l, p.id))} />
                      {p.name}
                      {p.linkedSourceId && <span className="text-xs text-muted">(already linked)</span>}
                      {!p.canRetrieveLeads && <span className="text-xs text-warning">(needs the Advertise task)</span>}
                    </label>
                  ))
                )}
              </fieldset>
            )}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending}>
            Add source
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function EventsTable() {
  const [status, setStatus] = useState('FAILED');
  const [page, setPage] = useState(1);
  const events = useIngestionEvents({ statuses: status || undefined, page });
  const retry = useRetryEvent();
  const pagination = events.data?.meta?.pagination;
  return (
    <Card className="mt-6">
      <CardHeader
        title="Ingestion log"
        description="Every delivery is stored before processing, so nothing is lost if a worker restarts. Errors contain no personal data."
        action={
          <Select aria-label="Event status" className="w-36" value={status} onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}>
            <option value="">All</option>
            {INGESTION_EVENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s.charAt(0) + s.slice(1).toLowerCase()}
              </option>
            ))}
          </Select>
        }
      />
      {events.isPending ? (
        <TableSkeleton rows={3} />
      ) : events.error ? (
        <ErrorState error={events.error} onRetry={() => events.refetch()} />
      ) : events.data.data.events.length === 0 ? (
        <EmptyState title={status === 'FAILED' ? 'No failed deliveries' : 'No deliveries'} className="py-8" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-xs text-muted">
              <tr>
                <th scope="col" className="px-5 py-2 text-left font-medium">Received</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">Source</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">Result / error</th>
                <th scope="col" className="px-5 py-2 text-right font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.data.data.events.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap px-5 py-2.5">{dateTime(e.receivedAt)}<span className="block text-xs text-subtle">{e.channel}{e.attempts > 1 ? ` · ${e.attempts} attempts` : ''}</span></td>
                  <td className="px-3 py-2.5">{e.sourceName ?? sourceLabel(e.sourceType)}</td>
                  <td className="px-3 py-2.5"><Badge tone={EVENT_TONES[e.status]}>{e.status.charAt(0) + e.status.slice(1).toLowerCase()}</Badge></td>
                  <td className="max-w-md px-3 py-2.5 text-muted">
                    {e.lastError ? <span className="text-danger">{e.lastError.message}</span> : e.outcome ? e.outcome.replace(/_/g, ' ') : '—'}
                    {e.leadId && (
                      <Link href={`/crm/leads/${e.leadId}`} className="ml-2 text-primary hover:underline">
                        View lead
                      </Link>
                    )}
                  </td>
                  <td className="px-5 py-2.5 text-right">
                    {e.status === 'FAILED' && (
                      <Button variant="secondary" size="sm" loading={retry.isPending && retry.variables === e.id} onClick={() => retry.mutate(e.id)}>
                        Retry
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pagination && pagination.totalPages > 1 && (
        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <Button variant="secondary" size="sm" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}
    </Card>
  );
}

function StatusLine({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-2 text-sm">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}
      <span className="text-foreground">{children}</span>
    </li>
  );
}

export function LeadSourcesPage() {
  const { can } = useWorkspace();
  const status = useLeadSources();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ key: string; source: LeadSourceDto } | null>(null);
  if (!can('leads:read')) return <NoLeadAccess />;
  const data = status.data;

  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Lead sources"
        description="Where individual leads come from, and whether deliveries are arriving."
        actions={
          can('lead_sources:manage') ? (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" aria-hidden /> Add source
            </Button>
          ) : undefined
        }
      />
      <LeadsTabs />
      {status.error && !data ? (
        <Card>
          <ErrorState error={status.error} onRetry={() => status.refetch()} />
        </Card>
      ) : !data ? (
        <Card>
          <TableSkeleton rows={4} />
        </Card>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-1 gap-5 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Ingestion" description={`Last successful import: ${data.lastSuccessfulImportAt ? dateTime(data.lastSuccessfulImportAt) : 'never'}`} />
              <dl className="grid grid-cols-3 gap-3 p-5 text-sm sm:grid-cols-6">
                {INGESTION_EVENT_STATUSES.map((s) => (
                  <div key={s}>
                    <dt className="text-xs text-muted">{s.charAt(0) + s.slice(1).toLowerCase()}</dt>
                    <dd className={cn('text-lg font-semibold tabular-nums', s === 'FAILED' && data.counts[s] ? 'text-danger' : 'text-foreground')}>{data.counts[s]}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card>
              <CardHeader title="Server configuration" />
              <ul className="space-y-2 p-5">
                <StatusLine ok={data.backgroundProcessingAvailable}>{data.backgroundProcessingAvailable ? 'Background worker queue available' : 'No Redis: provider deliveries are processed in the API process'}</StatusLine>
                <StatusLine ok={data.webhooks.meta.configured}>{data.webhooks.meta.configured ? 'Meta webhook ready' : `Meta webhook: ${data.webhooks.meta.reason}`}</StatusLine>
                <li className="text-xs text-muted">Raw provider data is kept for {data.rawPayloadRetentionDays} days.</li>
              </ul>
              {data.webhooks.meta.configured && can('lead_sources:manage') && (
                <div className="px-5 pb-5">
                  <CopyField label="Meta callback URL (app dashboard → Webhooks → Page)" value={data.webhooks.meta.callbackUrl} />
                </div>
              )}
            </Card>
          </div>

          {data.sources.length === 0 ? (
            <Card>
              <EmptyState
                icon={Plug}
                title="No lead sources yet"
                description="Add a website form, connect Google Ads lead forms, or link Facebook Pages for Meta lead ads. Manual entry needs no setup."
                action={
                  can('lead_sources:manage') ? (
                    <Button size="sm" onClick={() => setAdding(true)}>
                      Add a source
                    </Button>
                  ) : (
                    <ButtonLink href="/crm/leads" variant="secondary" size="sm">
                      Back to leads
                    </ButtonLink>
                  )
                }
              />
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              {data.sources.map((s) => (
                <SourceCard key={s.id} source={s} onSecret={(key, source) => setSecret({ key, source })} />
              ))}
            </div>
          )}
          {can('leads:manage') && <EventsTable />}
        </>
      )}
      <AddSourceDialog open={adding} onClose={() => setAdding(false)} onSecret={(key, source) => setSecret({ key, source })} />
      <Dialog open={Boolean(secret)} onClose={() => setSecret(null)} title="Google Ads webhook details" description="Copy the key now. It is shown only once.">
        {secret && (
          <div className="space-y-4">
            <CopyField label="Webhook URL" value={secret.source.endpointUrl ?? ''} />
            <CopyField label="Key" value={secret.key} />
            <Alert tone="info">In Google Ads, open the lead form asset → Lead delivery options → Webhook integration, paste both, and click “Send test data”. The test appears here as a test delivery without creating a lead.</Alert>
            <div className="flex justify-end">
              <Button onClick={() => setSecret(null)}>Done</Button>
            </div>
          </div>
        )}
      </Dialog>
    </PageContainer>
  );
}
