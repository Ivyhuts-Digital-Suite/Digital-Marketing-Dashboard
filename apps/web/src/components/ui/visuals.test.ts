import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Briefcase } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { WorkflowLoop } from '@/features/workflow/loop';
import { STAGES, type StageId, type StageStatus } from '@/lib/workflow';
import { Donut } from './donut';
import { PriorityBoard } from './priority-board';
import { StatusFlow } from './status-flow';

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('donut', () => {
  const segments = [
    { key: 'GOOGLE_ADS', label: 'Google Ads', value: 75, color: 'var(--chart-google)', display: '$75' },
    { key: 'META_ADS', label: 'Meta Ads', value: 25, color: 'var(--chart-meta)', display: '$25' },
  ];

  it('shows each share with its name, amount and percentage, so colour is never the only signal', () => {
    const out = html(createElement(Donut, { segments, caption: 'Spend by channel' }));
    expect(out).toContain('aria-label="Spend by channel"');
    expect(out).toContain('Google Ads');
    expect(out).toContain('75%');
    expect(out).toContain('25%');
    expect(out).toContain('$75');
  });

  it('marks the selected segment and dims the others', () => {
    const out = html(createElement(Donut, { segments, caption: 'x', selected: 'META_ADS', onSelect: () => undefined }));
    expect(out).toContain('aria-pressed="true"');
    expect(out).toContain('aria-pressed="false"');
    expect(out).toContain('opacity="0.35"');
  });

  it('draws nothing for an empty or all-zero set, leaving the caller to explain why', () => {
    expect(html(createElement(Donut, { segments: [], caption: 'x' }))).toBe('');
    expect(html(createElement(Donut, { segments: [{ ...segments[0]!, value: 0 }, { ...segments[1]!, value: -4 }], caption: 'x' }))).toBe('');
  });

  it('places each arc after the one before it', () => {
    const out = html(createElement(Donut, { segments, caption: 'x' }));
    expect(out).toContain('stroke-dashoffset="0"'); // first arc starts at the top
    expect(out).toContain('stroke-dashoffset="-75"'); // second starts after 75%
  });
});

describe('status flow', () => {
  it('shows real counts, an unknown count as a dash, and links where the items live', () => {
    const out = html(createElement(StatusFlow, { caption: 'Work', steps: [{ key: 'a', label: 'Approved', count: 3, icon: Briefcase, tone: 'primary', href: '/approvals' }, { key: 'b', label: 'Scheduled', count: null, icon: Briefcase, tone: 'neutral' }, { key: 'c', label: 'Failed', count: 0, icon: Briefcase, tone: 'neutral' }] }));
    expect(out).toContain('>3<');
    expect(out).toContain('>—<');
    expect(out).toContain('>0<');
    expect(out).toContain('href="/approvals"');
    expect(out).toContain('aria-label="Work"');
  });
});

describe('priority board', () => {
  const items = [
    { key: '1', title: 'Search campaign', priority: 'HIGH' as const, phase: 'Phase 1' },
    { key: '2', title: 'Pricing page', priority: 'MEDIUM' as const, phase: 'Phase 2' },
    { key: '3', title: 'Loose idea', priority: 'LOW' as const, phase: 'Nowhere' },
  ];

  it('places initiatives by priority row and phase column, with unknown phases under Unscheduled', () => {
    const out = html(createElement(PriorityBoard, { items, phases: ['Phase 1', 'Phase 2'], caption: 'Initiatives by priority and phase' }));
    expect(out).toContain('Phase 1');
    expect(out).toContain('Phase 2');
    expect(out).toContain('Unscheduled');
    expect(out.indexOf('Search campaign')).toBeLessThan(out.indexOf('Pricing page'));
    expect(out).toContain('High priority');
  });

  it('renders nothing when there are no initiatives, rather than an empty grid', () => {
    expect(html(createElement(PriorityBoard, { items: [], phases: [], caption: 'x' }))).toBe('');
  });
});

describe('workflow loop', () => {
  const stages = Object.fromEntries(STAGES.map((s, i) => [s.id, { id: s.id, state: i === 0 ? 'complete' : i === 2 ? 'attention' : 'not-started', pending: i === 2 ? 4 : 0, progress: null, headline: 'h' } satisfies StageStatus])) as Record<StageId, StageStatus>;

  it('links every stage in order, shows the pending count and marks progress', () => {
    const out = html(createElement(WorkflowLoop, { stages, current: 'discover', done: 1, total: 9 }));
    for (const s of STAGES) expect(out).toContain(`href="/workflow/${s.id}"`);
    expect(out).toContain('2. Discover');
    expect(out).toContain('4 waiting for a decision');
    expect(out).toContain('stages in use');
    expect(out.indexOf('1. ')).toBeLessThan(out.indexOf('9. '));
  });

  it('still renders while status is loading', () => {
    expect(html(createElement(WorkflowLoop, { stages: undefined, current: null, done: 0, total: 9 }))).toContain('The marketing lifecycle as a loop');
  });
});
