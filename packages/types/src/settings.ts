import type { AiProviderId, ServiceKey, ServiceSource, ServiceState } from '@mp/shared';
import type { IsoDate } from './domain';

export interface ServiceFieldValueDto {
  key: string;
  /** Plain value for non-secret fields; null for secrets. */
  value: string | null;
  /** Masked display for secrets ("••••••••abcd"); null when no secret is stored. */
  masked: string | null;
  /** True when a value (or secret) is stored for this organization. */
  set: boolean;
}

export interface ServiceConfigDto {
  service: ServiceKey;
  state: ServiceState;
  /** Where the effective configuration comes from. `environment` = server default (not editable here). */
  source: ServiceSource;
  fields: ServiceFieldValueDto[];
  /** Result of the latest connection test (null = never tested). */
  lastTest: { at: IsoDate; ok: boolean; message: string; category: string | null } | null;
  updatedAt: IsoDate | null;
  updatedBy: string | null;
}

export interface ServiceSettingsDto {
  services: ServiceConfigDto[];
  activeAiProvider: AiProviderId | null;
  /** Provider used by every agent right now, with where it comes from. */
  effectiveAi: { provider: AiProviderId | 'test' | null; model: string | null; source: ServiceSource; reason: string | null };
  /** True when the server can encrypt dashboard-stored secrets (TOKEN_ENCRYPTION_KEY is set). */
  vaultReady: boolean;
  /** Deployment URLs to register with Google and Meta (not secrets). */
  deployment: { googleRedirectUri: string; metaRedirectUri: string; metaWebhookUrl: string; metaWebhookVerifyTokenSet: boolean };
}

export interface ServiceTestResultDto {
  service: ServiceKey;
  ok: boolean;
  message: string;
  category: string | null;
  latencyMs: number;
  state: ServiceState;
}

export interface ProviderHealthDto {
  provider: AiProviderId;
  active: boolean;
  state: ServiceState;
  model: string | null;
  source: ServiceSource;
  lastTest: ServiceConfigDto['lastTest'];
}

export interface ProviderUsageDto {
  provider: string;
  model: string;
  tasks: number;
  inputTokens: number;
  outputTokens: number;
  failed: number;
}
