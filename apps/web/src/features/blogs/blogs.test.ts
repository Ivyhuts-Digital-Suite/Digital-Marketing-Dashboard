import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BLOG_AI_ACTIONS, BLOG_AI_ACTION_LABELS, latestWorkflow, OBJECTIVE_TYPE_DEFS } from '@mp/shared';
import { resolveSurface } from '@/features/objectives/instances/step-surfaces';
import './surfaces';
import { arr, day, Panel, rec, str, when } from './ui';

describe('Blog objective surfaces', () => {
  const steps = latestWorkflow('BLOG').steps;

  it('registers a workspace for every step of the Blog workflow, and none for other objectives', () => {
    expect(steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'seo', 'review', 'publishing', 'measurement']);
    for (const s of steps) expect(resolveSurface('BLOG', { id: s.id, surface: s.surface }), s.id).toBeTypeOf('function');
    // Steps of other objectives keep the generic notes area (only their own registered surfaces apply).
    expect(resolveSurface('GOOGLE_ADS', { id: 'creation', surface: undefined })).toBeNull();
    expect(resolveSurface('META_CAMPAIGN', { id: 'opportunity', surface: undefined })).toBeNull();
  });

  it('keeps the research step on the shared research surface kind so the Phase 3 add-on still renders', () => {
    expect(steps.find((s) => s.id === 'research')!.surface).toBe('research');
    expect(OBJECTIVE_TYPE_DEFS.BLOG.permissions.read).toBe('content:read');
  });

  it('labels every AI action in words', () => {
    for (const a of BLOG_AI_ACTIONS) expect(BLOG_AI_ACTION_LABELS[a], a).toMatch(/\w{4}/);
  });
});

describe('blog UI helpers', () => {
  it('reads loose step output safely', () => {
    expect(str(3)).toBe('');
    expect(str('x')).toBe('x');
    expect(rec([1])).toEqual({});
    expect(rec(null)).toEqual({});
    expect(arr('x')).toEqual([]);
    expect(arr([1, 2])).toEqual([1, 2]);
    expect(day(null)).toBe('');
    expect(when(undefined)).toBe('');
    expect(day('2026-11-01T00:00:00.000Z')).toMatch(/2026/);
  });

  it('renders a panel with its title and description', () => {
    const html = renderToStaticMarkup(// eslint-disable-next-line react/no-children-prop -- Panel requires children and this file has no JSX
    createElement(Panel, { title: 'SEO check', description: 'It does not predict rankings.', children: createElement('p', null, 'body') }));
    expect(html).toContain('SEO check');
    expect(html).toContain('It does not predict rankings.');
    expect(html).toContain('body');
  });
});
