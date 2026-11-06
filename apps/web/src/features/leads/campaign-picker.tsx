'use client';

import { useQuery } from '@tanstack/react-query';
import type { CampaignListDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { orgKey, useWorkspace } from '@/lib/session';
import { Field, Input, Select } from '@/components/ui/form';

/** Campaign selection for manual attribution (synced campaigns of this organization). */
export function CampaignPicker({
  value,
  onChange,
  error,
}: {
  value: { campaignId: string; note: string } | null;
  onChange: (value: { campaignId: string; note: string } | null) => void;
  error?: string | undefined;
}) {
  const { organization } = useWorkspace();
  const campaigns = useQuery({
    queryKey: orgKey(organization.id, 'leads', 'campaign-options-all'),
    queryFn: () => apiRequest<CampaignListDto>('/campaigns?preset=last_90_days&compare=false&sort=name&order=asc&limit=100', { organizationId: organization.id }),
    select: (d) => d.campaigns,
    staleTime: 5 * 60_000,
  });
  const options = campaigns.data ?? [];
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label="Campaign" error={error} hint={campaigns.isPending ? 'Loading campaigns…' : options.length === 0 ? 'No synced campaigns yet.' : undefined}>
        {(field) => (
          <Select {...field} value={value?.campaignId ?? ''} onChange={(e) => onChange(e.target.value ? { campaignId: e.target.value, note: value?.note ?? '' } : null)}>
            <option value="">Not attributed</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads'}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Reason" hint="Why this campaign, e.g. “Mentioned the spring search ad”.">
        {(field) => <Input {...field} disabled={!value} value={value?.note ?? ''} maxLength={500} onChange={(e) => value && onChange({ ...value, note: e.target.value })} />}
      </Field>
    </div>
  );
}
