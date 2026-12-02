'use client';

import { useEffect, useRef } from 'react';
import { ALL_LISTINGS } from '@mp/shared';
import { configurationFromQuery } from '@/features/insight/configuration';
import { Field, Input } from '@/components/ui/form';

/** A comma-separated field as a list of places. */
export const placeList = (value: string) => value.split(',').map((x) => x.trim()).filter(Boolean);

export interface TargetForm {
  runLocations: string;
  aboutLocations: string;
  intake: string;
  context: string;
}
export const EMPTY_TARGET: TargetForm = { runLocations: '', aboutLocations: '', intake: '', context: '' };

/** Fills the form from a recommendation that was opened as a link. */
export function useRecommendedTarget(fill: (patch: Partial<TargetForm>) => void) {
  const apply = useRef(fill);
  useEffect(() => {
    const found = configurationFromQuery(window.location.search);
    if (found) apply.current(found);
  }, []);
}

/** The form as the discovery request. */
export const targetBody = (t: TargetForm) => ({ runLocations: placeList(t.runLocations), aboutLocations: placeList(t.aboutLocations), ...(t.intake.trim() && { intake: t.intake.trim() }), ...(t.context.trim() && { context: t.context.trim() }) });

/**
 * The inputs of every objective's opportunity discovery: where the output runs, what it is about (nothing means all
 * Ivyhuts listings), the intake and any context. `noun` names the output in the plural, such as "ads" or "videos".
 */
export function TargetFields({ noun, value, onChange }: { noun: string; value: TargetForm; onChange: (patch: Partial<TargetForm>) => void }) {
  return (
    <>
      <h2 className="text-sm font-semibold">Locations</h2>
      <p className="mt-0.5 text-xs text-muted">Say where the {noun} should run, and what they are about. Separate several places with commas.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label={`Where should the ${noun} run?`}>{(p) => <Input {...p} placeholder="India, Dubai" value={value.runLocations} onChange={(e) => onChange({ runLocations: e.target.value })} />}</Field>
        <Field label={`Which locations are the ${noun} about? (optional)`}>{(p) => <Input {...p} placeholder="London, University of Leeds" value={value.aboutLocations} onChange={(e) => onChange({ aboutLocations: e.target.value })} />}</Field>
      </div>
      <p className="mt-1.5 text-xs text-muted" aria-live="polite">{placeList(value.aboutLocations).length ? `The ${noun} will be about these countries, cities or universities.` : `No location named here: the ${noun} will be about ${ALL_LISTINGS.replace('All', 'all')}.`}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="Intake">{(p) => <Input {...p} placeholder="September" value={value.intake} onChange={(e) => onChange({ intake: e.target.value })} />}</Field>
        <Field label="Context (optional)">{(p) => <Input {...p} maxLength={600} placeholder="What matters this season" value={value.context} onChange={(e) => onChange({ context: e.target.value })} />}</Field>
      </div>
    </>
  );
}
