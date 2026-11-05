import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Logger } from '../logger';

/** Deterministic JSON (sorted keys) so equal filters always produce the same cache key. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Redis cache for analytics responses.
 *
 * Keys: `analytics:v1:{organizationId}:{orgVersion}:{namespace}:{sha256(params)}` where params
 * contain every filter (date range, providers, accounts, currency, sort, page…). The
 * organization ID always comes from the verified tenant context, so one organization can
 * never address another's entries.
 *
 * Invalidation: completing a sync (or changing conversion settings) increments the
 * organization's version; old entries become unreachable and expire with their TTL.
 * Without Redis (or with TTL 0) every call computes directly. Redis errors never fail a
 * request — they fall back to computing.
 */
export class AnalyticsCache {
  constructor(
    private readonly redis: Redis | undefined,
    private readonly ttlSeconds: number,
    private readonly logger: Logger,
  ) {}

  get enabled(): boolean {
    return Boolean(this.redis) && this.ttlSeconds > 0;
  }

  private versionKey(organizationId: string) {
    return `analytics:ver:${organizationId}`;
  }

  async key(organizationId: string, namespace: string, params: unknown): Promise<string> {
    const version = (await this.redis?.get(this.versionKey(organizationId))) ?? '0';
    const hash = createHash('sha256').update(stableStringify(params)).digest('hex').slice(0, 32);
    return `analytics:v1:${organizationId}:${version}:${namespace}:${hash}`;
  }

  async remember<T>(organizationId: string, namespace: string, params: unknown, compute: () => Promise<T>): Promise<T> {
    if (!this.enabled) return compute();
    let key: string;
    try {
      key = await this.key(organizationId, namespace, params);
      const hit = await this.redis!.get(key);
      if (hit !== null) return JSON.parse(hit) as T;
    } catch (error) {
      this.logger.warn({ err: { message: (error as Error).message } }, 'Analytics cache read failed');
      return compute();
    }
    const value = await compute();
    this.redis!.set(key, JSON.stringify(value), 'EX', this.ttlSeconds).catch((error: Error) =>
      this.logger.warn({ err: { message: error.message } }, 'Analytics cache write failed'),
    );
    return value;
  }

  /** Makes every cached analytics entry of the organization stale. */
  async invalidate(organizationId: string): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.incr(this.versionKey(organizationId));
    } catch (error) {
      this.logger.warn({ err: { message: (error as Error).message } }, 'Analytics cache invalidation failed');
    }
  }
}
