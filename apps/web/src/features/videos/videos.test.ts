import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { latestWorkflow, VIDEO_SCRIPT_ACTIONS, VIDEO_SCRIPT_ACTION_LABELS } from '@mp/shared';
import { resolveSurface } from '@/features/objectives/instances/step-surfaces';
import './surfaces';
import { SceneStage } from './surfaces-scenes';
import type { PlanScene, VideoProjectView } from './api';

const format: NonNullable<VideoProjectView['format']> = { width: 1080, height: 1920, fps: 30, aspect: '9:16', brand: { name: 'IVYHUTS', primary: '#17345B', secondary: '#D8AF56', text: '#172C49', background: '#FFF1D2', fontFamily: 'Arial' }, safeArea: { top: 180, bottom: 260, sides: 90 } };
const scene: PlanScene = { id: 's1', section: 'HOOK', kind: 'HOOK', durationSec: 5, heading: 'Moving to Berlin?', body: 'Start early', items: [], data: [], caption: 'One caption', visual: '', narration: '', sourceIds: [], source: null, framing: 'CLOSE_UP', camera: 'PUSH_IN', background: '', grade: '', graphic: '', sound: '', transition: '', claim: '' };

describe('Remotion video surfaces', () => {
  it('registers a workspace for every step of the Remotion workflow, and none leaks to other objectives', () => {
    const steps = latestWorkflow('REMOTION_VIDEO').steps;
    expect(steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'script', 'scene-planning', 'production', 'review', 'publishing', 'measurement']);
    for (const s of steps) expect(resolveSurface('REMOTION_VIDEO', { id: s.id, surface: s.surface }), s.id).toBeTypeOf('function');
    expect(resolveSurface('UGC_VIDEO', { id: 'script', surface: undefined })).toBeNull();
  });

  it('labels every script action in words', () => {
    for (const a of VIDEO_SCRIPT_ACTIONS) expect(VIDEO_SCRIPT_ACTION_LABELS[a], a).toMatch(/\w{4}/);
  });

  it('previews a scene in the video format with its text, caption and duration, and says it is a layout preview', () => {
    const html = renderToStaticMarkup(createElement(SceneStage, { scene, format, imageUrl: null }));
    expect(html).toContain('Layout preview of scene s1');
    expect(html).toContain('Moving to Berlin?');
    expect(html).toContain('Start early');
    expect(html).toContain('One caption');
    expect(html).toContain('5s');
    expect(html).toContain('aspect-ratio:1080 / 1920');
    const checklist = renderToStaticMarkup(createElement(SceneStage, { scene: { ...scene, kind: 'CHECKLIST', items: ['Ask about bills'] }, format, imageUrl: 'blob:x' }));
    expect(checklist).toContain('Ask about bills');
    expect(checklist).toContain('url(blob:x)');
  });
});
