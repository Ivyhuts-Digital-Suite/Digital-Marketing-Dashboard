import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalStorage, S3Storage } from '../src/lib/storage';

describe('S3 signature (AWS SigV4)', () => {
  it('matches the AWS documented GET example', () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html — "GET Object" example.
    const s3 = new S3Storage({ accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', bucket: 'examplebucket', region: 'us-east-1', endpoint: null }, undefined, () => new Date('2013-05-24T00:00:00Z'));
    const r = s3.sign('GET', 'test.txt', null, undefined, { Range: 'bytes=0-9' });
    expect(r.url).toBe('https://examplebucket.s3.amazonaws.com/test.txt');
    expect(r.headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('uses path-style URLs for S3-compatible endpoints and rejects unsafe keys', () => {
    const s3 = new S3Storage({ accessKey: 'k', secretKey: 's', bucket: 'media', region: 'auto', endpoint: 'https://acct.r2.cloudflarestorage.com' });
    expect(s3.sign('PUT', 'org/a_b.png', Buffer.from('x'), 'image/png').url).toBe('https://acct.r2.cloudflarestorage.com/media/org/a_b.png');
    expect(() => s3.sign('GET', 'org/a b.png', null)).toThrow('Invalid storage key');
    expect(() => s3.sign('GET', '../etc/passwd', null)).toThrow('Invalid storage key');
  });
});

describe('local storage', () => {
  it('stores, reads and deletes inside its root only', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mp-store-'));
    const store = new LocalStorage(dir);
    await store.put('org1/img.png', Buffer.from('png-bytes'), 'image/png');
    expect(await store.get('org1/img.png')).toEqual({ data: Buffer.from('png-bytes'), contentType: 'image/png' });
    await store.delete('org1/img.png');
    expect(await store.get('org1/img.png')).toBeNull();
    await expect(store.put('../escape.png', Buffer.from('x'), 'image/png')).rejects.toThrow('Invalid storage key');
    rmSync(dir, { recursive: true, force: true });
  });
});
