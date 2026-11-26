'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { CAPABILITY_LABELS, RESEARCH_KINDS, RESEARCH_TYPE_DEFS, type ResearchKind } from '@mp/shared';
import type { CompetitorOverviewDto, ResearchSessionDto } from '@mp/types';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert } from '@/components/ui/primitives';
import { friendlyError } from '@/components/ui/states';
import { apiRequest } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import { useResearchAvailability, useResearchMutation } from './api';

const NEEDS = { country: 'Country', city: 'City', university: 'University', topic: 'Topic', keywords: 'Keywords', competitors: 'Competitors', intake: 'Intake' } as const;

/**
 * Starts a research session. It shows, before anything runs, which capabilities will be used and which
 * cannot be (and why), so nothing is promised that no provider can deliver.
 */
export function NewResearchDialog({ open, onClose, onCreated, initialType = 'MARKET', objective, title = 'New research' }: { open: boolean; onClose: () => void; onCreated: (s: ResearchSessionDto) => void; initialType?: ResearchKind; objective?: { objectiveId: string; stepId: string }; title?: string }) {
  const { organization, can } = useWorkspace();
  const availability = useResearchAvailability();
  const create = useResearchMutation();
  const [type, setType] = useState<ResearchKind>(initialType);
  const [f, setF] = useState({ country: '', city: '', university: '', intake: '', topic: '', keywords: '', name: '' });
  const [competitors, setCompetitors] = useState<string[]>([]);
  const [synthesize, setSynthesize] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const def = RESEARCH_TYPE_DEFS[type];
  const wantsCompetitors = def.capabilities.some((c) => c.startsWith('competitor_'));
  const competitorList = useQuery({ queryKey: orgKey(organization.id, 'research', 'competitors'), queryFn: () => apiRequest<CompetitorOverviewDto>('/research/competitors', { organizationId: organization.id }), enabled: open && wantsCompetitors });
  const info = availability.data?.types.find((t) => t.type === type);
  const reasons = (availability.data?.capabilities ?? []).filter((c) => info?.unavailable.includes(c.capability));
  const synth = availability.data?.synthesis;
  const required = new Set<string>(def.context.required);
  const anyOf = new Set<string>(def.context.any ?? []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const clean = (v: string) => v.trim() || undefined;
    try {
      const r = await create.mutateAsync({
        path: '/sessions', method: 'POST',
        body: {
          type, ...(clean(f.name) && { title: clean(f.name) }), synthesize: synthesize && Boolean(synth?.available),
          context: { country: clean(f.country), city: clean(f.city), university: clean(f.university), intake: type === 'INTAKE' ? clean(f.intake) : undefined, topic: clean(f.topic), keywords: f.keywords.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 10), competitorIds: competitors },
          ...(objective && { objective }),
        },
      });
      if (r.session) onCreated(r.session);
      onClose();
    } catch (err) {
      setError(friendlyError(err).message);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={title} description="Research asks providers for sources and data, keeps every source, and labels what is a fact, a provider figure, an observation or an inference." size="lg">
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="What kind of research?" hint={def.description}>
          {(p) => (
            <Select {...p} value={type} onChange={(e) => setType(e.target.value as ResearchKind)}>
              {RESEARCH_KINDS.map((k) => <option key={k} value={k}>{RESEARCH_TYPE_DEFS[k].label}</option>)}
            </Select>
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          {(['country', 'city', 'university', 'topic'] as const).map((k) => (
            <Field key={k} label={`${NEEDS[k]}${required.has(k) ? '' : anyOf.has(k) ? ' (one of these)' : ' (optional)'}`}>
              {(p) => <Input {...p} maxLength={k === 'topic' ? 300 : 160} required={required.has(k)} value={f[k]} onChange={set(k)} />}
            </Field>
          ))}
          {type === 'INTAKE' && <Field label="Intake (optional)" hint="For example “September”.">{(p) => <Input {...p} maxLength={60} value={f.intake} onChange={set('intake')} />}</Field>}
          <Field label={`Keywords${anyOf.has('keywords') ? ' (one of these)' : ' (optional)'}`} hint="Separate with commas, up to ten.">{(p) => <Input {...p} value={f.keywords} onChange={set('keywords')} />}</Field>
        </div>
        {wantsCompetitors && (
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">Competitors{anyOf.has('competitors') ? ' (one of these)' : ''}</legend>
            {competitorList.data?.competitors.length ? (
              <div className="flex flex-wrap gap-2">
                {competitorList.data.competitors.map((c) => (
                  <label key={c.id} className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-sm">
                    <input type="checkbox" checked={competitors.includes(c.id)} onChange={(e) => setCompetitors(e.target.checked ? [...competitors, c.id].slice(0, 10) : competitors.filter((x) => x !== c.id))} />
                    {c.name}
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted">{competitorList.isPending ? 'Loading competitors…' : 'No confirmed competitors yet. Add them under Competitor Intelligence.'}</p>
            )}
          </fieldset>
        )}
        <Field label="Name (optional)">{(p) => <Input {...p} maxLength={160} placeholder="A short name for this research" value={f.name} onChange={set('name')} />}</Field>

        <div className="rounded-xl bg-surface-muted px-3.5 py-3 text-sm" aria-live="polite">
          {availability.isPending ? (
            <p className="text-muted">Checking what can run…</p>
          ) : (
            <>
              <p className="font-medium">
                {info?.willRun.length ? `Will use: ${info.willRun.map((c) => CAPABILITY_LABELS[c]).join(', ')}.` : 'Nothing can run for this kind of research right now.'}
              </p>
              {reasons.map((c) => (
                <p key={c.capability} className="mt-1 text-xs text-muted"><span className="font-medium text-foreground">{CAPABILITY_LABELS[c.capability]} unavailable:</span> {c.reason}</p>
              ))}
              {reasons.length > 0 && <p className="mt-1 text-xs"><Link href="/workspace/service-settings" className="text-primary hover:underline">Connect providers under Integrations</Link></p>}
            </>
          )}
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={synthesize && Boolean(synth?.available)} disabled={!synth?.available || !can('ai:use')} onChange={(e) => setSynthesize(e.target.checked)} />
          <span>
            Also ask an AI model to summarise and classify the results
            <span className="block text-xs text-muted">{synth?.available ? 'Its output is labelled as AI-generated and can only cite the sources found.' : (synth?.reason ?? 'Checking…')}</span>
          </span>
        </label>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending} disabled={!info?.willRun.length}>Start research</Button>
        </div>
      </form>
    </Dialog>
  );
}
