import { redactUrlCredentials } from './lib/redact';
import type { Server } from 'node:http';
import { createApp } from './app';
import { bootstrap, handleProcessSignals } from './bootstrap';
import { loadConfigOrExit } from './config';

async function main() {
  const config = loadConfigOrExit();
  const { ctx, shutdown } = await bootstrap(config, 'api');
  const app = createApp(ctx);

  // OAuth callbacks must arrive on the web origin, where the browser-binding cookie lives.
  const webOrigin = new URL(config.web.url).origin;
  for (const [name, provider] of [['GOOGLE_REDIRECT_URI', config.integrations.googleAds], ['META_REDIRECT_URI', config.integrations.meta]] as const) {
    if (provider.configured && new URL(provider.redirectUri).origin !== webOrigin) {
      ctx.logger.warn({ variable: name, webOrigin }, 'OAuth redirect URI is not on WEB_URL; callbacks will fail the browser-binding check');
    }
  }
  for (const provider of ['GOOGLE_ADS', 'META_ADS'] as const) {
    const reason = ctx.integrations.providers.unavailableReason(provider);
    if (reason) ctx.logger.info({ provider }, `Integration unavailable: ${reason}`);
  }

  const server: Server = app.listen(config.api.port, () => {
    ctx.logger.info({ port: config.api.port, env: config.env }, `API listening on ${config.api.url}`);
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  handleProcessSignals(ctx.logger, async (signal) => {
    // Stop accepting connections, let in-flight requests finish, then close dependencies.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await shutdown(signal);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[api] Failed to start: ${redactUrlCredentials(message)}`);
  process.exit(1);
});
