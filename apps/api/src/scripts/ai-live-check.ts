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
import { createLogger } from '../lib/logger';
import { AiProviderRegistry } from '../modules/ai/providers/registry';

async function main() {
  const config = loadConfigOrExit();
  const registry = new AiProviderRegistry({ ...config.ai, testProvider: false }, {}, createLogger({ level: 'silent' }));
  const rows = [];
  for (const provider of AI_PROVIDERS) {
    if (!registry.isConfigured(provider)) {
      rows.push({ provider, configured: false, note: config.ai.incomplete[provider] ?? 'no API key' });
      continue;
    }
    const check = await registry.healthCheck(provider);
    rows.push({ provider, configured: true, model: registry.modelFor(provider), ok: check.ok, latencyMs: check.latencyMs, errorCategory: check.category, tokens: check.usage ? check.usage.inputTokens + check.usage.outputTokens : null });
  }
  process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
}

main().catch((error: unknown) => {
  console.error(`AI live check failed to run: ${(error as Error).name}`);
  process.exit(1);
});
