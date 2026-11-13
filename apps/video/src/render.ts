/**
 * Isolated render entry (run as a child process by the API worker):
 *   tsx apps/video/src/render.ts <job.json>
 * job.json = { props: SopVideoProps, output: "<absolute path>.mp4" }
 *
 * Bundles the compositions, ensures a headless browser, renders H.264 MP4, then INSPECTS the
 * output file (duration, dimensions, frame rate, codec) — a finished render is only reported as
 * successful when the file matches the plan. Prints one JSON line with the result.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { ensureBrowser, renderMedia, selectComposition } from '@remotion/renderer';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import type { SopVideoProps } from './types';

interface Job {
  props: SopVideoProps;
  output: string;
}

async function inspect(file: string) {
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(readFileSync(file)) });
  const durationInSeconds = await input.computeDuration();
  const track = await input.getPrimaryVideoTrack();
  const width = track ? await track.getDisplayWidth() : null;
  const height = track ? await track.getDisplayHeight() : null;
  const rate = track ? await track.computeFrameRateMetrics() : null;
  const fps = rate && rate.probedPacketCount >= 2 ? rate.bestGuessFrameRate : null;
  const codec = track ? await track.getCodec() : null;
  return { durationInSeconds, width, height, fps, codec, sizeBytes: statSync(file).size };
}

async function main() {
  const job = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Job;
  const here = path.dirname(fileURLToPath(import.meta.url));
  await ensureBrowser();
  const serveUrl = await bundle({ entryPoint: path.join(here, 'index.ts'), webpackOverride: (c) => c });
  const composition = await selectComposition({ serveUrl, id: 'SopVideo', inputProps: job.props });
  await renderMedia({ composition, serveUrl, codec: 'h264', outputLocation: job.output, inputProps: job.props });
  const meta = await inspect(job.output);
  const expected = { durationInSeconds: composition.durationInFrames / composition.fps, width: composition.width, height: composition.height, fps: composition.fps };
  const problems: string[] = [];
  if (meta.width !== expected.width || meta.height !== expected.height) problems.push(`Dimensions ${meta.width}x${meta.height}, expected ${expected.width}x${expected.height}.`);
  if (meta.fps !== null && Math.abs(meta.fps - expected.fps) > 0.5) problems.push(`Frame rate ${meta.fps}, expected ${expected.fps}.`);
  if (Math.abs(meta.durationInSeconds - expected.durationInSeconds) > 0.5) problems.push(`Duration ${meta.durationInSeconds.toFixed(2)}s, expected ${expected.durationInSeconds.toFixed(2)}s.`);
  if (meta.codec !== 'avc') problems.push(`Video codec ${meta.codec}, expected H.264 (avc).`);
  if (meta.sizeBytes < 10_000) problems.push('The output file is suspiciously small.');
  process.stdout.write(`${JSON.stringify({ ok: problems.length === 0, meta, expected, problems })}\n`);
}

main().catch((error: unknown) => {
  process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message.slice(0, 500) : 'Render failed' })}\n`);
  process.exitCode = 1;
});
