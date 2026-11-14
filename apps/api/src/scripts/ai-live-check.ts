/**
 * Live AI provider verification (manual, opt-in): sends ONE minimal request per configured
 * provider using the keys in the local .env and prints only pass/fail, latency, the
 * normalized error category and token usage. Never prints keys or provider messages.
 *
 *   npm run ai:live-check -w @mp/api
 *
 * Each successful check consumes a few tokens on the provider account.
 */
import { AI_PROVIDERS } from '@mp/shared';
import { loadConfigOrExit } from '../config';
import { defaultProviderFactory } from '../modules/ai/providers/registry';
import { normalizeProviderError } from '../modules/ai/providers/types';

/** Checks the SERVER-DEFAULT (.env) providers. Dashboard-saved credentials are tested from AI settings. */
async function main() {
  const config = loadConfigOrExit();
  const rows = [];
  for (const provider of AI_PROVIDERS) {
    const c = config.ai.providers[provider];
    if (!c) {
      rows.push({ provider, configured: false, note: config.ai.incomplete[provider] ?? 'no API key' });
      continue;
    }
    const started = Date.now();
    try {
      const r = await defaultProviderFactory(provider, c.apiKey).generate({ model: c.model, system: 'You are a connectivity check.', messages: [{ role: 'user', content: 'Reply with the single word OK.' }], maxOutputTokens: 64, timeoutMs: 30_000 });
      rows.push({ provider, configured: true, model: c.model, ok: true, latencyMs: Date.now() - started, errorCategory: null, tokens: r.usage.inputTokens + r.usage.outputTokens });
    } catch (error) {
      rows.push({ provider, configured: true, model: c.model, ok: false, latencyMs: Date.now() - started, errorCategory: normalizeProviderError(error, provider).category, tokens: null });
    }
  }
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
}

main().catch((error: unknown) => {
  console.error(`AI live check failed to run: ${(error as Error).name}`);
  process.exit(1);
});
