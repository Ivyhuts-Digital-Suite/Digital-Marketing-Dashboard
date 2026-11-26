import { describe, expect, it } from 'vitest';
import { latestWorkflow, UGC_CROP, UGC_LIMITS, ugcCropGeometry } from '@mp/shared';
import { resolveSurface } from '@/features/objectives/instances/step-surfaces';
import './surfaces';
import './surfaces-ugc';

describe('UGC video surfaces', () => {
  it('registers a workspace for every step of the latest UGC workflow, and organic-only steps stay organic', () => {
    const steps = latestWorkflow('UGC_VIDEO').steps;
    expect(steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creator-brief', 'footage', 'composition', 'production', 'review', 'publishing', 'measurement']);
    for (const s of steps) expect(resolveSurface('UGC_VIDEO', { id: s.id, surface: s.surface }), s.id).toBeTypeOf('function');
    expect(resolveSurface('UGC_VIDEO', { id: 'script', surface: undefined })).toBeNull();
    expect(resolveSurface('REMOTION_VIDEO', { id: 'footage', surface: undefined })).toBeNull();
  });

  it('places footage by the same cover geometry the renderer uses, keeping the aspect ratio', () => {
    const landscape = ugcCropGeometry({ width: 1920, height: 1080 }, { x: 0, y: 0, zoom: 1 });
    expect(landscape.h).toBeCloseTo(1, 5);
    expect(landscape.w / landscape.h).toBeCloseTo(1920 / 1080, 5);
    expect(landscape.left).toBeCloseTo(-(landscape.w - 1) / 2, 5);
    const portrait = ugcCropGeometry({ width: 1080, height: 1920 }, { x: 0, y: 0, zoom: 2 });
    expect(portrait.w).toBeCloseTo(2, 5);
    expect(portrait.h / portrait.w).toBeCloseTo(1920 / 1080, 5);
    const shifted = ugcCropGeometry({ width: 1920, height: 1080 }, { x: UGC_CROP.offsetMax, y: 0, zoom: 1 });
    expect(shifted.left).toBeCloseTo(-(landscape.w - 1), 5);
    const square = ugcCropGeometry({ width: 1000, height: 1000 }, { x: 0, y: 0, zoom: 1 });
    expect([square.w, square.h]).toEqual([1, 1]);
    expect(square.left).toBeCloseTo(0, 5);
    expect(square.top).toBeCloseTo(0, 5);
  });

  it('keeps clip and scene limits in sensible bounds', () => {
    expect(UGC_LIMITS.clipsPerProject).toBeGreaterThan(1);
    expect(UGC_LIMITS.minClipSeconds).toBeGreaterThan(0);
    expect(UGC_CROP.zoomMax).toBeGreaterThan(UGC_CROP.zoomMin);
  });
});
