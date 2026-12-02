import type { CompetitorDiscoveryStatus } from '@mp/shared';

/**
 * Competitors saved before the discovery workflow existed have no `discoveryStatus`. They were added by a member, so they
 * count as confirmed everywhere, as the competitor screens already show them.
 */
export const CONFIRMED_DISCOVERY: { $in: Array<CompetitorDiscoveryStatus | null> } = { $in: ['CONFIRMED', null] };
export const isConfirmed = (c: { discoveryStatus?: CompetitorDiscoveryStatus | null }) => (c.discoveryStatus ?? 'CONFIRMED') === 'CONFIRMED';
