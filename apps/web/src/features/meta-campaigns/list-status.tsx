'use client';

import { Badge } from '@/components/ui/primitives';
import { useGoogleQuery } from '@/features/google-campaigns/api';
import { useMetaQuery, type StatusDto } from './api';
import { APPROVAL_LABEL, APPROVAL_TONE } from './ui';

const LAUNCH = { NOT_READY: ['Not ready for launch preparation', 'neutral'], READY: ['Ready for launch preparation', 'primary'], PREPARED: ['Prepared for manual launch', 'success'] } as const;

/** Approval and launch readiness per advertising objective, from the server's ledger rather than step progress. */
export function useAdStatuses(type: string, ids: string[]) {
  const path = ids.length ? `/status?ids=${ids.join(',')}` : null;
  const meta = useMetaQuery<StatusDto>(type === 'META_CAMPAIGN' ? path : null);
  const google = useGoogleQuery<StatusDto>(type === 'GOOGLE_ADS' ? path : null);
  return new Map((type === 'GOOGLE_ADS' ? google : meta).data?.items.map((i) => [i.objectiveId, i]));
}

export function MetaRowStatus({ status }: { status: StatusDto['items'][number] | undefined }) {
  const [label, tone] = LAUNCH[status?.launch ?? 'NOT_READY'];
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      <Badge tone={APPROVAL_TONE[status?.budget ?? 'NONE']}>Budget: {APPROVAL_LABEL[status?.budget ?? 'NONE'].toLowerCase()}</Badge>
      <Badge tone={tone}>{label}</Badge>
    </span>
  );
}
