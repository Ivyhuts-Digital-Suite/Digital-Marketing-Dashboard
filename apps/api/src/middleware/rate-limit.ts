import type { RequestHandler } from 'express';
import { rateLimit, type Options } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import type { Redis } from 'ioredis';
import { Errors } from '../lib/errors';

export interface RateLimitSettings {
  /** General API traffic per client IP per minute. */
  globalPerMinute: number;
  /** Credential endpoints (login, register) per client IP per 15 minutes. */
  authPer15Minutes: number;
  /** Token refreshes per client IP per 15 minutes. */
  refreshPer15Minutes: number;
  /** Starting or refreshing research, per member per minute (each run calls external providers). */
  researchRunsPerMinute: number;
  /** Blog operations that start AI work or research, per member per minute. */
  blogAiPerMinute: number;
  /** Video renders (Remotion objective), per member per minute. */
  remotionRenderPerMinute: number;
  /** Footage uploads (UGC objective), per member per minute. */
  ugcUploadPerMinute: number;
  /** LinkedIn carousel page exports (each renders pages), per member per minute. */
  linkedinExportPerMinute: number;
  metaApprovalPerMinute: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitSettings = {
  globalPerMinute: 300,
  authPer15Minutes: 20,
  refreshPer15Minutes: 120,
  researchRunsPerMinute: 6,
  blogAiPerMinute: 12,
  remotionRenderPerMinute: 5,
  ugcUploadPerMinute: 10,
  linkedinExportPerMinute: 4,
  metaApprovalPerMinute: 20,
};

export interface RateLimiters {
  global: RequestHandler;
  auth: RequestHandler;
  refresh: RequestHandler;
}

/**
 * Rate limiters keyed by client IP. With Redis configured, counters are shared across API
 * instances; otherwise they are per-process (fine for a single instance / development).
 * Brute-force protection is layered with per-account lockout in AuthService.
 * If Redis rejects a command, requests are let through (and the error is logged) rather than
 * failing the whole API.
 */
/** A single named limiter (Redis-backed when available) with an optional custom key. */
export function createRateLimiter(
  name: string,
  options: { windowMs: number; limit: number; keyGenerator?: Options['keyGenerator'] },
  redis?: Redis,
): RequestHandler {
  const settings: Partial<Options> = {
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    passOnStoreError: true,
    handler: (_req, _res, next) => next(Errors.rateLimited()),
    ...(options.keyGenerator && { keyGenerator: options.keyGenerator }),
  };
  if (redis) {
    settings.store = new RedisStore({
      prefix: `rl:${name}:`,
      sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply>,
    });
  }
  return rateLimit(settings);
}

export function createRateLimiters(settings: RateLimitSettings, redis?: Redis): RateLimiters {
  const make = (name: string, windowMs: number, limit: number): RequestHandler => {
    const options: Partial<Options> = {
      windowMs,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      passOnStoreError: true,
      handler: (_req, _res, next) => next(Errors.rateLimited()),
    };
    if (redis) {
      options.store = new RedisStore({
        prefix: `rl:${name}:`,
        sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply>,
      });
    }
    return rateLimit(options);
  };

  return {
    global: make('global', 60_000, settings.globalPerMinute),
    auth: make('auth', 15 * 60_000, settings.authPer15Minutes),
    refresh: make('refresh', 15 * 60_000, settings.refreshPer15Minutes),
  };
}
