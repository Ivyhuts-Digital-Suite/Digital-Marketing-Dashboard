import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planRender, RENDER_MEMORY } from '../../video/src/render-resources';
import { createProcessRenderer } from '../src/modules/video/renderer';

const MB = 1024 * 1024;
const plan = (availableMb: number, extra: Partial<Parameters<typeof planRender>[0]> = {}) => planRender({ availableBytes: availableMb * MB, hasFootage: true, cpus: 12, ...extra });

describe('render settings follow the available memory', () => {
  it('leaves Remotion defaults when there is plenty of memory', () => {
    expect(plan(2048)).toEqual({ mode: 'DEFAULT', options: {} });
    expect(plan(16_000)).toEqual({ mode: 'DEFAULT', options: {} });
  });

  it('works on fewer frames at once as memory shrinks', () => {
    expect(plan(2047)).toEqual({ mode: 'REDUCED', options: { concurrency: 2 } });
    expect(plan(1024)).toEqual({ mode: 'REDUCED', options: { concurrency: 2 } });
    expect(plan(1023)).toEqual({ mode: 'LOW', options: { concurrency: 1, offthreadVideoThreads: 1, offthreadVideoCacheSizeInBytes: RENDER_MEMORY.lowCacheBytes } });
    expect(plan(600).mode).toBe('LOW');
    expect(plan(1500, { cpus: 1 })).toEqual({ mode: 'REDUCED', options: { concurrency: 1 } });
  });

  it('refuses a footage render that cannot succeed, and says why', () => {
    const refused = plan(599);
    expect(refused.mode).toBe('REFUSE');
    expect(refused.mode === 'REFUSE' && refused.message).toMatch(/Not enough free memory.*599 MB is free.*600 MB/);
    expect(plan(500, { conservative: true }).mode).toBe('REFUSE');
  });

  it('uses the lightest settings for a retry, whatever the memory', () => {
    expect(plan(16_000, { conservative: true }).mode).toBe('LOW');
  });

  it('does not touch renders without footage', () => {
    expect(plan(200, { hasFootage: false })).toEqual({ mode: 'DEFAULT', options: {} });
    expect(plan(200, { hasFootage: false, conservative: true })).toEqual({ mode: 'DEFAULT', options: {} });
  });

  it('never changes the output format', () => {
    for (const mb of [600, 900, 1500, 4000]) {
      for (const key of Object.keys(plan(mb).options)) expect(['concurrency', 'offthreadVideoThreads', 'offthreadVideoCacheSizeInBytes']).toContain(key);
    }
  });
});

describe('the render process retries a memory failure once, conservatively', () => {
  const root = fileURLToPath(new URL('../../../.test-tmp/', import.meta.url));
  let work = '';
  beforeAll(async () => {
    await mkdir(root, { recursive: true });
    work = await mkdtemp(path.join(root, 'fake-renderer-'));
  });
  afterAll(() => rm(work, { recursive: true, force: true }));

  /** A stand-in for apps/video: it follows a script of outcomes and records the job each attempt received. */
  async function fakeRenderer(name: string, script: Array<'ok' | 'frames' | 'other'>) {
    const dir = path.join(work, name);
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
    await writeFile(
      path.join(dir, 'src', 'render.ts'),
      `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const job = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const log = ${JSON.stringify(path.join(dir, 'attempts.log'))};
const n = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\\n').length : 0;
appendFileSync(log, JSON.stringify({ conservative: job.conservative ?? false, leftover: existsSync(job.output) }) + '\\n');
const step = ${JSON.stringify(script)}[n] ?? 'other';
writeFileSync(job.output, 'x');
const error = step === 'frames' ? 'Compositor error: No frame found at position 23552 for source clip.mp4' : 'Something else broke';
console.log(JSON.stringify(step === 'ok' ? { ok: true, meta: null, problems: [] } : { ok: false, error }));
`,
    );
    const attempts = async () => (await import('node:fs')).readFileSync(path.join(dir, 'attempts.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { conservative: boolean; leftover: boolean });
    return { render: createProcessRenderer(dir), attempts, dir };
  }
  const footage = { timeoutMs: 60_000, compositionId: 'UgcVideo' as const, files: [{ name: 'clip.mp4', data: Buffer.from('synthetic') }] };

  it('succeeds first time without a retry', async () => {
    const f = await fakeRenderer('first', ['ok']);
    expect((await f.render({}, footage)).ok).toBe(true);
    expect(await f.attempts()).toEqual([{ conservative: false, leftover: false }]);
  });

  it('retries a missing-frame failure with the conservative settings and a clean output', async () => {
    const f = await fakeRenderer('recovers', ['frames', 'ok']);
    expect((await f.render({}, footage)).ok).toBe(true);
    expect(await f.attempts()).toEqual([{ conservative: false, leftover: false }, { conservative: true, leftover: false }]);
  });

  it('stops after the second attempt and explains the failure', async () => {
    const f = await fakeRenderer('fails', ['frames', 'frames', 'ok']);
    const r = await f.render({}, footage);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/ran short of memory.*No frame found at position 23552/);
    expect(await f.attempts()).toHaveLength(2);
  });

  it('does not retry other failures, or renders without footage', async () => {
    const other = await fakeRenderer('other', ['other', 'ok']);
    expect(await other.render({}, footage)).toMatchObject({ ok: false, error: 'Something else broke' });
    expect(await other.attempts()).toHaveLength(1);
    const plain = await fakeRenderer('plain', ['frames', 'ok']);
    expect((await plain.render({}, { timeoutMs: 60_000 })).ok).toBe(false);
    expect(await plain.attempts()).toHaveLength(1);
    expect(existsSync(plain.dir)).toBe(true);
  });
});
