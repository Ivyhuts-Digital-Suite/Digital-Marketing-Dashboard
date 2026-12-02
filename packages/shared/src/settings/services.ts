import { AI_PROVIDERS, SEARCH_PROVIDERS, type AiProviderId } from '../ai/constants';

/**
 * Dashboard-managed external services (M14). Each organization configures its own credentials;
 * infrastructure secrets (database, Redis, JWT, the encryption master key, deployment credentials)
 * are NOT part of this catalog and stay in the server environment.
 */
export const SERVICE_KEYS = ['ai', 'ai.anthropic', 'ai.openai', 'ai.gemini', 'search', 'adLibrary', 'ivyhutsInsight', 'insightApi', 'image', 'storage', 'googleAds', 'meta'] as const;
export type ServiceKey = (typeof SERVICE_KEYS)[number];

export const SERVICE_GROUPS = ['AI', 'Research', 'Media', 'Advertising'] as const;
export type ServiceGroup = (typeof SERVICE_GROUPS)[number];

export interface ServiceFieldDef {
  key: string;
  label: string;
  /** Secret fields are encrypted at rest and only ever returned masked. */
  secret: boolean;
  required: boolean;
  type: 'text' | 'url' | 'select';
  options?: readonly string[];
  help?: string;
  maxLength: number;
}

export interface ServiceDef {
  key: ServiceKey;
  label: string;
  group: ServiceGroup;
  description: string;
  fields: readonly ServiceFieldDef[];
  /** Whether "Test connection" performs a real request against the service. */
  testable: boolean;
  /** What a successful test proves — shown in the dashboard so "Verified" is never overstated. */
  testNote: string;
}

const f = (key: string, label: string, secret: boolean, required = true, extra: Partial<ServiceFieldDef> = {}): ServiceFieldDef => ({ key, label, secret, required, type: 'text', maxLength: secret ? 600 : 200, ...extra });

export const IMAGE_PROVIDER_OPTIONS = ['openai'] as const;

export const SERVICE_DEFINITIONS: Record<ServiceKey, ServiceDef> = {
  ai: { key: 'ai', label: 'Active AI provider', group: 'AI', description: 'The single provider every agent, workflow and Marketing Chat uses. There is no automatic fallback to another provider.', fields: [f('provider', 'Active provider', false, true, { type: 'select', options: AI_PROVIDERS })], testable: false, testNote: 'Selecting a provider does not verify it; use the provider’s connection test.' },
  'ai.anthropic': { key: 'ai.anthropic', label: 'Anthropic Claude', group: 'AI', description: 'Claude models through the Anthropic API.', fields: [f('apiKey', 'API key', true), f('model', 'Model', false, true, { help: 'For example claude-opus-5-5' })], testable: true, testNote: 'Sends one small real request to the selected model.' },
  'ai.openai': { key: 'ai.openai', label: 'OpenAI', group: 'AI', description: 'GPT models through the OpenAI API.', fields: [f('apiKey', 'API key', true), f('model', 'Model', false, true)], testable: true, testNote: 'Sends one small real request to the selected model.' },
  'ai.gemini': { key: 'ai.gemini', label: 'Google Gemini', group: 'AI', description: 'Gemini models through the Google Generative Language API.', fields: [f('apiKey', 'API key', true), f('model', 'Model', false, true)], testable: true, testNote: 'Sends one small real request to the selected model.' },
  search: { key: 'search', label: 'Web search (research)', group: 'Research', description: 'Used by the Research Agent, competitor scans and trend scans.', fields: [f('provider', 'Search provider', false, true, { type: 'select', options: SEARCH_PROVIDERS }), f('tavilyApiKey', 'Tavily API key', true, false), f('braveApiKey', 'Brave Search API key', true, false)], testable: true, testNote: 'Runs one real search query with the selected provider.' },
  adLibrary: { key: 'adLibrary', label: 'Meta Ad Library', group: 'Research', description: 'Public ads of competitors. Requires a Meta developer account with identity verification.', fields: [f('accessToken', 'Access token', true)], testable: true, testNote: 'Requests one page of results from the Ad Library API.' },
  insightApi: { key: 'insightApi', label: 'Ivyhuts Insight', group: 'Research', description: 'The private, read-only Ivyhuts Insight API: inventory, market, postcode and sold-out data copied into this organization.', fields: [f('baseUrl', 'API base URL', false, true, { type: 'url', help: 'The Insight address, for example https://insight.example.com/api/integrations/pulse-grow' }), f('apiSecret', 'API secret', true)], testable: true, testNote: 'Calls the authenticated health and dataset endpoints.' },
  ivyhutsInsight: { key: 'ivyhutsInsight', label: 'Ivyhuts website data', group: 'Research', description: 'Read-only access to the Ivyhuts website data used by research: countries, cities, universities and housing listings. Nothing is copied into this platform; it is fetched when research runs.', fields: [f('baseUrl', 'Website address', false, true, { type: 'url', help: 'For example https://www.example.com (the address that serves /api/search-data).' })], testable: true, testNote: 'Requests the public location dataset and checks its shape. No credentials are involved.' },
  image: { key: 'image', label: 'Image generation', group: 'Media', description: 'Generates images for content (OpenAI Images).', fields: [f('provider', 'Provider', false, true, { type: 'select', options: IMAGE_PROVIDER_OPTIONS }), f('model', 'Image model', false, true, { help: 'For example gpt-image-1' }), f('apiKey', 'API key', true, false, { help: 'Leave empty to reuse the OpenAI key above.' })], testable: true, testNote: 'Checks the key and access to the model (no image is generated or billed).' },
  storage: { key: 'storage', label: 'Object storage (S3-compatible)', group: 'Media', description: 'Where generated images and rendered videos are stored. Without it the server’s local directory is used (development / single server).', fields: [f('bucket', 'Bucket', false), f('region', 'Region', false), f('endpoint', 'Endpoint (optional)', false, false, { type: 'url', help: 'For Cloudflare R2, MinIO or other S3-compatible services.' }), f('accessKey', 'Access key', true), f('secretKey', 'Secret key', true)], testable: true, testNote: 'Writes, reads and deletes a small probe object.' },
  googleAds: { key: 'googleAds', label: 'Google Ads application', group: 'Advertising', description: 'Your Google OAuth client used to connect Google Ads accounts. API access comes from the access level of its Google Cloud project.', fields: [f('clientId', 'OAuth client ID', false), f('clientSecret', 'OAuth client secret', true)], testable: true, testNote: 'Checks the OAuth client with Google. Google Ads API access can only be proven by a connected account’s first sync.' },
  meta: { key: 'meta', label: 'Meta application', group: 'Advertising', description: 'Your Meta app used to connect ad accounts and receive lead webhooks.', fields: [f('appId', 'App ID', false), f('appSecret', 'App secret', true)], testable: true, testNote: 'Requests an app access token from Meta with the App ID and secret.' },
};

export const SERVICE_STATES = ['NOT_CONFIGURED', 'CONFIGURED', 'VERIFIED', 'ERROR'] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];
export const SERVICE_STATE_LABELS: Record<ServiceState, string> = { NOT_CONFIGURED: 'Not configured', CONFIGURED: 'Saved, not verified', VERIFIED: 'Verified', ERROR: 'Error' };
export const SERVICE_SOURCES = ['organization', 'environment', 'none'] as const;
export type ServiceSource = (typeof SERVICE_SOURCES)[number];

export function aiServiceKey(provider: AiProviderId): ServiceKey {
  return `ai.${provider}` as ServiceKey;
}

export function isServiceKey(v: string): v is ServiceKey {
  return (SERVICE_KEYS as readonly string[]).includes(v);
}

/** Masked display of a secret: only the last four characters are shown, and never for short values. */
export function maskSecret(value: string): string {
  return value.length >= 12 ? `••••••••${value.slice(-4)}` : '••••••••';
}
