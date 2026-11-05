import { AUDIT_ACTIONS } from '@mp/shared';
import { loadConfigOrExit } from '../config';
import { connectDatabase, disconnectDatabase } from '../lib/database';
import { createLogger } from '../lib/logger';
import { TokenVault } from '../lib/vault/token-vault';
import { AuditService } from '../modules/audit/audit.service';
import { IntegrationCredentialService } from '../modules/integrations/credentials/credential.service';

/**
 * Re-encrypts every stored integration credential with the current TOKEN_ENCRYPTION_KEY.
 *
 * Rotation procedure (docs/OAUTH_SECURITY.md):
 *   1. Move the current key to TOKEN_ENCRYPTION_PREVIOUS_KEYS and set a new TOKEN_ENCRYPTION_KEY.
 *   2. Deploy (old ciphertexts stay readable through the previous key).
 *   3. Run: npm run vault:rotate -w @mp/api
 *   4. Remove the previous key once this reports 0 remaining.
 */
async function main() {
  const config = loadConfigOrExit();
  if (!config.tokenVault) {
    console.error('TOKEN_ENCRYPTION_KEY is not configured.');
    process.exit(1);
  }
  const logger = createLogger({ level: 'info', name: 'rotate-token-key' });
  await connectDatabase({ uri: config.database.uri, dbName: config.database.dbName, autoIndex: false, logger });

  const service = new IntegrationCredentialService(new TokenVault(config.tokenVault.keys));
  const result = await service.reencryptAll();
  await new AuditService(logger).record(
    {
      action: AUDIT_ACTIONS.INTEGRATION_CREDENTIALS_ROTATED,
      actorType: 'system',
      resourceType: 'Integration',
      metadata: result,
    },
    { critical: true },
  );
  logger.info(result, 'Credential re-encryption complete');
  await disconnectDatabase();
}

main().catch((error: unknown) => {
  console.error(`[rotate-token-key] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
