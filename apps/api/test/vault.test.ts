import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { Types } from 'mongoose';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { SecretValue } from '../src/lib/vault/secret';
import { credentialAad, TokenVault, VaultError } from '../src/lib/vault/token-vault';
import { IntegrationCredentialService } from '../src/modules/integrations/credentials/credential.service';
import { IntegrationCredentialModel } from '../src/modules/integrations/models/integration-credential.model';
import { useTestDatabase } from './helpers';

useTestDatabase();

const keyA = randomBytes(32);
const keyB = randomBytes(32);

describe('TokenVault (AES-256-GCM)', () => {
  const vault = new TokenVault([keyA]);
  const aad = credentialAad('org-1', 'int-1', 'accessToken');

  it('round-trips and produces a fresh IV every time', () => {
    const a = vault.encrypt('ya29.secret-token', aad);
    const b = vault.encrypt('ya29.secret-token', aad);
    expect(vault.decrypt(a, aad)).toBe('ya29.secret-token');
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
    expect(JSON.stringify(a)).not.toContain('secret-token');
  });

  it('binds ciphertext to its tenant, integration and field (AAD)', () => {
    const secret = vault.encrypt('token', aad);
    expect(() => vault.decrypt(secret, credentialAad('org-2', 'int-1', 'accessToken'))).toThrow(VaultError);
    expect(() => vault.decrypt(secret, credentialAad('org-1', 'int-2', 'accessToken'))).toThrow(VaultError);
    expect(() => vault.decrypt(secret, credentialAad('org-1', 'int-1', 'refreshToken'))).toThrow(VaultError);
  });

  it('detects tampering', () => {
    const secret = vault.encrypt('token', aad);
    const flipped = Buffer.from(secret.ct, 'base64');
    flipped[0]! ^= 1;
    expect(() => vault.decrypt({ ...secret, ct: flipped.toString('base64') }, aad)).toThrow(VaultError);
    expect(() => vault.decrypt({ ...secret, tag: Buffer.alloc(16).toString('base64') }, aad)).toThrow(VaultError);
  });

  it('error messages never contain key material or plaintext', () => {
    const secret = vault.encrypt('super-secret', aad);
    try {
      new TokenVault([keyB]).decrypt(secret, aad);
    } catch (error) {
      expect((error as Error).message).not.toContain('super-secret');
      expect((error as Error).message).not.toContain(keyA.toString('hex'));
      return;
    }
    throw new Error('expected failure');
  });

  it('supports rotation: previous keys decrypt, the current key encrypts', () => {
    const old = new TokenVault([keyA]).encrypt('token', aad);
    const rotated = new TokenVault([keyB, keyA]);
    expect(rotated.decrypt(old, aad)).toBe('token');
    expect(rotated.needsReencryption(old)).toBe(true);
    expect(rotated.needsReencryption(rotated.encrypt('token', aad))).toBe(false);
    expect(() => new TokenVault([keyB]).decrypt(old, aad)).toThrow(/no longer configured/);
  });

  it('rejects keys that are not 256-bit', () => {
    expect(() => new TokenVault([randomBytes(16)])).toThrow(VaultError);
  });
});

describe('SecretValue redaction', () => {
  const secret = new SecretValue('EAAG-plain-token');

  it('never prints the value through string, JSON or inspect', () => {
    expect(String(secret)).toBe('[REDACTED]');
    expect(`${secret}`).toBe('[REDACTED]');
    expect(JSON.stringify({ token: secret })).toBe('{"token":"[REDACTED]"}');
    expect(inspect({ secret })).not.toContain('EAAG');
    expect(secret.reveal()).toBe('EAAG-plain-token');
  });

  it('is redacted in structured logs', () => {
    const lines: string[] = [];
    const logger = pino({}, { write: (line: string) => lines.push(line) });
    logger.info({ credentials: { accessToken: secret }, other: secret }, 'refreshing');
    expect(lines.join('')).not.toContain('EAAG');
    expect(lines.join('')).toContain('[REDACTED]');
  });
});

describe('IntegrationCredentialService', () => {
  const scope = { organizationId: new Types.ObjectId() };
  const integrationId = new Types.ObjectId();
  const tokens = {
    accessToken: new SecretValue('access-1'),
    refreshToken: new SecretValue('refresh-1'),
    accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    refreshTokenExpiresAt: null,
    scopes: ['ads_read'],
  };

  it('stores only ciphertext and reads back SecretValues for the owning tenant', async () => {
    const service = new IntegrationCredentialService(new TokenVault([keyA]));
    await service.save(scope, integrationId, 'META_ADS', tokens);
    const raw = await IntegrationCredentialModel.collection.findOne({ integrationId });
    expect(JSON.stringify(raw)).not.toMatch(/access-1|refresh-1/);

    const read = await service.read(scope, integrationId);
    expect(read?.accessToken).toBeInstanceOf(SecretValue);
    expect(read?.accessToken.reveal()).toBe('access-1');
    expect(await service.read({ organizationId: new Types.ObjectId() }, integrationId)).toBeNull();
  });

  it('a credential document moved to another tenant cannot be decrypted', async () => {
    const service = new IntegrationCredentialService(new TokenVault([keyA]));
    const other = { organizationId: new Types.ObjectId() };
    const id = new Types.ObjectId();
    await service.save(scope, id, 'GOOGLE_ADS', tokens);
    await IntegrationCredentialModel.collection.updateOne({ integrationId: id }, { $set: { organizationId: other.organizationId } });
    await expect(service.read(other, id)).rejects.toBeInstanceOf(VaultError);
  });

  it('re-encrypts every credential with the current key after rotation', async () => {
    const id = new Types.ObjectId();
    await new IntegrationCredentialService(new TokenVault([keyA])).save(scope, id, 'GOOGLE_ADS', tokens);
    const rotated = new IntegrationCredentialService(new TokenVault([keyB, keyA]));
    const result = await rotated.reencryptAll();
    expect(result.reencrypted).toBeGreaterThanOrEqual(1);
    // The record tampered with in the previous test is reported, not fatal.
    expect(result.failed).toBeGreaterThanOrEqual(1);
    const onlyNewKey = new IntegrationCredentialService(new TokenVault([keyB]));
    expect((await onlyNewKey.read(scope, id))?.refreshToken?.reveal()).toBe('refresh-1');
  });

  it('destroys credentials on disconnect', async () => {
    const service = new IntegrationCredentialService(new TokenVault([keyA]));
    const id = new Types.ObjectId();
    await service.save(scope, id, 'GOOGLE_ADS', tokens);
    await service.destroy(scope, id);
    expect(await IntegrationCredentialModel.countDocuments({ organizationId: scope.organizationId, integrationId: id })).toBe(0);
  });

  it('refuses to store credentials without an encryption key', async () => {
    await expect(new IntegrationCredentialService(null).save(scope, new Types.ObjectId(), 'GOOGLE_ADS', tokens)).rejects.toThrow(/TOKEN_ENCRYPTION_KEY/);
  });
});
