import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PipelineBar, UpcomingStrip } from '@/features/content-studio/visuals';
import { Disclosure } from './disclosure';
import { EmptyState } from './states';
import { Funnel } from './funnel';
import { InsightCard } from './insight-card';
import { ProgressRing } from './progress-ring';
import { Timeline } from './timeline';

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('shared visual components render with accessible output', () => {
  it('progress ring clamps its value and labels itself for screen readers', () => {
    expect(html(createElement(ProgressRing, { value: 140, label: 'Stages in use' }))).toContain('aria-label="Stages in use: 100 percent"');
    expect(html(createElement(ProgressRing, { value: Number.NaN, label: 'x' }))).toContain('x: 0 percent');
  });

  it('funnel scales bars to the largest step and hides an empty funnel', () => {
    const out = html(createElement(Funnel, { caption: 'Leads', steps: [{ key: 'a', label: 'Leads', value: 20 }, { key: 'b', label: 'Qualified', value: 5 }] }));
    expect(out).toContain('aria-label="Leads"');
    expect(out).toContain('25% of the step before');
    expect(out).toContain('width:100%');
    expect(html(createElement(Funnel, { caption: 'Leads', steps: [{ key: 'a', label: 'Leads', value: 0 }] }))).toContain('Nothing to show');
  });

  it('insight card states its kind in words, not only colour, and keeps evidence behind a disclosure', () => {
    const out = html(createElement(InsightCard, { kind: 'problem', title: 'Spend without results', why: 'It cannot be judged.', next: 'Check tracking.', layer: 'verified', evidence: createElement('p', null, 'Spend 100') }));
    expect(out).toContain('Needs attention');
    expect(out).toContain('From your data');
    expect(out).toContain('<details');
    expect(out).toContain('Evidence and limits');
  });

  it('timeline renders phases in order with a screen-reader priority label', () => {
    const out = html(createElement(Timeline, { caption: 'Roadmap', phases: [{ key: 'p1', label: 'Phase 1', when: 'Weeks 1-4', items: [{ key: 'i1', title: 'Launch search', priority: 'HIGH' }] }, { key: 'p2', label: 'Phase 2', items: [] }] }));
    expect(out.indexOf('Phase 1')).toBeLessThan(out.indexOf('Phase 2'));
    expect(out).toContain('(high priority)');
    expect(html(createElement(Timeline, { caption: 'Roadmap', phases: [] }))).toBe('');
  });

  it('empty state explains what is happening and what to do', () => {
    const out = html(createElement(EmptyState, { title: 'No strategy yet', description: 'Not enough evidence.', hint: 'It is generated automatically once there is enough.' }));
    expect(out).toContain('No strategy yet');
    expect(out).toContain('generated automatically');
  });

  it('disclosure uses the native element so keyboards and screen readers work', () => {
    // eslint-disable-next-line react/no-children-prop -- this test file has no JSX; children is a required prop
    expect(html(createElement(Disclosure, { summary: 'More', children: 'Detail' }))).toMatch(/<details[^>]*><summary/);
  });

  it('content pipeline bar shows real counts with names, and the schedule strip describes each day in words', () => {
    const bar = html(createElement(PipelineBar, { order: ['DRAFT', 'APPROVED'], counts: { DRAFT: 3, APPROVED: 1 } }));
    expect(bar).toContain('>3<');
    expect(bar).toContain('Draft');
    const day = new Date(2026, 10, 21);
    const strip = html(createElement(UpcomingStrip, { today: day, events: [{ id: 'e1', title: 'Launch post', date: '2026-11-21' }] }));
    expect(strip).toContain('1 scheduled: Launch post');
    expect(strip).toContain('nothing scheduled');
    expect((strip.match(/<li/g) ?? []).length).toBe(14);
  });
});
