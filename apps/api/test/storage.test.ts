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

describe('reading large files in pieces', () => {
  it('reports size and returns exact ranges from local storage', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mp-store-'));
    const store = new LocalStorage(dir);
    await store.put('org1/video.mp4', Buffer.from('0123456789'), 'video/mp4');
    expect(await store.size('org1/video.mp4')).toBe(10);
    expect(await store.size('org1/missing.mp4')).toBeNull();
    expect((await store.readRange('org1/video.mp4', 3, 4)).toString()).toBe('3456');
    await expect(store.readRange('org1/video.mp4', 8, 4)).rejects.toThrow('ended early');
    await expect(store.readRange('../escape', 0, 1)).rejects.toThrow('Invalid storage key');
    rmSync(dir, { recursive: true, force: true });
  });

  it('asks S3 for a signed range and refuses a whole object in its place', async () => {
    const calls: Array<{ method: string | undefined; range: string | undefined }> = [];
    let status = 206;
    const fake = (async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ method: init.method ?? 'GET', range: headers.range });
      if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': '10' } });
      return new Response('3456', { status });
    }) as unknown as typeof fetch;
    const s3 = new S3Storage({ accessKey: 'k', secretKey: 's', bucket: 'media', region: 'auto', endpoint: 'https://acct.r2.cloudflarestorage.com' }, fake);
    expect(await s3.size('org/v.mp4')).toBe(10);
    expect((await s3.readRange('org/v.mp4', 3, 4)).toString()).toBe('3456');
    expect(calls).toEqual([{ method: 'HEAD', range: undefined }, { method: 'GET', range: 'bytes=3-6' }]);
    status = 200;
    await expect(s3.readRange('org/v.mp4', 3, 4)).rejects.toThrow('Storage download failed');
  });
});
