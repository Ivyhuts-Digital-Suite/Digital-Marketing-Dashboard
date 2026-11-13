import { describe, expect, it, vi } from 'vitest';
import { OpenAIImageProvider, TestImageProvider } from '../src/modules/content-studio/image-providers';

describe('image providers', () => {
  it('calls the OpenAI Images API and decodes the base64 image', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('png-bytes').toString('base64') }] }), { status: 200 }));
    const p = new OpenAIImageProvider({ apiKey: 'sk-test-secret', model: 'gpt-image-1' }, fetchImpl as unknown as typeof fetch);
    const out = await p.generate({ prompt: 'A desk', size: '1024x1024' });
    expect(out).toEqual({ data: Buffer.from('png-bytes'), mimeType: 'image/png' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    expect(JSON.parse(String(init.body))).toEqual({ model: 'gpt-image-1', prompt: 'A desk', size: '1024x1024', n: 1 });
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test-secret');
  });

  it('maps provider errors without echoing the request or key', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Your request was rejected by the safety system.' } }), { status: 400 }));
    const p = new OpenAIImageProvider({ apiKey: 'sk-test-secret', model: 'gpt-image-1' }, fetchImpl as unknown as typeof fetch);
    const err = (await p.generate({ prompt: 'x', size: '1024x1024' }).then(() => null, (e: unknown) => e)) as Error & { status: number };
    expect(err.status).toBe(422);
    expect(err.message).toBe('Image provider: Your request was rejected by the safety system.');
    expect(err.message).not.toContain('sk-test-secret');
  });

  it('labels test placeholders and escapes the prompt', async () => {
    const out = await new TestImageProvider().generate({ prompt: '<script>alert(1)</script> desk', size: '1024x1536' });
    const svg = out.data.toString();
    expect(out.mimeType).toBe('image/svg+xml');
    expect(svg).toContain('TEST PLACEHOLDER — not AI-generated');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('width="1024" height="1536"');
  });
});
