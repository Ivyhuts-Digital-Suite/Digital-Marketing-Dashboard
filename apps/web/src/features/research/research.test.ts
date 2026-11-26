import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FRESHNESS_STATES, RESEARCH_KINDS, RESEARCH_TYPE_DEFS, SESSION_FINDING_KINDS } from '@mp/shared';
import { stageForPath } from '@/lib/workflow';
import { NAVIGATION, matchNavItem } from '@/lib/navigation';
import { OBJECTIVE_TYPE_DEFS } from '@mp/shared';
import '@/features/objectives/instances/addons';
import { resolveAddon } from '@/features/objectives/instances/step-surfaces';
import { ConfidencePips, FreshnessBadge, KIND_LOOK, KindBadge } from './badges';

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('research UI building blocks', () => {
  it('says every freshness state in words, with the age when it is known', () => {
    for (const state of FRESHNESS_STATES) expect(html(createElement(FreshnessBadge, { state })), state).toMatch(/Fresh|Aging|Stale|Refresh requested|Refreshing|Refresh failed|No data yet/);
    expect(html(createElement(FreshnessBadge, { state: 'AGING', ageHours: 100 }))).toContain('4 days old');
    expect(html(createElement(FreshnessBadge, { state: 'FRESH', ageHours: 5 }))).toContain('5 h old');
    expect(html(createElement(FreshnessBadge, { state: 'FRESH', ageHours: 0.03 }))).toContain('2 min old');
    expect(html(createElement(FreshnessBadge, { state: 'NEVER', ageHours: null }))).not.toContain('old');
  });

  it('keeps facts, provider figures, observations, inferences and AI output visibly different', () => {
    const labels = SESSION_FINDING_KINDS.map((k) => html(createElement(KindBadge, { kind: k })));
    expect(new Set(labels).size).toBe(SESSION_FINDING_KINDS.length);
    expect(html(createElement(KindBadge, { kind: 'INFERENCE', aiGenerated: true }))).toMatch(/Inference[\s\S]*AI/);
    expect(html(createElement(KindBadge, { kind: 'VERIFIED_FACT' }))).not.toContain('>AI<');
    expect(KIND_LOOK.PROVIDER_METRIC.meaning).toMatch(/Not independently verified/);
    expect(KIND_LOOK.INFERENCE.meaning).toMatch(/may be wrong/);
    expect(KIND_LOOK.RECOMMENDATION.meaning).toMatch(/not a fact/);
  });

  it('shows confidence as marks and as a word', () => {
    expect(html(createElement(ConfidencePips, { level: 'HIGH' }))).toContain('high');
    expect((html(createElement(ConfidencePips, { level: 'LOW' })).match(/bg-primary"/g) ?? []).length).toBe(1);
    expect((html(createElement(ConfidencePips, { level: 'HIGH' })).match(/bg-primary"/g) ?? []).length).toBe(3);
  });
});

describe('research in the application', () => {
  it('belongs to the Discover stage and is reachable by title, without changing the primary navigation', () => {
    expect(stageForPath('/research')).toBe('discover');
    expect(stageForPath('/research/0123456789abcdef01234567')).toBe('discover');
    expect(stageForPath('/intelligence/research')).toBe('discover');
    expect(matchNavItem('/research/0123456789abcdef01234567')?.item.title).toBe('Research Hub');
    expect(NAVIGATION.map((s) => s.title)).toEqual(['Home', 'Objectives', 'Marketing Intelligence', 'Management']);
  });

  it('plugs into objective steps through the add-on registry, only where the workflow marks a research surface', () => {
    expect(resolveAddon({ surface: 'research' })).toBeTypeOf('function');
    for (const s of ['editor', 'preview', 'builder', 'strategy', 'review', null] as const) expect(resolveAddon({ surface: s })).toBeNull();
  });

  it('defines a freshness policy and its context for every category, with positive, ordered windows', () => {
    expect(RESEARCH_KINDS).toHaveLength(14);
    for (const k of RESEARCH_KINDS) {
      const d = RESEARCH_TYPE_DEFS[k];
      expect(d.freshness.staleHours, k).toBeGreaterThan(d.freshness.freshHours);
      expect(d.capabilities.length, k).toBeGreaterThan(0);
      expect(d.context.required.length + (d.context.any?.length ?? 0), k).toBeGreaterThan(0);
    }
    // Research is available to the same members who can read objectives of every type.
    expect(Object.keys(OBJECTIVE_TYPE_DEFS)).toHaveLength(6);
  });
});
