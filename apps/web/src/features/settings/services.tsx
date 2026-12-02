'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cable, CircleCheck, KeyRound, ShieldCheck, TriangleAlert } from 'lucide-react';
import { InsightIntegrationCard } from '@/features/insight/settings-card';
import { IntegrationHealthPanel } from '@/features/research/integration-health';
import { AI_PROVIDER_LABELS, AI_PROVIDERS, SERVICE_DEFINITIONS, SERVICE_GROUPS, SERVICE_STATE_LABELS, aiServiceKey, type AiProviderId, type ServiceDef, type ServiceKey, type ServiceState } from '@mp/shared';
import type { ProviderHealthDto, ProviderUsageDto, ServiceConfigDto, ServiceSettingsDto, ServiceTestResultDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';

const STATE_TONE: Record<ServiceState, BadgeTone> = { NOT_CONFIGURED: 'neutral', CONFIGURED: 'warning', VERIFIED: 'success', ERROR: 'danger' };
const when = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

const settingsKey = (orgId: string, ...parts: unknown[]) => orgKey(orgId, 'settings-services', ...parts);

function useSettings() {
  const { organization, can } = useWorkspace();
  return useQuery({ queryKey: settingsKey(organization.id), queryFn: () => apiRequest<ServiceSettingsDto>('/settings/services', { organizationId: organization.id }), enabled: can('settings:services_manage') });
}

/** Any change here can alter what the AI, research and media features use, so all organization data is refreshed. */
function useServiceActions() {
  const { organization } = useWorkspace();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: orgKey(organization.id) });
  const call = <T,>(path: string, method: 'PUT' | 'POST' | 'DELETE', body?: unknown) => apiRequest<T>(path, { method, body, organizationId: organization.id });
  return {
    save: useMutation({ mutationFn: (v: { service: ServiceKey; values: Record<string, string>; secrets: Record<string, string | null> }) => call(`/settings/services/${v.service}`, 'PUT', { values: v.values, secrets: v.secrets }), onSuccess: refresh }),
    remove: useMutation({ mutationFn: (service: ServiceKey) => call(`/settings/services/${service}`, 'DELETE'), onSuccess: refresh }),
    test: useMutation({ mutationFn: (service: ServiceKey) => call<{ result: ServiceTestResultDto }>(`/settings/services/${service}/test`, 'POST'), onSuccess: refresh }),
    activate: useMutation({ mutationFn: (provider: AiProviderId) => call('/settings/services/ai/active-provider', 'POST', { provider }), onSuccess: refresh }),
    models: useMutation({ mutationFn: (provider: AiProviderId) => apiRequest<{ models: string[] }>(`/settings/services/ai/${provider}/models`, { organizationId: organization.id }) }),
  };
}

function ServiceCard({ def, dto, active, onActivate, activating }: { def: ServiceDef; dto: ServiceConfigDto; active?: boolean; onActivate?: () => void; activating?: boolean }) {
  const actions = useServiceActions();
  const [values, setValues] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ServiceTestResultDto | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const isAi = def.key.startsWith('ai.');
  const provider = isAi ? (def.key.slice(3) as AiProviderId) : null;
  const dirty = Object.keys(values).length > 0 || Object.values(secrets).some((v) => v.length > 0);
  const current = (key: string) => dto.fields.find((f) => f.key === key);
  const missingRequired = def.fields.filter((f) => f.required && !(f.secret ? secrets[f.key] || current(f.key)?.set : (values[f.key] ?? current(f.key)?.value))).map((f) => f.label);
  const complete = dto.state !== 'NOT_CONFIGURED';

  const save = async () => {
    setResult(null);
    await actions.save.mutateAsync({ service: def.key, values, secrets: Object.fromEntries(Object.entries(secrets).filter(([, v]) => v.length > 0)) });
    setValues({});
    setSecrets({});
  };
  const datalistId = `models-${def.key}`;

  return (
    <Card className="flex flex-col" data-service={def.key}>
      <div className="flex flex-wrap items-start justify-between gap-2 p-5 pb-3">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
            {def.label}
            {active && <Badge tone="primary">Active provider</Badge>}
          </h3>
          <p className="mt-1 text-sm text-muted">{def.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={STATE_TONE[dto.state]}>{SERVICE_STATE_LABELS[dto.state]}</Badge>
          {dto.source === 'environment' && <Badge>Server default</Badge>}
        </div>
      </div>

      {dto.source === 'environment' && <p className="px-5 text-xs text-muted">Configured on the server. Saving values here gives your organization its own configuration, which then replaces the server default.</p>}

      <form
        className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && !missingRequired.length) void save().catch(() => undefined);
        }}
      >
        {def.fields.map((f) => {
          const c = current(f.key);
          return (
            <Field key={f.key} label={f.label} hint={f.secret ? (c?.set ? `Saved: ${c.masked}. Enter a new value to replace it.` : (f.help ?? 'Stored encrypted; never shown again.')) : f.help} className={f.key === 'provider' || f.type === 'url' ? 'sm:col-span-2' : ''}>
              {(p) =>
                f.type === 'select' ? (
                  <Select {...p} value={values[f.key] ?? c?.value ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}>
                    <option value="">Select…</option>
                    {f.options?.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </Select>
                ) : f.secret ? (
                  <Input {...p} type="password" autoComplete="new-password" spellCheck={false} placeholder={c?.set ? '••••••••' : 'Paste the value'} value={secrets[f.key] ?? ''} onChange={(e) => setSecrets({ ...secrets, [f.key]: e.target.value })} />
                ) : (
                  <Input {...p} type={f.type === 'url' ? 'url' : 'text'} autoComplete="off" spellCheck={false} list={f.key === 'model' ? datalistId : undefined} value={values[f.key] ?? c?.value ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                )
              }
            </Field>
          );
        })}
        {provider && <datalist id={datalistId}>{models.map((m) => <option key={m} value={m} />)}</datalist>}
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <Button type="submit" size="sm" loading={actions.save.isPending} disabled={!dirty || missingRequired.length > 0}>
            Save
          </Button>
          {def.testable && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={actions.test.isPending}
              disabled={!complete || dirty}
              title={dirty ? 'Save your changes first' : undefined}
              onClick={async () => setResult((await actions.test.mutateAsync(def.key)).result)}
            >
              Test connection
            </Button>
          )}
          {provider && dto.source === 'organization' && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              loading={actions.models.isPending}
              onClick={async () => setModels((await actions.models.mutateAsync(provider).catch(() => ({ models: [] as string[] }))).models)}
            >
              Load available models
            </Button>
          )}
          {onActivate && !active && (
            <Button type="button" size="sm" variant="secondary" loading={activating} disabled={dto.state === 'NOT_CONFIGURED' || dirty} onClick={onActivate}>
              Use this provider
            </Button>
          )}
          {dto.source === 'organization' && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ml-auto text-danger"
              loading={actions.remove.isPending}
              onClick={() => {
                if (window.confirm(`Remove the saved ${def.label} configuration? Features that use it will stop working until it is configured again.`)) void actions.remove.mutateAsync(def.key);
              }}
            >
              Disconnect
            </Button>
          )}
        </div>
        {missingRequired.length > 0 && dirty && <p className="text-xs text-muted sm:col-span-2">Still needed: {missingRequired.join(', ')}.</p>}
      </form>

      {(actions.save.error || actions.test.error || actions.remove.error || actions.activate.error) && <Alert tone="danger" className="mx-5 mb-4" title={(actions.save.error ?? actions.test.error ?? actions.remove.error ?? actions.activate.error)!.message} />}
      {(result || dto.lastTest) && (
        <div className="border-t border-border px-5 py-3 text-xs">
          {(() => {
            const t = result ? { ok: result.ok, message: result.message, at: null as string | null } : { ok: dto.lastTest!.ok, message: dto.lastTest!.message, at: dto.lastTest!.at };
            return (
              <p className={t.ok ? 'text-success' : 'text-danger'} role="status">
                {t.ok ? <CircleCheck className="mr-1 inline size-3.5" aria-hidden /> : <TriangleAlert className="mr-1 inline size-3.5" aria-hidden />}
                {t.message}
                {t.at ? ` · tested ${when(t.at)}` : ''}
                {result ? ` · ${result.latencyMs} ms` : ''}
              </p>
            );
          })()}
        </div>
      )}
      <p className="mt-auto border-t border-border bg-surface-muted px-5 py-2 text-xs text-muted">What “Verified” means: {def.testNote}</p>
    </Card>
  );
}

function HealthPanel() {
  const { organization } = useWorkspace();
  const q = useQuery({ queryKey: settingsKey(organization.id, 'health'), queryFn: () => apiRequest<{ health: ProviderHealthDto[]; usage: ProviderUsageDto[]; unavailableReason: string | null }>('/settings/services/ai/health', { organizationId: organization.id }) });
  if (q.isPending) return <LoadingState />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">AI provider health and usage</caption>
        <thead className="text-left text-xs text-subtle">
          <tr>
            <th className="px-5 py-2 font-medium">Provider</th>
            <th className="px-3 py-2 font-medium">State</th>
            <th className="px-3 py-2 font-medium">Model</th>
            <th className="px-3 py-2 font-medium">Last test</th>
          </tr>
        </thead>
        <tbody>
          {q.data.health.map((h) => (
            <tr key={h.provider} className="border-t border-border">
              <td className="px-5 py-2 font-medium text-foreground">
                {AI_PROVIDER_LABELS[h.provider]} {h.active && <Badge tone="primary">Active</Badge>}
              </td>
              <td className="px-3 py-2">
                <Badge tone={STATE_TONE[h.state]}>{SERVICE_STATE_LABELS[h.state]}</Badge>
              </td>
              <td className="px-3 py-2 text-muted">{h.model ?? '—'}</td>
              <td className="px-3 py-2 text-muted">{h.lastTest ? `${h.lastTest.ok ? 'Passed' : 'Failed'} · ${when(h.lastTest.at)}` : 'Never tested'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="border-t border-border px-5 py-3">
        <h4 className="text-xs font-medium text-subtle">Usage, last 30 days</h4>
        {q.data.usage.length === 0 ? (
          <p className="mt-1 text-sm text-muted">No AI runs yet.</p>
        ) : (
          <ul className="mt-1 space-y-0.5 text-sm text-muted">
            {q.data.usage.map((u) => (
              <li key={`${u.provider}:${u.model}`}>
                {u.provider} · {u.model}: {u.tasks} run(s), {(u.inputTokens + u.outputTokens).toLocaleString()} tokens{u.failed ? `, ${u.failed} failed` : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

export function ServiceSettingsPage() {
  const { can } = useWorkspace();
  const settings = useSettings();
  const actions = useServiceActions();
  const byKey = useMemo(() => new Map((settings.data?.services ?? []).map((s) => [s.service, s])), [settings.data]);

  if (!can('settings:services_manage'))
    return (
      <PageContainer>
        <EmptyState title="Integration & AI settings are for administrators" description="Ask an owner or administrator of this organization to change AI providers and service credentials." />
      </PageContainer>
    );
  if (settings.isPending)
    return (
      <PageContainer>
        <LoadingState />
      </PageContainer>
    );
  if (settings.error)
    return (
      <PageContainer>
        <ErrorState error={settings.error} onRetry={() => settings.refetch()} />
      </PageContainer>
    );
  const data = settings.data;
  const effective = data.effectiveAi;

  return (
    <PageContainer>
      <PageHeader title="Integration & AI settings" description="Choose the one AI provider your organization uses and manage the credentials of research, media and advertising services. Keys are encrypted and never shown again." />
      {!data.vaultReady && (
        <Alert tone="danger" className="mb-6" title="Credentials cannot be stored on this server">
          The server has no encryption key (TOKEN_ENCRYPTION_KEY), so dashboard-managed secrets are refused. Ask whoever operates the deployment to set it.
        </Alert>
      )}
      <Alert tone="info" className="mb-6" title="Infrastructure secrets are not managed here">
        Database and Redis connections, signing secrets, the encryption master key and deployment credentials stay in the server environment. Only external service credentials are entered on this page.
      </Alert>

      <IntegrationHealthPanel showHistory />

      {SERVICE_GROUPS.map((group) => {
        // Ivyhuts Insight has its own card: datasets, synchronization and freshness belong with its settings.
        const defs = (Object.values(SERVICE_DEFINITIONS) as ServiceDef[]).filter((d) => d.group === group && d.key !== 'ai' && d.key !== 'insightApi');
        return (
          <section key={group} className="mb-10" aria-labelledby={`g-${group}`}>
            <h2 id={`g-${group}`} className="mb-3 flex items-center gap-2 text-base font-semibold text-foreground">
              {group === 'AI' ? <KeyRound className="size-4" aria-hidden /> : group === 'Advertising' ? <Cable className="size-4" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
              {group === 'AI' ? 'AI provider' : group}
            </h2>
            {group === 'Research' && <InsightIntegrationCard />}
            {group === 'AI' && (
              <>
                <Card className="mb-4 p-5">
                  <p className="text-sm text-foreground">
                    <strong>Every agent, workflow and Marketing Chat uses one provider at a time.</strong> If it fails you see the error — nothing is silently sent to another provider. Switching keeps all earlier conversations, strategies and content.
                  </p>
                  <p className="mt-2 text-sm" data-testid="effective-ai">
                    {effective.provider ? (
                      <>
                        Currently active: <strong>{effective.provider === 'test' ? 'Test provider (not real AI)' : AI_PROVIDER_LABELS[effective.provider]}</strong> · model <strong>{effective.model}</strong> ·{' '}
                        {effective.source === 'environment' ? 'server default' : 'your organization’s configuration'}
                      </>
                    ) : (
                      <span className="text-warning">No usable AI provider: {effective.reason ?? 'select and configure one below.'}</span>
                    )}
                  </p>
                </Card>
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  {AI_PROVIDERS.map((p) => {
                    const def = SERVICE_DEFINITIONS[aiServiceKey(p)];
                    const dto = byKey.get(def.key);
                    return dto ? <ServiceCard key={p} def={def} dto={dto} active={data.activeAiProvider === p} onActivate={() => actions.activate.mutate(p)} activating={actions.activate.isPending} /> : null;
                  })}
                </div>
                <h3 className="mb-2 mt-6 text-sm font-semibold text-foreground">Provider health</h3>
                <HealthPanel />
              </>
            )}
            {group !== 'AI' && (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {defs.map((d) => {
                  const dto = byKey.get(d.key);
                  return dto ? <ServiceCard key={d.key} def={d} dto={dto} /> : null;
                })}
              </div>
            )}
            {group === 'Advertising' && (
              <Card className="mt-4 p-5 text-sm text-muted">
                <p>
                  Register these URLs in your Google and Meta apps. Connected accounts, account selection and sync are managed in{' '}
                  <Link href="/workspace/integrations" className="text-primary hover:underline">
                    Integrations
                  </Link>
                  .
                </p>
                <dl className="mt-3 space-y-1">
                  <div><dt className="inline font-medium text-foreground">Google OAuth redirect URI: </dt><dd className="inline break-all">{data.deployment.googleRedirectUri}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Meta OAuth redirect URI: </dt><dd className="inline break-all">{data.deployment.metaRedirectUri}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Meta lead webhook URL: </dt><dd className="inline break-all">{data.deployment.metaWebhookUrl}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Webhook verify token: </dt><dd className="inline">{data.deployment.metaWebhookVerifyTokenSet ? 'set on the server (deployment setting)' : 'not set — the server operator must set META_WEBHOOK_VERIFY_TOKEN'}</dd></div>
                </dl>
              </Card>
            )}
            {group === 'Media' && <p className="mt-3 text-xs text-muted">Without object storage, files are kept in the server’s local directory (development or a single server). Local storage needs no credentials.</p>}
          </section>
        );
      })}
    </PageContainer>
  );
}
