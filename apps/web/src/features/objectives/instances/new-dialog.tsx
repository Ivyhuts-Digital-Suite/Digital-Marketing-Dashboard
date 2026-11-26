'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { OBJECTIVE_TYPE_DEFS, type ObjectiveType } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/primitives';
import { friendlyError } from '@/components/ui/states';
import { useObjectiveMutation } from './api';

const EXAMPLE: Record<ObjectiveType, string> = {
  REMOTION_VIDEO: 'Berlin housing tips',
  UGC_VIDEO: 'Roommate stories from Munich',
  BLOG: 'How to find student accommodation in Berlin',
  META_CAMPAIGN: 'Germany winter intake',
  LINKEDIN_CONTENT: 'November student housing series',
  GOOGLE_ADS: 'Germany student housing search',
};

const TEXTAREA = 'block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-subtle hover:border-border-strong focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30';

/** Starts a new instance of an objective, then opens it. Nothing runs until the person starts a step. */
export function NewObjectiveDialog({ type, open, onClose }: { type: ObjectiveType; open: boolean; onClose: () => void }) {
  const def = OBJECTIVE_TYPE_DEFS[type];
  const router = useRouter();
  const create = useObjectiveMutation();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const { objective } = await create.mutateAsync({ path: '/', method: 'POST', body: { type, title: title.trim(), ...(description.trim() && { description: description.trim() }) } });
      setTitle('');
      setDescription('');
      onClose();
      router.push(`/objectives/${def.slug}/${objective.id}`);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={`New ${def.label} objective`} description={`Give this ${def.noun} a name. You can change it later, pause it, and come back whenever you like.`}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="Title">
          {(p) => <Input {...p} required maxLength={160} autoFocus placeholder={EXAMPLE[type]} value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field label="What is it for? (optional)" hint="The goal, audience or context. It stays with the objective.">
          {(p) => <textarea {...p} rows={3} maxLength={2000} className={TEXTAREA} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={create.isPending} disabled={!title.trim()}>Create and open</Button>
        </div>
      </form>
    </Dialog>
  );
}
