import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { INTEGRATION_REGISTRY, isServiceKey, PERMISSIONS, type IntegrationRegistryEntry, type ServiceKey } from '@mp/shared';
import type { IntegrationHealthDto, IntegrationHistoryItemDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { requirePermission } from '../../middleware/require-permission';
import { AuditLogModel } from '../audit/audit-log.model';
import { IntegrationModel } from '../integrations/models/integration.model';
import { UserModel } from '../users/user.model';
import { ServiceConfigModel } from './models';

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const P = PERMISSIONS;

/**
 * One view of every external connection the platform knows about, built from what already exists:
 * the credential vault's service records (state, last test, last success, last error) and the OAuth
 * account connections (status, scopes, sync health). Planned integrations are listed as not built.
 * Nothing here reads or returns a credential: only states, timestamps, generic messages and scopes.
 */
export class IntegrationHealthService {
  constructor(private readonly ctx: AppContext) {}

  async registry(org: Types.ObjectId): Promise<IntegrationHealthDto[]> {
    const [settings, stored, connections] = await Promise.all([
      this.ctx.services.list(org),
      // `secrets` is never selected by default; only these health fields are read.
      ServiceConfigModel.find({ organizationId: org }, { service: 1, lastSuccessAt: 1, lastError: 1 }).lean<Array<{ service: ServiceKey; lastSuccessAt?: Date | null; lastError?: { at: Date; category: string | null; message: string } | null }>>(),
      IntegrationModel.find({ organizationId: org, status: { $ne: 'DISCONNECTED' } }, { provider: 1, displayName: 1, status: 1, scopes: 1, lastSyncedAt: 1, 'accountSync.lastSuccessfulAt': 1, lastError: 1 }).lean<ConnectionRow[]>(),
    ]);
    const meta = new Map(stored.map((s) => [s.service, s]));
    return INTEGRATION_REGISTRY.map((entry) => this.entryHealth(entry, settings.services, meta, connections));
  }

  private entryHealth(entry: IntegrationRegistryEntry, services: Awaited<ReturnType<ServiceConfigServiceList>>['services'], meta: Map<ServiceKey, { lastSuccessAt?: Date | null; lastError?: { at: Date; category: string | null; message: string } | null }>, connections: ConnectionRow[]): IntegrationHealthDto {
    const base = { entry, connections: null as IntegrationHealthDto['connections'], setupPath: null as string | null };
    if (entry.kind === 'planned') return { ...base, availability: 'planned', state: 'NOT_BUILT', source: 'none', lastSuccessAt: null, lastError: null, lastTest: null };
    if (entry.kind === 'service' && entry.ref && isServiceKey(entry.ref)) {
      const s = services.find((x) => x.service === entry.ref);
      const m = meta.get(entry.ref as ServiceKey);
      return {
        ...base, availability: 'available', state: s?.state ?? 'NOT_CONFIGURED', source: s?.source ?? 'none', setupPath: '/workspace/service-settings',
        lastSuccessAt: iso(m?.lastSuccessAt ?? (s?.lastTest?.ok ? new Date(s.lastTest.at) : null)),
        lastError: m?.lastError ? { at: iso(m.lastError.at)!, category: m.lastError.category, message: m.lastError.message } : null,
        lastTest: s?.lastTest ? { at: s.lastTest.at, ok: s.lastTest.ok, message: s.lastTest.message } : null,
      };
    }
    const mine = connections.filter((c) => c.provider === entry.ref);
    const list = mine.map((c) => ({ id: String(c._id), name: String(c.displayName), state: String(c.status), lastSuccessAt: iso(c.accountSync?.lastSuccessfulAt ?? c.lastSyncedAt ?? null), lastError: c.lastError?.message?.slice(0, 300) ?? null, scopes: c.scopes ?? [] }));
    const healthy = list.filter((c) => c.state === 'ACTIVE' && !c.lastError);
    const failing = list.filter((c) => c.state === 'ERROR' || c.state === 'REAUTH_REQUIRED' || c.lastError);
    const success = list.map((c) => c.lastSuccessAt).filter(Boolean).sort().at(-1) ?? null;
    const err = mine.find((c) => c.lastError);
    return {
      ...base, availability: 'available', source: 'organization', setupPath: '/workspace/integrations', connections: list, lastSuccessAt: success, lastTest: null,
      state: !list.length ? 'NOT_CONFIGURED' : healthy.length ? 'VERIFIED' : failing.length ? 'ERROR' : 'CONFIGURED',
      lastError: err?.lastError ? { at: iso(err.lastError.occurredAt)!, category: String(err.lastError.code ?? ''), message: err.lastError.message.slice(0, 300) } : null,
    };
  }

  /** Who changed or tested a service and when. Field names only; values are never in the audit trail. */
  async history(org: Types.ObjectId, service: ServiceKey): Promise<IntegrationHistoryItemDto[]> {
    const rows = await AuditLogModel.find({ organizationId: org, resourceType: 'ServiceConfig', 'metadata.service': service }).sort({ createdAt: -1 }).limit(50).lean<Array<{ _id: Types.ObjectId; action: string; createdAt: Date; actorUserId: Types.ObjectId | null; metadata: Record<string, unknown> }>>();
    const ids = [...new Set(rows.map((r) => r.actorUserId).filter(Boolean).map(String))];
    const users = ids.length ? await UserModel.find({ _id: { $in: ids } }, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>() : [];
    const name = new Map(users.map((u) => [String(u._id), u.name]));
    return rows.map((r) => ({
      id: String(r._id), action: r.action, at: iso(r.createdAt)!, actor: r.actorUserId ? (name.get(String(r.actorUserId)) ?? null) : null,
      detail: [
        ...((r.metadata.changedFields as string[] | undefined) ?? []).map((f) => `set ${f}`),
        ...((r.metadata.clearedFields as string[] | undefined) ?? []).map((f) => `cleared ${f}`),
        ...(typeof r.metadata.ok === 'boolean' ? [r.metadata.ok ? 'test passed' : `test failed${r.metadata.category ? ` (${String(r.metadata.category)})` : ''}`] : []),
      ],
    }));
  }
}
type ServiceConfigServiceList = AppContext['services']['list'];
/** The connection fields health needs (never tokens or credentials). */
interface ConnectionRow {
  _id: Types.ObjectId;
  provider: string;
  displayName: string;
  status: string;
  scopes?: string[];
  lastSyncedAt?: Date | null;
  accountSync?: { lastSuccessfulAt?: Date | null } | null;
  lastError?: { code?: string; message: string; occurredAt: Date } | null;
}

const serviceParam = z.object({ service: z.string().refine(isServiceKey, 'Unknown service') }).strict();

/** /api/v1/integration-health: connection health for members who can see integrations; history for administrators. */
export function createIntegrationHealthRouter(ctx: AppContext) {
  const service = new IntegrationHealthService(ctx);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/', requirePermission(P.INTEGRATIONS_READ), async (req, res) => sendSuccess(res, { items: await service.registry(requireTenant(req).organizationId) }));
  router.get('/:service/history', requirePermission(P.SETTINGS_SERVICES_MANAGE), async (req, res) => {
    const p = input.params(req, serviceParam);
    if (!isServiceKey(p.service)) throw Errors.notFound('Service');
    sendSuccess(res, { items: await service.history(requireTenant(req).organizationId, p.service) });
  });
  return { router, service };
}
