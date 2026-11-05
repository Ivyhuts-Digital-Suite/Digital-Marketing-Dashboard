'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProviderSlug } from '@mp/shared';
import type { AdAccountDto, ConnectStartDto, IntegrationCatalogEntryDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';

const ACTIVE_STATES = new Set(['SYNCHRONIZING']);

function isBusy(providers: IntegrationCatalogEntryDto[] | undefined) {
  return providers?.some((p) => p.connections.some((c) => ACTIVE_STATES.has(c.connectionState) || c.accountSync.status === 'RUNNING'));
}

/** Integration status for the active organization; polls while any sync is running. */
export function useIntegrationStatus() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'integrations'),
    queryFn: () => apiRequest<{ providers: IntegrationCatalogEntryDto[] }>('/integrations/status', { organizationId: organization.id }),
    select: (data) => data.providers,
    enabled: can('integrations:read'),
    refetchInterval: (query) => (isBusy(query.state.data?.providers) ? 4_000 : false),
  });
}

export function useProviderAccounts(slug: ProviderSlug, enabled = true) {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'integration-accounts', slug),
    queryFn: () => apiRequest<{ accounts: AdAccountDto[] }>(`/integrations/${slug}/accounts`, { organizationId: organization.id }),
    select: (data) => data.accounts,
    enabled: enabled && can('integrations:read'),
    refetchInterval: (query) =>
      query.state.data?.accounts.some((a) => Object.values(a.sync).some((s) => s?.status === 'RUNNING' || s?.status === 'QUEUED'))
        ? 4_000
        : false,
  });
}

function useInvalidateIntegrations() {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === organization.id && String(q.queryKey[2]).startsWith('integration'),
    });
}

/** Starts OAuth: the API returns the consent URL and the browser navigates to it. */
export function useConnect(slug: ProviderSlug) {
  const { organization } = useWorkspace();
  return useMutation({
    mutationFn: (integrationId?: string) =>
      apiRequest<ConnectStartDto>(`/integrations/${slug}/connect`, {
        method: 'POST',
        body: integrationId ? { integrationId } : {},
        organizationId: organization.id,
      }),
    onSuccess: ({ authorizationUrl }) => {
      window.location.assign(authorizationUrl);
    },
  });
}

export function useSelectAccounts(slug: ProviderSlug) {
  const { organization } = useWorkspace();
  const invalidate = useInvalidateIntegrations();
  return useMutation({
    mutationFn: (body: { integrationId: string; accountIds: string[] }) =>
      apiRequest<{ accounts: AdAccountDto[]; initialSync: 'queued' | 'unavailable' }>(`/integrations/${slug}/accounts/select`, {
        method: 'POST',
        body,
        organizationId: organization.id,
      }),
    onSuccess: invalidate,
  });
}

export function useRequestSync(slug: ProviderSlug) {
  const { organization } = useWorkspace();
  const invalidate = useInvalidateIntegrations();
  return useMutation({
    mutationFn: (body: { integrationId: string; scope?: 'accounts' | 'resources'; accountIds?: string[] }) =>
      apiRequest<{ queued: number; alreadyQueued: number }>(`/integrations/${slug}/sync`, {
        method: 'POST',
        body,
        organizationId: organization.id,
      }),
    onSuccess: invalidate,
  });
}

export function useDisconnect() {
  const { organization } = useWorkspace();
  const invalidate = useInvalidateIntegrations();
  return useMutation({
    mutationFn: (integrationId: string) =>
      apiRequest(`/integrations/${integrationId}/disconnect`, { method: 'POST', organizationId: organization.id }),
    onSuccess: invalidate,
  });
}
