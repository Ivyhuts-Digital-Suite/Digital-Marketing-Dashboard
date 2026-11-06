'use client';

import { useState } from 'react';
import type { CrmUserRef } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useMembers } from '@/features/workspace/queries';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Select } from '@/components/ui/form';
import { Alert } from '@/components/ui/primitives';
import { useCrmMutation } from './api';

/** Owner and sharing for a lead, contact, company or deal (requires `crm:assign`). */
export function AssignDialog({ open, onClose, path, owner, sharedWith, version }: { open: boolean; onClose: () => void; path: string; owner: CrmUserRef | null; sharedWith: CrmUserRef[]; version: number }) {
  const members = useMembers();
  const active = members.data?.filter((m) => m.status === 'ACTIVE') ?? [];
  const [ownerId, setOwnerId] = useState(owner?.id ?? '');
  const [shared, setShared] = useState<Set<string>>(new Set(sharedWith.map((u) => u.id)));
  const [seen, setSeen] = useState(version);
  if (seen !== version) {
    setSeen(version);
    setOwnerId(owner?.id ?? '');
    setShared(new Set(sharedWith.map((u) => u.id)));
  }
  const [error, setError] = useState<string | null>(null);
  const save = useCrmMutation(() => ({ path, method: 'PUT', body: { ownerId: ownerId || null, sharedWith: [...shared].filter((id) => id !== ownerId), version } }));
  return (
    <Dialog open={open} onClose={onClose} title="Owner & sharing" description="Sales reps see records they own or that are shared with them. Managers and admins see everything.">
      <div className="space-y-4">
        <Field label="Owner">
          {(p) => (
            <Select {...p} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">Unassigned</option>
              {active.map((m) => (
                <option key={m.user.id} value={m.user.id}>
                  {m.user.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">Shared with</legend>
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
            {active
              .filter((m) => m.user.id !== ownerId)
              .map((m) => (
                <label key={m.user.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    checked={shared.has(m.user.id)}
                    onChange={(e) => {
                      const next = new Set(shared);
                      if (e.target.checked) next.add(m.user.id);
                      else next.delete(m.user.id);
                      setShared(next);
                    }}
                  />
                  {m.user.name}
                </label>
              ))}
          </div>
        </fieldset>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={async () => {
              setError(null);
              try {
                await save.mutateAsync(undefined);
                onClose();
              } catch (e) {
                setError(apiFormErrors(e).message);
              }
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
