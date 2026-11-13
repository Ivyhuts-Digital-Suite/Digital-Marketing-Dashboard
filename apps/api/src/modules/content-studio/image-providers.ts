import { AppError } from '../../lib/errors';

export type ImageSize = '1024x1024' | '1024x1536' | '1536x1024';

/** Image generation provider. Returns the image bytes; the caller stores them. */
export interface ImageProvider {
  readonly id: 'openai' | 'test';
  readonly model: string;
  /** True when the output is a labeled placeholder, not a real generated image. */
  readonly placeholder: boolean;
  generate(input: { prompt: string; size: ImageSize }, signal?: AbortSignal): Promise<{ data: Buffer; mimeType: string }>;
}

/** OpenAI Images API (POST /v1/images/generations). gpt-image models return base64 PNG. */
export class OpenAIImageProvider implements ImageProvider {
  readonly id = 'openai' as const;
  readonly placeholder = false;
  constructor(
    private readonly cfg: { apiKey: string; model: string },
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}
  get model() {
    return this.cfg.model;
  }
  async generate(input: { prompt: string; size: ImageSize }, signal?: AbortSignal) {
    const res = await this.fetchImpl('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.cfg.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.cfg.model, prompt: input.prompt.slice(0, 4000), size: input.size, n: 1 }),
      signal: signal ?? AbortSignal.timeout(180_000),
    });
    const body = (await res.json().catch(() => ({}))) as { data?: Array<{ b64_json?: string }>; error?: { message?: string; code?: string } };
    if (!res.ok || body.error) {
      // The provider message is shown (it never contains the key); the request is not echoed.
      const message = body.error?.message ? `Image provider: ${body.error.message.slice(0, 240)}` : `Image provider request failed (${res.status})`;
      throw new AppError(res.status === 400 ? 422 : res.status === 429 ? 429 : 503, res.status === 400 ? 'VALIDATION_ERROR' : res.status === 429 ? 'RATE_LIMITED' : 'SERVICE_UNAVAILABLE', message);
    }
    const b64 = body.data?.[0]?.b64_json;
    if (!b64) throw new AppError(503, 'SERVICE_UNAVAILABLE', 'The image provider returned no image.');
    return { data: Buffer.from(b64, 'base64'), mimeType: 'image/png' };
  }
}

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Deterministic placeholder for tests and isolated review (enabled only with the AI test
 * provider). The image is visibly labeled as a placeholder; it is never presented as generated art.
 */
export class TestImageProvider implements ImageProvider {
  readonly id = 'test' as const;
  readonly model = 'test-image';
  readonly placeholder = true;
  async generate(input: { prompt: string; size: ImageSize }) {
    const [w, h] = input.size.split('x').map(Number) as [number, number];
    const words = input.prompt.split(/\s+/).slice(0, 24).join(' ');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#e5e7eb"/><text x="50%" y="45%" text-anchor="middle" font-family="sans-serif" font-size="44" fill="#374151">TEST PLACEHOLDER — not AI-generated</text><text x="50%" y="55%" text-anchor="middle" font-family="sans-serif" font-size="24" fill="#6b7280">${esc(words)}</text></svg>`;
    return { data: Buffer.from(svg), mimeType: 'image/svg+xml' };
  }
}

export function createImageProvider(cfg: { image: { provider: 'openai'; model: string; apiKey: string } | null }, testMode: boolean): ImageProvider | null {
  if (cfg.image) return new OpenAIImageProvider(cfg.image);
  return testMode ? new TestImageProvider() : null;
}
