import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

export interface RenderResult {
  ok: boolean;
  file: Buffer | null;
  meta: {
    durationInSeconds: number;
    width: number | null;
    height: number | null;
    fps: number | null;
    codec: string | null;
    sizeBytes: number;
  } | null;
  problems: string[];
  error: string | null;
}
export interface RenderOptions {
  timeoutMs: number;
  /** The composition to render (default SopVideo). */
  compositionId?: "SopVideo" | "UgcVideo";
  /** Files the composition reads with staticFile (UGC footage), written to the render's private working directory. */
  files?: Array<{ name: string; data: Buffer }>;
}
export type VideoRenderer = (
  props: Record<string, unknown>,
  options: RenderOptions,
) => Promise<RenderResult>;

export interface MediaMeta {
  durationInSeconds: number;
  width: number;
  height: number;
  fps: number | null;
  codec: string | null;
  hasAudio: boolean;
  audioCodec: string | null;
}
export type MediaProbe = (
  data: Buffer,
  options: { timeoutMs: number },
) => Promise<{ ok: true; meta: MediaMeta } | { ok: false; error: string }>;

/** The @mp/video workspace directory (Remotion compositions and render entry). */
export function rendererDir(configured: string | null): string | null {
  const candidates = [
    configured,
    path.resolve(process.cwd(), "../video"),
    path.resolve(process.cwd(), "apps/video"),
  ].filter((d): d is string => Boolean(d));
  return (
    candidates.find((d) => existsSync(path.join(d, "src", "render.ts"))) ?? null
  );
}

/**
 * Renders in an isolated child process (Remotion bundles, launches headless Chrome and encodes).
 * A crash or hang cannot take the API down; the process is killed after the timeout. The child
 * inspects the output file and reports problems; the MP4 is returned only when it was produced.
 */
export function createProcessRenderer(dir: string): VideoRenderer {
  return async (props, { timeoutMs, compositionId, files }) => {
    const work = await mkdtemp(path.join(tmpdir(), "mp-render-"));
    const output = path.join(work, "video.mp4");
    const jobFile = path.join(work, "job.json");
    try {
      let publicDir: string | undefined;
      if (files?.length) {
        publicDir = path.join(work, "public");
        await mkdir(publicDir);
        for (const f of files)
          await writeFile(path.join(publicDir, path.basename(f.name)), f.data);
      }
      const writeJob = (conservative: boolean) =>
        writeFile(
          jobFile,
          JSON.stringify({
            props,
            output,
            ...(compositionId && { compositionId }),
            ...(publicDir && { publicDir }),
            ...(conservative && { conservative }),
          }),
        );
      await writeJob(false);
      const tsxCli = createRequire(path.join(dir, "package.json")).resolve(
        "tsx/cli",
      );
      const attempt = async (): Promise<RenderResult> => {
        const stdout = await new Promise<string>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [tsxCli, path.join(dir, "src", "render.ts"), jobFile],
            { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
          );
          let out = "";
          child.stdout.on("data", (d: Buffer) => (out += d.toString()));
          child.stderr.on("data", () => undefined);
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(
              new Error(
                `Rendering exceeded ${Math.round(timeoutMs / 60_000)} minutes and was stopped.`,
              ),
            );
          }, timeoutMs);
          child.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
          child.on("close", () => {
            clearTimeout(timer);
            resolve(out);
          });
        });
        const last = stdout.trim().split("\n").filter(Boolean).pop() ?? "{}";
        const result = JSON.parse(last) as {
          ok?: boolean;
          meta?: RenderResult["meta"];
          problems?: string[];
          error?: string;
        };
        const file = existsSync(output) ? await readFile(output) : null;
        return {
          ok: Boolean(result.ok) && Boolean(file),
          file,
          meta: result.meta ?? null,
          problems: result.problems ?? [],
          error:
            result.error ?? (file ? null : "The renderer produced no file."),
        };
      };
      let outcome = await attempt();
      // "No frame found at position" means the footage frame cache evicted a frame before it was used, which happens when memory
      // runs short. It is retried once, with the lightest render settings (see apps/video/src/render-resources.ts).
      const outOfFrames = () =>
        !outcome.ok &&
        Boolean(files?.length) &&
        /No frame found at position/.test(outcome.error ?? "");
      if (outOfFrames()) {
        await rm(output, { force: true });
        await writeJob(true);
        outcome = await attempt();
        if (outOfFrames())
          outcome = {
            ...outcome,
            error: `The renderer ran short of memory while reading the footage, also with its lightest settings. Close other programs, or render on a machine with more memory, then try again. (${(outcome.error ?? "").match(/No frame found at position \d+/)?.[0]})`,
          };
      }
      return outcome;
    } catch (error) {
      return {
        ok: false,
        file: null,
        meta: null,
        problems: [],
        error:
          error instanceof Error
            ? error.message.slice(0, 400)
            : "Rendering failed",
      };
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

/**
 * Reads the metadata of an uploaded video in an isolated child process (apps/video/src/probe.ts). The file is parsed there,
 * with a timeout, so a malformed upload cannot affect the API process.
 */
const lastLine = (out: string) =>
  out
    .trim()
    .split(String.fromCharCode(10))
    .map((l) => l.trim())
    .filter(Boolean)
    .pop() ?? "{}";

export function createProcessProbe(dir: string): MediaProbe {
  return async (data, { timeoutMs }) => {
    const work = await mkdtemp(path.join(tmpdir(), "mp-probe-"));
    const file = path.join(work, "input.bin");
    try {
      await writeFile(file, data);
      const tsxCli = createRequire(path.join(dir, "package.json")).resolve(
        "tsx/cli",
      );
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [tsxCli, path.join(dir, "src", "probe.ts"), file],
          { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
        let out = "";
        child.stdout.on("data", (d: Buffer) => (out += d.toString()));
        child.stderr.on("data", () => undefined);
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Reading the file took too long."));
        }, timeoutMs);
        child.on("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on("close", () => {
          clearTimeout(timer);
          resolve(out);
        });
      });
      const r = JSON.parse(lastLine(stdout)) as {
        ok?: boolean;
        meta?: MediaMeta;
        error?: string;
      };
      return r.ok && r.meta
        ? { ok: true, meta: r.meta }
        : {
            ok: false,
            error: r.error ?? "The file could not be read as a video.",
          };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error
            ? error.message.slice(0, 200)
            : "The file could not be read.",
      };
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
