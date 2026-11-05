/**
 * Conversion definitions.
 *
 * Meta reports the same event under several action types (e.g. a purchase appears as
 * `omni_purchase`, `purchase` AND `offsite_conversion.fb_pixel_purchase`). Each event below
 * lists candidate groups in priority order; the FIRST group with any reported action is
 * used, so an event is never counted twice.
 *
 * Organizations choose which events count as conversions, which as leads and which carry
 * conversion value (AnalyticsSettings). Nothing is a lead unless it is configured as one.
 */
export const META_CONVERSION_EVENTS = {
  purchase: {
    label: 'Purchase',
    candidates: [['omni_purchase'], ['purchase'], ['offsite_conversion.fb_pixel_purchase', 'onsite_web_purchase']],
  },
  lead: {
    label: 'Lead',
    candidates: [['lead'], ['onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead']],
  },
  complete_registration: {
    label: 'Complete registration',
    candidates: [['omni_complete_registration'], ['complete_registration'], ['offsite_conversion.fb_pixel_complete_registration']],
  },
  add_to_cart: {
    label: 'Add to cart',
    candidates: [['omni_add_to_cart'], ['add_to_cart'], ['offsite_conversion.fb_pixel_add_to_cart']],
  },
  initiate_checkout: {
    label: 'Initiate checkout',
    candidates: [['omni_initiated_checkout'], ['initiate_checkout'], ['offsite_conversion.fb_pixel_initiate_checkout']],
  },
  contact: { label: 'Contact', candidates: [['contact_total'], ['contact', 'offsite_conversion.fb_pixel_custom.contact']] },
  schedule: { label: 'Schedule', candidates: [['schedule_total'], ['schedule']] },
  submit_application: { label: 'Submit application', candidates: [['submit_application_total'], ['submit_application']] },
  subscribe: { label: 'Subscribe', candidates: [['subscribe_total'], ['subscribe']] },
  start_trial: { label: 'Start trial', candidates: [['start_trial_total'], ['start_trial']] },
  app_install: { label: 'App install', candidates: [['omni_app_install'], ['mobile_app_install', 'app_install']] },
} as const satisfies Record<string, { label: string; candidates: ReadonlyArray<ReadonlyArray<string>> }>;

export type MetaConversionEvent = keyof typeof META_CONVERSION_EVENTS;
export const META_EVENT_KEYS = Object.keys(META_CONVERSION_EVENTS) as MetaConversionEvent[];

/** Resolves one event from an action-type → value map using the first non-empty candidate group. */
export function resolveMetaEvent(actions: Record<string, number>, event: MetaConversionEvent): number | null {
  for (const group of META_CONVERSION_EVENTS[event].candidates) {
    const present = group.filter((type) => actions[type] !== undefined);
    if (present.length > 0) return present.reduce((sum, type) => sum + (actions[type] ?? 0), 0);
  }
  return null;
}

/** Sums several events; null when none of them was reported at all. */
export function sumMetaEvents(actions: Record<string, number>, events: readonly MetaConversionEvent[]): number | null {
  let total: number | null = null;
  for (const event of events) {
    const value = resolveMetaEvent(actions, event);
    if (value !== null) total = (total ?? 0) + value;
  }
  return total;
}

/**
 * Google Ads conversion action categories (`segments.conversion_action_category`) that are
 * classified as leads by default.
 */
export const GOOGLE_CONVERSION_CATEGORIES = [
  'DEFAULT', 'PAGE_VIEW', 'PURCHASE', 'SIGNUP', 'DOWNLOAD', 'ADD_TO_CART', 'BEGIN_CHECKOUT', 'SUBSCRIBE_PAID',
  'PHONE_CALL_LEAD', 'IMPORTED_LEAD', 'SUBMIT_LEAD_FORM', 'BOOK_APPOINTMENT', 'REQUEST_QUOTE', 'GET_DIRECTIONS',
  'OUTBOUND_CLICK', 'CONTACT', 'ENGAGEMENT', 'STORE_VISIT', 'STORE_SALE', 'QUALIFIED_LEAD', 'CONVERTED_LEAD',
] as const;
export type GoogleConversionCategory = (typeof GOOGLE_CONVERSION_CATEGORIES)[number];

export interface ConversionSettings {
  meta: {
    conversionEvents: MetaConversionEvent[];
    leadEvents: MetaConversionEvent[];
    valueEvents: MetaConversionEvent[];
  };
  google: {
    leadCategories: GoogleConversionCategory[];
  };
}

export const DEFAULT_CONVERSION_SETTINGS: ConversionSettings = {
  meta: {
    conversionEvents: ['purchase', 'lead', 'complete_registration'],
    leadEvents: ['lead'],
    valueEvents: ['purchase'],
  },
  google: {
    leadCategories: ['SUBMIT_LEAD_FORM', 'IMPORTED_LEAD', 'QUALIFIED_LEAD', 'CONVERTED_LEAD', 'PHONE_CALL_LEAD', 'REQUEST_QUOTE', 'BOOK_APPOINTMENT', 'CONTACT'],
  },
};

/**
 * Meta "result" for cost-per-result: the outcome that matches the campaign objective.
 * Calculated by the platform (Meta's own result definition can differ by optimization goal).
 */
export const META_OBJECTIVE_RESULT: Record<string, 'leads' | 'purchases' | 'linkClicks' | 'reach' | 'postEngagement' | 'thruPlays' | 'conversions'> = {
  OUTCOME_LEADS: 'leads',
  OUTCOME_SALES: 'purchases',
  OUTCOME_TRAFFIC: 'linkClicks',
  OUTCOME_AWARENESS: 'reach',
  OUTCOME_ENGAGEMENT: 'postEngagement',
  OUTCOME_APP_PROMOTION: 'conversions',
  LEAD_GENERATION: 'leads',
  CONVERSIONS: 'conversions',
  LINK_CLICKS: 'linkClicks',
  VIDEO_VIEWS: 'thruPlays',
  REACH: 'reach',
  BRAND_AWARENESS: 'reach',
  POST_ENGAGEMENT: 'postEngagement',
};
