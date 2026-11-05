import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM envelope for secrets stored in MongoDB.
 *
 * - A fresh 96-bit IV per encryption; the 128-bit auth tag detects any tampering.
 * - Additional authenticated data (AAD) binds each ciphertext to its organization,
 *   integration and field. A ciphertext copied into another tenant's record (or into a
 *   different field) fails authentication instead of decrypting.
 * - Keys are identified by `kid` (a truncated SHA-256 of the key — not reversible), so old
 *   ciphertexts stay readable after rotation until they are re-encrypted.
 */
export interface EncryptedSecret {
  v: 1;
  kid: string;
  iv: string;
  tag: string;
  ct: string;
}

export class VaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultError';
  }
}

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

export function keyId(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export class TokenVault {
  private readonly keys: Map<string, Buffer>;
  private readonly currentKid: string;

  /** `keys[0]` encrypts; every key can decrypt (previous keys support rotation). */
  constructor(keys: Buffer[]) {
    if (keys.length === 0) throw new VaultError('At least one encryption key is required');
    for (const key of keys) {
      if (key.length !== 32) throw new VaultError('Encryption keys must be exactly 32 bytes');
    }
    this.keys = new Map(keys.map((key) => [keyId(key), key]));
    this.currentKid = keyId(keys[0]!);
  }

  get currentKeyId(): string {
    return this.currentKid;
  }

  encrypt(plaintext: string, aad: string): EncryptedSecret {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.keys.get(this.currentKid)!, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return {
      v: 1,
      kid: this.currentKid,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ct: ct.toString('base64'),
    };
  }

  decrypt(secret: EncryptedSecret, aad: string): string {
    if (secret?.v !== 1) throw new VaultError('Unsupported secret format');
    const key = this.keys.get(secret.kid);
    if (!key) throw new VaultError('Secret was encrypted with a key that is no longer configured');
    try {
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(secret.iv, 'base64'));
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(Buffer.from(secret.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(secret.ct, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      // Never include ciphertext, key material or the underlying OpenSSL message.
      throw new VaultError('Secret failed authentication (wrong key, wrong context or tampered data)');
    }
  }

  needsReencryption(secret: EncryptedSecret): boolean {
    return secret.kid !== this.currentKid;
  }
}

/** AAD for an integration credential field. */
export function credentialAad(organizationId: string, integrationId: string, field: string): string {
  return `mp-vault:v1:${organizationId}:${integrationId}:${field}`;
}
