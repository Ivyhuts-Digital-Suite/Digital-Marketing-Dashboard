import type { AiProviderId } from '@mp/shared';
import type { ServiceConfigService } from './service-config.service';

/** Live list of model identifiers the saved key can use (best effort; feeds the model picker). */
export async function listProviderModels(svc: ServiceConfigService, provider: AiProviderId, apiKey: string): Promise<string[]> {
  const f = svc.fetchImpl;
  const get = async (url: string, headers: Record<string, string>) => {
    const res = await f(url, { headers, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    return res?.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;
  };
  let ids: string[] = [];
  if (provider === 'openai') {
    const body = (await get('https://api.openai.com/v1/models', { authorization: `Bearer ${apiKey}` })) as { data?: Array<{ id?: string }> } | null;
    ids = (body?.data ?? []).map((m) => m.id ?? '').filter((id) => /^(gpt|o\d|chatgpt)/.test(id) && !/(image|audio|realtime|transcribe|tts|embedding|moderation|search)/.test(id));
  } else if (provider === 'anthropic') {
    const body = (await get('https://api.anthropic.com/v1/models?limit=100', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' })) as { data?: Array<{ id?: string }> } | null;
    ids = (body?.data ?? []).map((m) => m.id ?? '');
  } else {
    const body = (await get('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { 'x-goog-api-key': apiKey })) as { models?: Array<{ name?: string; supportedGenerationMethods?: string[] }> } | null;
    ids = (body?.models ?? []).filter((m) => m.supportedGenerationMethods?.includes('generateContent')).map((m) => (m.name ?? '').replace(/^models\//, ''));
  }
  return [...new Set(ids.filter(Boolean))].sort().slice(0, 100);
}
