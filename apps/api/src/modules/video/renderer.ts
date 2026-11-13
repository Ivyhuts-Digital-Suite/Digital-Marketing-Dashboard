import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface RenderResult {
  ok: boolean;
  file: Buffer | null;
  meta: { durationInSeconds: number; width: number | null; height: number | null; fps: number | null; codec: string | null; sizeBytes: number } | null;
  problems: string[];
  error: string | null;
}
export type VideoRenderer = (props: Record<string, unknown>, options: { timeoutMs: number }) => Promise<RenderResult>;

/** The @mp/video workspace directory (Remotion compositions and render entry). */
export function rendererDir(configured: string | null): string | null {
  const candidates = [configured, path.resolve(process.cwd(), '../video'), path.resolve(process.cwd(), 'apps/video')].filter((d): d is string => Boolean(d));
  return candidates.find((d) => existsSync(path.join(d, 'src', 'render.ts'))) ?? null;
}

/**
 * Renders in an isolated child process (Remotion bundles, launches headless Chrome and encodes).
 * A crash or hang cannot take the API down; the process is killed after the timeout. The child
 * inspects the output file and reports problems; the MP4 is returned only when it was produced.
 */
export function createProcessRenderer(dir: string): VideoRenderer {
  return async (props, { timeoutMs }) => {
    const work = await mkdtemp(path.join(tmpdir(), 'mp-render-'));
    const output = path.join(work, 'video.mp4');
    const jobFile = path.join(work, 'job.json');
    try {
      await writeFile(jobFile, JSON.stringify({ props, output }));
      const tsxCli = createRequire(path.join(dir, 'package.json')).resolve('tsx/cli');
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(process.execPath, [tsxCli, path.join(dir, 'src', 'render.ts'), jobFile], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let out = '';
        child.stdout.on('data', (d: Buffer) => (out += d.toString()));
        child.stderr.on('data', () => undefined);
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`Rendering exceeded ${Math.round(timeoutMs / 60_000)} minutes and was stopped.`));
        }, timeoutMs);
        child.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on('close', () => {
          clearTimeout(timer);
          resolve(out);
        });
      });
      const last = stdout.trim().split('\n').filter(Boolean).pop() ?? '{}';
      const result = JSON.parse(last) as { ok?: boolean; meta?: RenderResult['meta']; problems?: string[]; error?: string };
      const file = existsSync(output) ? await readFile(output) : null;
      return { ok: Boolean(result.ok) && Boolean(file), file, meta: result.meta ?? null, problems: result.problems ?? [], error: result.error ?? (file ? null : 'The renderer produced no file.') };
    } catch (error) {
      return { ok: false, file: null, meta: null, problems: [], error: error instanceof Error ? error.message.slice(0, 400) : 'Rendering failed' };
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
