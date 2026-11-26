/**
 * How a render that reads footage is run, given the memory available when it starts. Remotion extracts footage frames into an
 * in-memory cache and opens one browser tab per unit of concurrency; when memory runs out the cache evicts frames before they are
 * used and the render fails with "No frame found at position". These settings change only how many frames are worked on at
 * once, never the resolution, frame rate, codec or quality of the output. Renders without footage are not affected.
 *
 * The thresholds come from repeated 1080×1920, 18-second renders on an 8 GB Windows machine (see docs/UGC_OBJECTIVE.md). They
 * are compared with the memory the render process sees at its start, before bundling and the browser take their share.
 */
const MB = 1024 * 1024;

export const RENDER_MEMORY = {
  /** At or above this, Remotion's own defaults are used. */
  fullBytes: 2048 * MB,
  /** At or above this, two frames at a time. Below it, one at a time with a small footage cache. */
  reducedBytes: 1024 * MB,
  /** Below this a footage render is not attempted: renders that started with less failed. */
  minimumBytes: 600 * MB,
  lowCacheBytes: 256 * MB,
} as const;

export interface RenderSettings {
  concurrency?: number;
  offthreadVideoThreads?: number;
  offthreadVideoCacheSizeInBytes?: number;
}

export type RenderPlan = { mode: 'DEFAULT' | 'REDUCED' | 'LOW'; options: RenderSettings } | { mode: 'REFUSE'; options: RenderSettings; message: string };

const LOW: RenderSettings = { concurrency: 1, offthreadVideoThreads: 1, offthreadVideoCacheSizeInBytes: RENDER_MEMORY.lowCacheBytes };

export function planRender(input: { availableBytes: number; hasFootage: boolean; conservative?: boolean; cpus: number }): RenderPlan {
  if (!input.hasFootage) return { mode: 'DEFAULT', options: {} };
  if (input.availableBytes < RENDER_MEMORY.minimumBytes) {
    return {
      mode: 'REFUSE',
      options: {},
      message: `Not enough free memory to render this footage: ${Math.round(input.availableBytes / MB)} MB is free and at least ${RENDER_MEMORY.minimumBytes / MB} MB is needed. Close other programs, or render on a machine with more memory, then try again.`,
    };
  }
  // A retry after a memory failure always uses the lightest settings.
  if (input.conservative || input.availableBytes < RENDER_MEMORY.reducedBytes) return { mode: 'LOW', options: LOW };
  if (input.availableBytes < RENDER_MEMORY.fullBytes) return { mode: 'REDUCED', options: { concurrency: Math.max(1, Math.min(2, input.cpus)) } };
  return { mode: 'DEFAULT', options: {} };
}
