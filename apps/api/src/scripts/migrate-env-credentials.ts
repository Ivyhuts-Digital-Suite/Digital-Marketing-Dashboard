import { Types } from 'mongoose';
import { SERVICE_KEYS, type ServiceKey } from '@mp/shared';
import { loadConfigOrExit } from '../config';
import { connectDatabase, disconnectDatabase } from '../lib/database';
import { createLogger } from '../lib/logger';
import { TokenVault } from '../lib/vault/token-vault';
import { AuditService } from '../modules/audit/audit.service';
import { ServiceConfigService } from '../modules/settings/service-config.service';
import '../models';

/**
 * Copies external-service credentials from the server .env into one organization's dashboard-managed
 * (encrypted) configuration. Dry run by default; secret values are never printed.
 *
 *   npm run settings:migrate-env -w @mp/api -- <organizationId>            (dry run)
 *   npm run settings:migrate-env -w @mp/api -- <organizationId> --apply
 *
 * Existing organization configuration is never overwritten. After migrating you can remove the
 * migrated variables from .env (keep infrastructure secrets there). Rollback: disconnect the service
 * in Settings → Integration & AI settings; the organization falls back to the server default again.
 */
async function main() {
  const [orgArg, ...flags] = process.argv.slice(2);
  if (!orgArg || !Types.ObjectId.isValid(orgArg)) {
    console.error('Usage: settings:migrate-env <organizationId> [--apply]');
    process.exit(1);
  }
  const apply = flags.includes('--apply');
  const config = loadConfigOrExit();
  const logger = createLogger({ level: 'info', name: 'migrate-env-credentials' });
  await connectDatabase({ uri: config.database.uri, dbName: config.database.dbName, autoIndex: false, logger });
  const service = new ServiceConfigService({ config, vault: config.tokenVault ? new TokenVault(config.tokenVault.keys) : null, audit: new AuditService(logger), logger });
  const result = await service.importFromEnvironment(new Types.ObjectId(orgArg), SERVICE_KEYS as readonly ServiceKey[], { apply });
  process.stdout.write(`${JSON.stringify({ organizationId: orgArg, mode: apply ? 'applied' : 'dry-run', services: result }, null, 2)}\n`);
  if (!apply) process.stdout.write('Nothing was written. Re-run with --apply to copy.\n');
  await disconnectDatabase();
}

main().catch((error: unknown) => {
  console.error(`[migrate-env-credentials] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
