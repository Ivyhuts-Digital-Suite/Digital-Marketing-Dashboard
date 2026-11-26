/**
 * Isolated media probe (run as a child process by the API):
 *   tsx apps/video/src/probe.ts <file>
 * Reads container metadata of an uploaded video with mediabunny and prints one JSON line:
 *   { ok, meta: { durationInSeconds, width, height, fps, codec, hasAudio, audioCodec } } or { ok: false, error }.
 * Untrusted files are parsed here, outside the API process, and are never executed or re-encoded.
 */
import { readFileSync } from 'node:fs';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';

async function main() {
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(readFileSync(process.argv[2]!)) });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('The file has no video track.');
  const durationInSeconds = await input.computeDuration();
  const rate = await track.computeFrameRateMetrics();
  const audio = await input.getPrimaryAudioTrack();
  const meta = {
    durationInSeconds,
    width: await track.getDisplayWidth(),
    height: await track.getDisplayHeight(),
    fps: rate.probedPacketCount >= 2 ? Math.round(rate.bestGuessFrameRate * 100) / 100 : null,
    codec: await track.getCodec(),
    hasAudio: Boolean(audio),
    audioCodec: audio ? await audio.getCodec() : null,
  };
  process.stdout.write(`${JSON.stringify({ ok: true, meta })}\n`);
}

main().catch((error: unknown) => {
  process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message.slice(0, 300) : 'Could not read the file' })}\n`);
  process.exitCode = 1;
});
