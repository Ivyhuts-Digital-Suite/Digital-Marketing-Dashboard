/**
 * UI-review fixture for the analytics pages: seeds labeled, synthetic Google Ads and Meta
 * Ads performance data into a THROWAWAY review database so dashboards can be reviewed
 * without live provider credentials. Every record is named "Fixture …" and flagged
 * `reviewFixture`. This is never live provider data. Never point this at a real database.
 *
 *   npx tsx e2e/seed-performance-fixture.mts <apiUrl> <mongoUri> <email> <password>
 */
import mongoose, { Types } from 'mongoose';
import { addDays, todayIn, type BreakdownType, type IntegrationProvider, type PerformanceLevel } from '@mp/shared';
import { AdAccountModel } from '../apps/api/src/modules/integrations/models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel } from '../apps/api/src/modules/integrations/models/ad-entities.model';
import { IntegrationModel } from '../apps/api/src/modules/integrations/models/integration.model';
import { PerformanceAlertModel } from '../apps/api/src/modules/performance/models/performance-alert.model';
import { PerformanceMetricModel, type PerformanceValues } from '../apps/api/src/modules/performance/models/performance-metric.model';
import { PerformanceSyncRunModel } from '../apps/api/src/modules/performance/models/performance-sync-run.model';
import { emptyValues } from '../apps/api/src/modules/performance/reporting/types';

const [apiUrl, mongoUri, email, password] = process.argv.slice(2);
if (!apiUrl || !email || !password || !mongoUri?.includes('ui_review')) {
  console.error('Usage: <apiUrl> <mongoUri containing "ui_review"> <email> <password>. Refusing to seed any other database.');
  process.exit(1);
}

// ── Organization + user through the real API ──────────────────────────────────
const json = { 'Content-Type': 'application/json', Origin: 'http://localhost:3001' };
const register = await fetch(`${apiUrl}/api/v1/auth/register`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Fixture Reviewer', email, password }) });
if (!register.ok) throw new Error(`register failed: ${register.status}`);
const cookie = register.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const org = (await fetch(`${apiUrl}/api/v1/organizations`, { method: 'POST', headers: { ...json, Cookie: cookie }, body: JSON.stringify({ name: 'Fixture Analytics Agency', currency: 'USD' }) }).then((r) => r.json())) as {
  data: { organization: { id: string } };
};
const organizationId = new Types.ObjectId(org.data.organization.id);

await mongoose.connect(mongoUri);

// ── Deterministic pseudo-random numbers (same fixture every run) ──────────────
let seed = 20261105;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 2 ** 32;
  return seed / 2 ** 32;
};
const jitter = (spread: number) => 1 + (rand() * 2 - 1) * spread;
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Integer split that sums exactly to the total. */
function splitInt(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  parts[0]! += total - parts.reduce((a, b) => a + b, 0);
  return parts;
}

const today = todayIn('UTC');
const DAYS = 75;
const BREAKDOWN_DAYS = 35;
const start = addDays(today, -(DAYS - 1));
const now = new Date();
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

// ── Accounts ─────────────────────────────────────────────────────────────────
async function account(provider: IntegrationProvider, name: string, currency: string, synced: boolean) {
  const integration = await IntegrationModel.create({ organizationId, provider, status: 'ACTIVE', displayName: `${name} connection`, metadata: { reviewFixture: true } });
  const doc = await AdAccountModel.create({
    organizationId,
    integrationId: integration._id,
    provider,
    externalId: String(1_000_000_000 + Math.floor(rand() * 8_999_999_999)),
    name,
    currency,
    timezone: 'UTC',
    status: 'ACTIVE',
    selected: true,
    performanceSync: synced
      ? { status: 'SUCCEEDED', lastAttemptAt: ago(35), lastSuccessfulAt: ago(34), coveredFrom: start, coveredTo: today, backfillCompletedAt: ago(60 * 24 * 7), recordsImported: 0 }
      : { status: 'QUEUED', lastAttemptAt: null, lastSuccessfulAt: null, coveredFrom: null, coveredTo: null, backfillCompletedAt: null },
  });
  return doc;
}

const google = await account('GOOGLE_ADS', 'Fixture Google Ads (USD)', 'USD', true);
const meta = await account('META_ADS', 'Fixture Meta Ads (USD)', 'USD', true);
const metaEu = await account('META_ADS', 'Fixture Meta Ads EU (EUR)', 'EUR', true);
await account('GOOGLE_ADS', 'Fixture Google Ads – new client (pending)', 'USD', false);

type Acc = typeof google;

interface CampaignSpec {
  acc: Acc;
  name: string;
  status?: 'ACTIVE' | 'PAUSED';
  objective?: string;
  channelType?: string;
  budget: { type: 'DAILY' | 'LIFETIME'; amount: number; remaining?: number };
  /** Average daily spend (major units). */
  spend: number;
  cpm: number;
  ctr: number;
  cvr: number;
  leadShare?: number;
  aov?: number;
  video?: boolean;
  pausedFor?: number;
}

const specs: CampaignSpec[] = [
  { acc: google, name: 'Fixture · Search – Brand', channelType: 'SEARCH', budget: { type: 'DAILY', amount: 150 }, spend: 120, cpm: 38, ctr: 0.085, cvr: 0.09, leadShare: 0.6 },
  { acc: google, name: 'Fixture · Search – Generic', channelType: 'SEARCH', budget: { type: 'DAILY', amount: 300 }, spend: 330, cpm: 55, ctr: 0.045, cvr: 0.05, leadShare: 0.8 },
  { acc: google, name: 'Fixture · Display – Remarketing', channelType: 'DISPLAY', budget: { type: 'DAILY', amount: 80 }, spend: 35, cpm: 4.5, ctr: 0.006, cvr: 0.02, leadShare: 0.3 },
  { acc: google, name: 'Fixture · YouTube – Awareness', channelType: 'VIDEO', budget: { type: 'DAILY', amount: 100 }, spend: 90, cpm: 9, ctr: 0.004, cvr: 0.01 },
  { acc: google, name: 'Fixture · Performance Max – Store', channelType: 'PERFORMANCE_MAX', budget: { type: 'DAILY', amount: 250 }, spend: 240, cpm: 12, ctr: 0.012, cvr: 0.035, aov: 85 },
  { acc: meta, name: 'Fixture · Lead Gen – Spring', objective: 'OUTCOME_LEADS', budget: { type: 'DAILY', amount: 200 }, spend: 185, cpm: 14, ctr: 0.016, cvr: 0.11, leadShare: 1 },
  { acc: meta, name: 'Fixture · Sales – Catalog', objective: 'OUTCOME_SALES', budget: { type: 'LIFETIME', amount: 9000, remaining: 2600 }, spend: 140, cpm: 11, ctr: 0.013, cvr: 0.03, aov: 64 },
  { acc: meta, name: 'Fixture · Traffic – Blog', objective: 'OUTCOME_TRAFFIC', budget: { type: 'DAILY', amount: 60 }, spend: 22, cpm: 6, ctr: 0.021, cvr: 0.004 },
  { acc: meta, name: 'Fixture · Awareness – Video', objective: 'OUTCOME_AWARENESS', status: 'PAUSED', budget: { type: 'DAILY', amount: 70 }, spend: 55, cpm: 4, ctr: 0.005, cvr: 0, video: true, pausedFor: 12 },
  { acc: metaEu, name: 'Fixture · Lead Gen – EU', objective: 'OUTCOME_LEADS', budget: { type: 'DAILY', amount: 120 }, spend: 95, cpm: 9, ctr: 0.014, cvr: 0.09, leadShare: 1 },
];

const syncRunIds = new Map<string, Types.ObjectId>();
for (const acc of [google, meta, metaEu]) {
  const run = await PerformanceSyncRunModel.create({
    organizationId,
    integrationId: acc.integrationId,
    adAccountId: acc._id,
    provider: acc.provider,
    mode: 'incremental',
    trigger: 'scheduled',
    requestedFrom: addDays(today, -2),
    requestedTo: today,
    completedFrom: addDays(today, -2),
    completedTo: today,
    status: 'SUCCEEDED',
    recordsImported: 0,
    apiVersion: 'review-fixture',
    startedAt: ago(36),
    finishedAt: ago(34),
  });
  await PerformanceSyncRunModel.create({
    organizationId,
    integrationId: acc.integrationId,
    adAccountId: acc._id,
    provider: acc.provider,
    mode: 'backfill',
    trigger: 'initial',
    requestedFrom: start,
    requestedTo: addDays(today, -7),
    completedFrom: start,
    completedTo: addDays(today, -7),
    status: acc === meta ? 'PARTIAL' : 'SUCCEEDED',
    recordsImported: 0,
    errors: acc === meta ? [{ part: 'meta:campaign:region', code: 'RATE_LIMITED', message: 'Fixture: region breakdown deferred by rate limit; retried on the next run.', occurredAt: ago(60 * 24 * 7) }] : [],
    apiVersion: 'review-fixture',
    startedAt: ago(60 * 24 * 7 + 20),
    finishedAt: ago(60 * 24 * 7),
  });
  syncRunIds.set(String(acc._id), run._id);
}

// ── Entities + daily metrics ─────────────────────────────────────────────────
const rows: Array<Record<string, unknown>> = [];
const micros = (major: number) => Math.round(major * 1_000_000);

function metricRow(acc: Acc, level: PerformanceLevel, date: string, ids: { campaign: string; campaignId: Types.ObjectId; adGroup?: string; adGroupId?: Types.ObjectId; ad?: string; adId?: Types.ObjectId; entity: string; entityName?: string }, metrics: Partial<PerformanceValues>, extra: { breakdownType?: BreakdownType; breakdownValue?: string; actions?: Record<string, number> | null; categories?: Record<string, { conversions: number; valueMicros: number }> | null } = {}) {
  rows.push({
    organizationId,
    integrationId: acc.integrationId,
    adAccountId: acc._id,
    provider: acc.provider,
    level,
    date,
    currency: acc.currency,
    timezone: 'UTC',
    campaignId: ids.campaignId,
    campaignExternalId: ids.campaign,
    adGroupId: ids.adGroupId ?? null,
    adGroupExternalId: ids.adGroup ?? null,
    adId: ids.adId ?? null,
    adExternalId: ids.ad ?? null,
    entityExternalId: ids.entity,
    entityName: ids.entityName ?? null,
    breakdownType: extra.breakdownType ?? null,
    breakdownValue: extra.breakdownValue ?? null,
    metrics: { ...emptyValues(), ...metrics },
    actions: extra.actions ?? null,
    actionValuesMicros: null,
    conversionCategories: extra.categories ?? null,
    providerMetrics: { reviewFixture: 1 },
    source: { apiVersion: 'review-fixture', attributionSetting: acc.provider === 'META_ADS' ? '7d_click_1d_view' : null, syncRunId: syncRunIds.get(String(acc._id))!, fetchedAt: ago(34) },
    firstSyncedAt: ago(60 * 24 * 7),
    revision: 1,
  });
}

/** Scales every additive count in a metric set (for ad groups, ads and breakdowns). */
function scale(m: PerformanceValues, f: number): PerformanceValues {
  const out = { ...m };
  for (const key of Object.keys(out) as Array<keyof PerformanceValues>) {
    const v = out[key];
    if (typeof v !== 'number' || key.startsWith('search')) continue;
    (out as Record<string, number | null>)[key] = key === 'conversions' || key === 'leads' || key === 'allConversions' ? round2(v * f) : Math.round(v * f);
  }
  return out;
}

const GOOGLE_BREAKDOWNS: Partial<Record<BreakdownType, Array<[string, number]>>> = {
  device: [['MOBILE', 0.62], ['DESKTOP', 0.3], ['TABLET', 0.08]],
  country: [['United States', 0.7], ['Canada', 0.18], ['United Kingdom', 0.12]],
};
const META_BREAKDOWNS: Partial<Record<BreakdownType, Array<[string, number]>>> = {
  publisher_platform: [['facebook', 0.54], ['instagram', 0.39], ['audience_network', 0.05], ['messenger', 0.02]],
  placement: [['facebook|feed', 0.36], ['instagram|instagram_stories', 0.2], ['instagram|feed', 0.16], ['facebook|facebook_reels', 0.12], ['instagram|instagram_reels', 0.09], ['audience_network|an_classic', 0.05], ['messenger|messenger_inbox', 0.02]],
  age_gender: [['18-24|female', 0.08], ['18-24|male', 0.07], ['25-34|female', 0.17], ['25-34|male', 0.15], ['35-44|female', 0.14], ['35-44|male', 0.12], ['45-54|female', 0.1], ['45-54|male', 0.08], ['55-64|female', 0.05], ['55-64|male', 0.04]],
  meta_country: [['US', 0.78], ['CA', 0.14], ['GB', 0.08]],
  region: [['California', 0.24], ['Texas', 0.16], ['New York', 0.14], ['Florida', 0.11], ['Ontario', 0.1], ['Illinois', 0.08], ['Washington', 0.07], ['England', 0.06], ['Other', 0.04]],
  device_platform: [['mobile_app', 0.8], ['mobile_web', 0.12], ['desktop', 0.08]],
};
const NETWORK: Record<string, Array<[string, number]>> = {
  SEARCH: [['SEARCH', 0.86], ['SEARCH_PARTNERS', 0.14]],
  DISPLAY: [['CONTENT', 1]],
  VIDEO: [['YOUTUBE_WATCH', 0.9], ['CONTENT', 0.1]],
  PERFORMANCE_MAX: [['MIXED', 1]],
};
const KEYWORDS: Record<string, string[]> = {
  'Fixture · Search – Brand': ['fixture brand', 'fixture brand login', 'fixture brand pricing'],
  'Fixture · Search – Generic': ['marketing dashboard software', 'ad analytics tool', 'campaign reporting platform', 'agency reporting', 'cross channel analytics'],
};
const SEARCH_TERMS: Record<string, string[]> = {
  'Fixture · Search – Brand': ['fixture brand', 'fixture brand app', 'fixture brand reviews'],
  'Fixture · Search – Generic': ['best marketing dashboard', 'google and meta ads dashboard', 'ad spend tracker', 'agency client reporting tool', 'roas calculator dashboard', 'free campaign analytics'],
};

let campaignNo = 0;
for (const spec of specs) {
  campaignNo += 1;
  const acc = spec.acc;
  const isGoogle = acc.provider === 'GOOGLE_ADS';
  const campaignExt = String(20_000_000_000 + campaignNo);
  const campaign = await CampaignModel.create({
    organizationId,
    integrationId: acc.integrationId,
    adAccountId: acc._id,
    provider: acc.provider,
    externalId: campaignExt,
    name: spec.name,
    status: spec.status ?? 'ACTIVE',
    providerStatus: spec.status ?? 'ACTIVE',
    objective: spec.objective ?? null,
    channelType: spec.channelType ?? null,
    budget: { type: spec.budget.type, amountMicros: micros(spec.budget.amount), remainingMicros: spec.budget.remaining ? micros(spec.budget.remaining) : null, currency: acc.currency, shared: false },
    lastSyncedAt: ago(34),
  });
  const groups = await Promise.all(
    [0, 1].map((g) =>
      AdGroupModel.create({
        organizationId,
        integrationId: acc.integrationId,
        adAccountId: acc._id,
        provider: acc.provider,
        kind: isGoogle ? 'AD_GROUP' : 'AD_SET',
        externalId: `${campaignExt}${g}`,
        campaignId: campaign._id,
        campaignExternalId: campaignExt,
        name: `${spec.name.replace('Fixture · ', 'Fixture ')} – ${isGoogle ? 'Ad group' : 'Ad set'} ${g === 0 ? 'A' : 'B'}`,
        status: 'ACTIVE',
        lastSyncedAt: ago(34),
      }),
    ),
  );
  const ads = await Promise.all(
    groups.flatMap((group, g) =>
      [0, 1].map((a) =>
        AdModel.create({
          organizationId,
          integrationId: acc.integrationId,
          adAccountId: acc._id,
          provider: acc.provider,
          externalId: `${group.externalId}${a}`,
          campaignId: campaign._id,
          campaignExternalId: campaignExt,
          adGroupId: group._id,
          adGroupExternalId: group.externalId,
          name: `Fixture creative ${String.fromCharCode(65 + g)}${a + 1}${spec.video ? ' (video)' : ''}`,
          status: 'ACTIVE',
          lastSyncedAt: ago(34),
        }),
      ),
    ),
  );

  for (let d = 0; d < DAYS; d += 1) {
    const date = addDays(start, d);
    if (spec.pausedFor && d >= DAYS - spec.pausedFor) continue;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const season = weekday === 0 || weekday === 6 ? 0.8 : 1.06;
    const trend = 0.85 + (0.3 * d) / DAYS;
    // Today is a partial day; one Meta campaign spikes yesterday so alerts have something real to explain.
    const partial = date === today ? 0.45 : 1;
    const spike = spec.name.includes('Traffic') && date === addDays(today, -1) ? 2.4 : 1;
    const spend = spec.spend * season * trend * jitter(0.18) * partial * spike;
    const impressions = Math.round((spend / spec.cpm) * 1000 * jitter(0.08));
    const clicks = Math.round(impressions * spec.ctr * jitter(0.15));
    const conversions = round2(clicks * spec.cvr * jitter(0.35));
    const leads = spec.leadShare !== undefined ? round2(conversions * spec.leadShare) : null;
    const value = spec.aov ? micros(conversions * spec.aov * jitter(0.2)) : null;
    const m: PerformanceValues = { ...emptyValues(), spendMicros: micros(spend), impressions, clicks, conversions };
    let actions: Record<string, number> | null = null;
    let categories: Record<string, { conversions: number; valueMicros: number }> | null = null;
    if (isGoogle) {
      m.interactions = spec.channelType === 'VIDEO' ? Math.round(impressions * 0.21) : clicks;
      m.allConversions = round2(conversions * 1.25);
      m.viewThroughConversions = spec.channelType === 'DISPLAY' || spec.channelType === 'VIDEO' ? Math.round(conversions * 0.6) : 0;
      m.leads = spec.leadShare !== undefined ? leads : 0;
      m.conversionValueMicros = value;
      categories = {
        ...(leads ? { SUBMIT_LEAD_FORM: { conversions: leads, valueMicros: 0 } } : {}),
        ...(conversions - (leads ?? 0) > 0 ? { [spec.aov ? 'PURCHASE' : 'PAGE_VIEW']: { conversions: round2(conversions - (leads ?? 0)), valueMicros: value ?? 0 } } : {}),
      };
      if (spec.channelType === 'SEARCH') {
        const share = Math.min(0.95, (spec.name.includes('Brand') ? 0.82 : 0.38) * jitter(0.08));
        m.searchImpressionShare = round2(share);
        m.searchBudgetLostImpressionShare = spec.name.includes('Brand') ? 0.02 : round2(0.31 * jitter(0.2));
        m.searchRankLostImpressionShare = round2(Math.max(0, 1 - share - (m.searchBudgetLostImpressionShare ?? 0)));
      }
    } else {
      m.reach = Math.round(impressions / (1.45 * jitter(0.1)));
      m.linkClicks = Math.round(clicks * 0.62);
      m.outboundClicks = Math.round(clicks * 0.55);
      m.landingPageViews = Math.round(clicks * 0.48);
      m.postEngagement = Math.round(clicks * 1.4 + impressions * 0.004);
      const leadCount = spec.leadShare ? Math.round(conversions) : 0;
      const purchases = spec.aov ? Math.round(conversions) : 0;
      m.leads = spec.leadShare ? leadCount : 0;
      m.purchases = purchases;
      m.conversions = leadCount + purchases;
      m.conversionValueMicros = spec.aov ? value : null;
      actions = { ...(leadCount ? { lead: leadCount } : {}), ...(purchases ? { omni_purchase: purchases } : {}), link_click: m.linkClicks, landing_page_view: m.landingPageViews };
      if (spec.video || spec.objective === 'OUTCOME_SALES') {
        const views = Math.round(impressions * (spec.video ? 0.32 : 0.06));
        Object.assign(m, { videoViews: views, videoP25: Math.round(views * 0.62), videoP50: Math.round(views * 0.41), videoP75: Math.round(views * 0.27), videoP100: Math.round(views * 0.16), thruPlays: Math.round(views * 0.22) });
      }
    }
    const ids = { campaign: campaignExt, campaignId: campaign._id, entity: campaignExt };
    metricRow(acc, 'CAMPAIGN', date, ids, m, { actions, categories });

    // Ad groups / ad sets and ads split the campaign day.
    const groupShares = [0.64, 0.36];
    groups.forEach((group, g) => {
      const gm = scale(m, groupShares[g]!);
      metricRow(acc, 'AD_GROUP', date, { ...ids, adGroup: group.externalId, adGroupId: group._id, entity: group.externalId }, gm);
      [0.58, 0.42].forEach((share, a) => {
        const ad = ads[g * 2 + a]!;
        metricRow(acc, 'AD', date, { ...ids, adGroup: group.externalId, adGroupId: group._id, ad: ad.externalId, adId: ad._id, entity: ad.externalId }, scale(gm, share));
      });
    });

    if (d < DAYS - BREAKDOWN_DAYS) continue;
    const dims = isGoogle ? { ...GOOGLE_BREAKDOWNS, network: NETWORK[spec.channelType!] ?? [['MIXED', 1]] } : META_BREAKDOWNS;
    for (const [type, values] of Object.entries(dims) as Array<[BreakdownType, Array<[string, number]>]>) {
      for (const [value, share] of values) {
        metricRow(acc, 'CAMPAIGN', date, ids, scale(m, share * jitter(0.06)), { breakdownType: type, breakdownValue: value });
      }
    }
    const keywords = KEYWORDS[spec.name];
    if (keywords) {
      const kwShares = keywords.map((_, i) => 1 / (i + 1.4));
      const total = kwShares.reduce((s, x) => s + x, 0);
      keywords.forEach((keyword, i) => {
        metricRow(acc, 'KEYWORD', date, { ...ids, adGroup: groups[i % 2]!.externalId, adGroupId: groups[i % 2]!._id, entity: `${campaignExt}-kw${i}`, entityName: keyword }, scale(m, kwShares[i]! / total));
      });
      const terms = SEARCH_TERMS[spec.name]!;
      const clickSplit = splitInt(m.clicks, terms.map((_, i) => 1 / (i + 1)));
      terms.forEach((term, i) => {
        const f = m.clicks ? clickSplit[i]! / m.clicks : 0;
        metricRow(acc, 'SEARCH_TERM', date, { ...ids, adGroup: groups[i % 2]!.externalId, adGroupId: groups[i % 2]!._id, entity: `${campaignExt}-st${i}`, entityName: term }, { ...scale(m, f * 0.92), clicks: clickSplit[i]! });
      });
    }
  }
}

await PerformanceMetricModel.insertMany(rows, { ordered: false });
for (const acc of [google, meta, metaEu]) {
  const count = rows.filter((r) => String(r.adAccountId) === String(acc._id)).length;
  await AdAccountModel.updateOne({ _id: acc._id, organizationId }, { $set: { 'performanceSync.recordsImported': count } });
  await PerformanceSyncRunModel.updateMany({ organizationId, adAccountId: acc._id }, { $set: { recordsImported: count } });
}

// ── Alerts (labeled fixtures; normally produced by the rule engine after a sync) ───
const traffic = await CampaignModel.findOne({ organizationId, name: 'Fixture · Traffic – Blog' }).lean();
const generic = await CampaignModel.findOne({ organizationId, name: 'Fixture · Search – Generic' }).lean();
await PerformanceAlertModel.create([
  {
    organizationId, adAccountId: meta._id, campaignId: traffic!._id, provider: 'META_ADS', type: 'SPEND_SPIKE', severity: 'WARNING', status: 'OPEN',
    metric: 'spend', observedValue: 61.2, baselineValue: 24.8, threshold: 50, currency: 'USD', evaluatedDate: addDays(today, -1),
    message: 'Fixture: spend of $61.20 is 147% above the 7-day average of $24.80.', detectedAt: ago(33), lastObservedAt: ago(33), dedupeKey: `fixture:${meta._id}:${traffic!._id}:SPEND_SPIKE`,
  },
  {
    organizationId, adAccountId: google._id, campaignId: generic!._id, provider: 'GOOGLE_ADS', type: 'CPL_INCREASE', severity: 'WARNING', status: 'ACKNOWLEDGED',
    metric: 'cpl', observedValue: 98.4, baselineValue: 71.2, threshold: 30, currency: 'USD', evaluatedDate: addDays(today, -3),
    message: 'Fixture: cost per lead of $98.40 is 38% above the 7-day average of $71.20.', detectedAt: ago(60 * 24 * 3), lastObservedAt: ago(60 * 24 * 3), acknowledgedAt: ago(60 * 24 * 2), dedupeKey: `fixture:${google._id}:${generic!._id}:CPL_INCREASE`,
  },
]);

console.log(JSON.stringify({ organizationId: String(organizationId), metricRows: rows.length, campaigns: specs.length, from: start, to: today }));
await mongoose.disconnect();
