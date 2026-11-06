import { LEAD_SOURCE_TYPE_LABELS, type AttributionConfidence, type AttributionStatus, type LeadSourceType, type LeadStatus, type MarketingChannel } from '@mp/shared';
import { Badge, type BadgeTone } from '@/components/ui/primitives';

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW: 'New',
  CONTACTED: 'Contacted',
  QUALIFIED: 'Qualified',
  UNQUALIFIED: 'Unqualified',
  CONVERTED: 'Converted',
  ARCHIVED: 'Archived',
};

const STATUS_TONES: Record<LeadStatus, BadgeTone> = { NEW: 'primary', CONTACTED: 'neutral', QUALIFIED: 'success', UNQUALIFIED: 'neutral', CONVERTED: 'success', ARCHIVED: 'neutral' };

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{LEAD_STATUS_LABELS[status]}</Badge>;
}

export const ATTRIBUTION_LABELS: Record<AttributionStatus, string> = {
  ATTRIBUTED: 'Attributed',
  PARTIAL: 'Partial',
  ORGANIC: 'Organic',
  REFERRAL: 'Referral',
  DIRECT: 'Direct',
  MANUAL: 'Manual',
  UNATTRIBUTED: 'Unattributed',
};

export const ATTRIBUTION_HELP: Record<AttributionStatus, string> = {
  ATTRIBUTED: 'A campaign in your synced hierarchy was identified from the evidence.',
  PARTIAL: 'The platform or channel is known, but not the exact campaign.',
  ORGANIC: 'Arrived from organic search or social.',
  REFERRAL: 'Arrived from another website or an email.',
  DIRECT: 'No click identifier, campaign parameters or external referrer.',
  MANUAL: 'Assigned by a team member; not verified by provider data.',
  UNATTRIBUTED: 'No source evidence was available. Nothing is guessed.',
};

const ATTRIBUTION_TONES: Record<AttributionStatus, BadgeTone> = { ATTRIBUTED: 'success', PARTIAL: 'warning', ORGANIC: 'neutral', REFERRAL: 'neutral', DIRECT: 'neutral', MANUAL: 'primary', UNATTRIBUTED: 'neutral' };

export function AttributionBadge({ status }: { status: AttributionStatus }) {
  return (
    <Badge tone={ATTRIBUTION_TONES[status]} title={ATTRIBUTION_HELP[status]}>
      {ATTRIBUTION_LABELS[status]}
    </Badge>
  );
}

export const CONFIDENCE_LABELS: Record<AttributionConfidence, string> = {
  VERIFIED: 'Verified by provider data',
  INFERRED: 'Inferred from tracking parameters',
  MANUAL: 'Manually assigned',
  NONE: 'No evidence',
};

export const CHANNEL_LABELS: Record<MarketingChannel, string> = {
  PAID_SEARCH: 'Paid search',
  PAID_SOCIAL: 'Paid social',
  PAID_OTHER: 'Paid (other)',
  ORGANIC_SEARCH: 'Organic search',
  ORGANIC_SOCIAL: 'Organic social',
  EMAIL: 'Email',
  REFERRAL: 'Referral',
  DIRECT: 'Direct',
  UNKNOWN: 'Unknown',
};

export const sourceLabel = (type: LeadSourceType) => LEAD_SOURCE_TYPE_LABELS[type];

export function relativeTime(iso: string | null | undefined) {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d ago` : new Date(iso).toLocaleDateString();
}

export function dateTime(iso: string | null | undefined) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}
