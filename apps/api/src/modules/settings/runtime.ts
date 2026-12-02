import type { Types } from 'mongoose';
import type { AppContext } from '../../app-context';
import { createStorage, type ObjectStorage } from '../../lib/storage';
import { createSearchProvider, GeminiGroundedSearch, type SearchProvider } from '../ai/search/search';
import { OpenAIImageProvider, type ImageProvider } from '../content-studio/image-providers';

/**
 * Runtime resolution of dashboard-managed services for one organization, read at execution time so
 * workers always use the organization's current configuration. An organization with stored
 * configuration uses ONLY that configuration (an incomplete one means "unavailable", never a silent
 * switch to the server default); an organization without any falls back to the server default
 * (`ctx.ai.search` / `ctx.media.*` / `config.*`), which also carries test doubles in automated tests.
 */
type Org = Types.ObjectId | string;

export async function searchFor(ctx: AppContext, org: Org): Promise<SearchProvider | null> {
  const cfg = await ctx.services.resolve(org, 'search');
  if (cfg?.source === 'organization') {
    if (cfg.missing.length) return null;
    const provider = cfg.values.provider === 'brave' ? 'brave' : 'tavily';
    const apiKey = provider === 'tavily' ? cfg.secrets.tavilyApiKey : cfg.secrets.braveApiKey;
    return apiKey ? createSearchProvider({ provider, apiKey }, ctx.services.fetchImpl) : null;
  }
  if (ctx.ai.search) return ctx.ai.search;
  // No dedicated search key: ground research in Google Search through the organization's Gemini key.
  const ai = await ctx.ai.providers.state(String(org));
  return ai.provider === 'gemini' && ai.apiKey && ai.model ? new GeminiGroundedSearch(ai.apiKey, ai.model, ctx.services.fetchImpl) : null;
}

export async function imageFor(ctx: AppContext, org: Org): Promise<ImageProvider | null> {
  const cfg = await ctx.services.resolve(org, 'image');
  if (cfg?.source === 'organization') {
    if (cfg.missing.length) return null;
    // The image key falls back to the organization's own OpenAI key (same vendor, same organization).
    const apiKey = cfg.secrets.apiKey ?? (await ctx.services.resolve(org, 'ai.openai'))?.secrets.apiKey;
    return apiKey ? new OpenAIImageProvider({ apiKey, model: cfg.values.model! }, ctx.services.fetchImpl) : null;
  }
  return ctx.media.image;
}

export async function adLibraryFor(ctx: AppContext, org: Org): Promise<{ accessToken: string; graphApiVersion: string } | null> {
  const cfg = await ctx.services.resolve(org, 'adLibrary');
  if (cfg?.source === 'organization') return cfg.missing.length ? null : { accessToken: cfg.secrets.accessToken!, graphApiVersion: ctx.config.integrations.meta.graphApiVersion };
  return ctx.config.intelligence.adLibrary;
}

/** Writes go to the active storage; reads fall back to the server default so earlier files stay reachable after a switch. */
class ReadThroughStorage implements ObjectStorage {
  constructor(
    private readonly primary: ObjectStorage,
    private readonly secondary: ObjectStorage,
  ) {}
  get kind() {
    return this.primary.kind;
  }
  put(key: string, data: Buffer, contentType: string) {
    return this.primary.put(key, data, contentType);
  }
  async get(key: string) {
    return (await this.primary.get(key)) ?? (await this.secondary.get(key).catch(() => null));
  }
  async size(key: string) {
    return (await this.primary.size(key)) ?? (await this.secondary.size(key).catch(() => null));
  }
  async readRange(key: string, start: number, length: number) {
    return (await this.primary.size(key)) === null ? this.secondary.readRange(key, start, length) : this.primary.readRange(key, start, length);
  }
  async delete(key: string) {
    await this.primary.delete(key);
    await this.secondary.delete(key).catch(() => undefined);
  }
}

export async function storageFor(ctx: AppContext, org: Org): Promise<ObjectStorage> {
  const cfg = await ctx.services.resolve(org, 'storage');
  if (cfg?.source === 'organization' && !cfg.missing.length) {
    const s3 = createStorage({ provider: 's3', accessKey: cfg.secrets.accessKey!, secretKey: cfg.secrets.secretKey!, bucket: cfg.values.bucket!, region: cfg.values.region!, endpoint: cfg.values.endpoint ?? null });
    return new ReadThroughStorage(s3, ctx.media.storage);
  }
  return ctx.media.storage;
}
