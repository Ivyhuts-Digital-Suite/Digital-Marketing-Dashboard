import type { AttributionModel, LeadSourceType, MarketingChannel } from './constants';
import type { ClickIds, UtmParams } from './normalize';

/**
 * A touchpoint is one piece of original evidence about how a lead arrived: a provider lead
 * form submission, a website visit with UTMs / click IDs, or a manual assignment. Touchpoints
 * are stored unchanged, so attribution can be recalculated later (other model, other window)
 * without losing evidence.
 */
export interface Touchpoint {
  occurredAt: string;
  kind: 'PROVIDER_FORM' | 'WEBSITE_VISIT' | 'IMPORT' | 'MANUAL';
  sourceType: LeadSourceType;
  channel: MarketingChannel;
  provider: 'GOOGLE_ADS' | 'META_ADS' | null;
  /** Provider entity IDs supplied with the touch (lead forms) — the strongest evidence. */
  providerAccountId: string | null;
  campaignExternalId: string | null;
  adGroupExternalId: string | null;
  adExternalId: string | null;
  utm: UtmParams;
  clickIds: ClickIds;
  landingPageUrl: string | null;
  referrer: string | null;
  /** Why the channel was chosen. */
  reason: string;
}

export interface TouchSelection {
  touch: Touchpoint | null;
  /** Index of the chosen touch in the input list. */
  index: number;
  /** Touches inside the attribution window, oldest first. */
  considered: number;
  /** Touches dropped because they fall outside the window. */
  outsideWindow: number;
}

const DAY_MS = 86_400_000;

/**
 * Picks the touch that receives credit:
 * - only touches within `lookbackDays` before the lead's time (and not after it) count;
 * - LAST_TOUCH: the most recent non-direct touch (a direct visit does not override a
 *   known campaign), falling back to the most recent touch;
 * - FIRST_TOUCH: the earliest touch in the window.
 * Manual touches always win: a member's explicit assignment overrides automatic rules.
 */
export function selectTouch(touchpoints: readonly Touchpoint[], options: { model: AttributionModel; lookbackDays: number; leadAt: string }): TouchSelection {
  const leadTime = Date.parse(options.leadAt);
  const earliest = leadTime - options.lookbackDays * DAY_MS;
  const indexed = touchpoints.map((touch, index) => ({ touch, index, time: Date.parse(touch.occurredAt) }));
  const manual = indexed.filter((t) => t.touch.kind === 'MANUAL').sort((a, b) => b.time - a.time)[0];
  const inWindow = indexed.filter((t) => t.time >= earliest && t.time <= leadTime + 60_000).sort((a, b) => a.time - b.time);
  const outsideWindow = indexed.length - inWindow.length;
  if (manual) return { touch: manual.touch, index: manual.index, considered: inWindow.length, outsideWindow };
  if (!inWindow.length) return { touch: null, index: -1, considered: 0, outsideWindow };

  let chosen = inWindow[0]!;
  if (options.model === 'LAST_TOUCH') {
    const nonDirect = inWindow.filter((t) => t.touch.channel !== 'DIRECT' && t.touch.channel !== 'UNKNOWN');
    chosen = (nonDirect.length ? nonDirect : inWindow).at(-1)!;
  }
  return { touch: chosen.touch, index: chosen.index, considered: inWindow.length, outsideWindow };
}
