'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/features/crm/presentation';
import { orgKey, useWorkspace } from '@/lib/session';
import { useAiMutation } from './api';

/** A decision on a recommendation. Decisions only record the outcome: they never change campaigns, budgets or content. */
export interface DecisionKind {
  action: string;
  label: string;
  /** Past tense for the success toast. */
  done: string;
  tone: 'primary' | 'secondary' | 'danger';
  /** Consequential decisions ask for confirmation first. */
  confirm?: { title: string; body: string };
}

export const DECISIONS: Record<string, DecisionKind> = {
  submit: { action: 'submit', label: 'Submit for review', done: 'Submitted for review', tone: 'secondary' },
  accept: {
    action: 'accept',
    label: 'Approve',
    done: 'Recommendation approved',
    tone: 'primary',
    confirm: { title: 'Approve this recommendation?', body: 'Approving records your decision and lets the team start the work. It does not change any campaign, budget, audience or content by itself.' },
  },
  reject: {
    action: 'reject',
    label: 'Dismiss',
    done: 'Recommendation dismissed',
    tone: 'secondary',
    confirm: { title: 'Dismiss this recommendation?', body: 'It moves to Rejected. You can reopen it later from the Recommendations page.' },
  },
  start: { action: 'start', label: 'Start work', done: 'Marked in progress', tone: 'secondary' },
  complete: { action: 'complete', label: 'Mark completed', done: 'Marked completed', tone: 'secondary' },
  reopen: { action: 'reopen', label: 'Reopen', done: 'Reopened for review', tone: 'secondary' },
  archive: {
    action: 'archive',
    label: 'Archive',
    done: 'Archived',
    tone: 'secondary',
    confirm: { title: 'Archive this recommendation?', body: 'Archived recommendations are hidden from active lists but kept in the audit history.' },
  },
};

/**
 * Runs a decision through the existing review endpoint (with the record version for conflict detection).
 * Consequential decisions open a confirmation dialog that also accepts an optional note.
 */
export function useRecommendationDecision(recommendation: { id: string; title: string; version: number }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { organization } = useWorkspace();
  const [pending, setPending] = useState<DecisionKind | null>(null);
  const [note, setNote] = useState('');
  const mutation = useAiMutation((b: { action: string; note?: string }) => ({
    path: `/ai/recommendations/${recommendation.id}/decision`,
    method: 'POST',
    body: { action: b.action, version: recommendation.version, ...(b.note?.trim() && { note: b.note.trim() }) },
  }));

  const run = (kind: DecisionKind, withNote?: string) =>
    mutation.mutate(
      { action: kind.action, ...(withNote && { note: withNote }) },
      {
        onSuccess: () => {
          // The Command Center caches its own payload; refresh it so the decision shows immediately.
          void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'intelligence') });
          setPending(null);
          setNote('');
          toast.show(`${kind.done}: ${recommendation.title}`);
        },
        onError: (error) => toast.show(errorMessage(error), 'danger'),
      },
    );

  const request = (kind: DecisionKind) => {
    if (kind.confirm) {
      mutation.reset();
      setPending(kind);
    } else run(kind);
  };

  const dialog = (
    <Dialog open={Boolean(pending)} onClose={() => !mutation.isPending && setPending(null)} title={pending?.confirm?.title ?? ''} description={pending?.confirm?.body}>
      <div className="space-y-3">
        <p className="truncate text-sm font-medium text-foreground">{recommendation.title}</p>
        <Input aria-label="Note (optional)" placeholder="Note (optional)" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        {mutation.isError && <Alert tone="danger">{errorMessage(mutation.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setPending(null)} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button variant={pending?.tone === 'primary' ? 'primary' : 'secondary'} loading={mutation.isPending} onClick={() => pending && run(pending, note)}>
            {pending?.label}
          </Button>
        </div>
      </div>
    </Dialog>
  );

  return { request, busy: mutation.isPending ? mutation.variables?.action : undefined, dialog };
}
