/**
 * Market Intelligence workbook ("Brands to Ads") — shared vocabulary (M14).
 *
 * The workbook is a reusable, versioned intelligence source: its rows become structured records with
 * provenance (workbook version, sheet, row, import time). Its facts are labeled as workbook data —
 * dated observations, not verified current market truth — and are never mixed with external research
 * or AI hypotheses.
 */
export const MARKET_FIELDS = ['brand', 'platform', 'headline', 'adText', 'format', 'creativeUrl', 'landingUrl', 'campaign', 'theme', 'cta', 'country', 'startDate', 'endDate', 'observedAt', 'category', 'positioning', 'notes'] as const;
export type MarketField = (typeof MARKET_FIELDS)[number];

export const MARKET_FIELD_LABELS: Record<MarketField, string> = {
  brand: 'Brand / competitor',
  platform: 'Platform / channel',
  headline: 'Headline / title',
  adText: 'Ad text / copy',
  format: 'Creative format',
  creativeUrl: 'Creative or ad link',
  landingUrl: 'Landing page',
  campaign: 'Campaign / ad name',
  theme: 'Theme / angle',
  cta: 'Call to action',
  country: 'Country / market',
  startDate: 'Start date',
  endDate: 'End date',
  observedAt: 'Observed / captured on',
  category: 'Category / industry',
  positioning: 'Positioning / messaging',
  notes: 'Notes',
};

/** Normalized header → field. Headers are lower-cased with everything except letters and digits removed. */
export const MARKET_FIELD_SYNONYMS: Record<MarketField, readonly string[]> = {
  brand: ['brand', 'brandname', 'advertiser', 'company', 'competitor', 'competitorname', 'pagename', 'account', 'business', 'organization', 'organisation'],
  platform: ['platform', 'platforms', 'channel', 'network', 'adplatform', 'socialplatform', 'publisherplatform', 'medium'],
  headline: ['headline', 'title', 'adtitle', 'hook', 'adheadline', 'linktitle'],
  adText: ['adtext', 'copy', 'adcopy', 'body', 'caption', 'text', 'message', 'primarytext', 'creativetext', 'adbody', 'description', 'content'],
  format: ['format', 'adformat', 'creativetype', 'type', 'mediatype', 'assettype', 'contenttype', 'creativeformat'],
  creativeUrl: ['creativeurl', 'adurl', 'link', 'adlink', 'imageurl', 'videourl', 'snapshoturl', 'assetlink', 'reference', 'referenceurl', 'creativelink', 'adlibrarylink', 'sourceurl', 'url'],
  landingUrl: ['landingpage', 'landingurl', 'destination', 'destinationurl', 'website', 'site', 'domain', 'landing'],
  campaign: ['campaign', 'campaignname', 'adname', 'name', 'adid', 'creativename', 'adset'],
  theme: ['theme', 'angle', 'topic', 'concept', 'messagetheme', 'adtheme', 'creativeconcept', 'contenttheme', 'tag', 'tags'],
  cta: ['cta', 'calltoaction', 'button', 'ctabutton', 'actionbutton'],
  country: ['country', 'market', 'region', 'geo', 'location', 'geography', 'countries', 'targetmarket'],
  startDate: ['startdate', 'start', 'firstseen', 'launchdate', 'started', 'begindate', 'adstartdate', 'date', 'datestarted', 'launched'],
  endDate: ['enddate', 'end', 'lastseen', 'stopdate', 'stopped', 'adenddate', 'dateended', 'finishdate'],
  observedAt: ['observed', 'observedon', 'observedat', 'capturedon', 'capturedat', 'retrieved', 'retrievedon', 'accessdate', 'accessed', 'dateadded', 'datecollected', 'collected', 'collectedon', 'addedon', 'checkedon'],
  category: ['category', 'industry', 'segment', 'vertical', 'sector', 'niche', 'brandcategory'],
  positioning: ['positioning', 'valueproposition', 'usp', 'messaging', 'brandpositioning', 'keymessage', 'promise', 'tagline', 'slogan'],
  notes: ['notes', 'comments', 'remarks', 'observation', 'observations', 'insight', 'insights', 'analysis', 'takeaway', 'comment'],
};

export const normalizeHeader = (h: string) => h.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

export const WORKBOOK_STATUSES = ['PROCESSING', 'READY', 'FAILED', 'SUPERSEDED'] as const;
export type WorkbookStatus = (typeof WORKBOOK_STATUSES)[number];
export const WORKBOOK_STATUS_LABELS: Record<WorkbookStatus, string> = { PROCESSING: 'Processing', READY: 'Active', FAILED: 'Failed', SUPERSEDED: 'Replaced by a newer version' };

export const MARKET_LIMITS = { maxRecords: 100_000, maxErrors: 200, maxExtraKeys: 40, maxFieldChars: 2000, maxVersions: 100, previewRows: 5 } as const;

export const WORKBOOK_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const WORKBOOK_SOURCE_LABEL = 'Brands to Ads workbook';

/** Identifier of the Market Intelligence workbook within an organization. */
export const WORKBOOK_KEY = 'brands-to-ads';
