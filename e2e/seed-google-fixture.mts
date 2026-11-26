/**
 * Review fixture for the Google Ads / SEM objective, on top of e2e/seed-ai-fixture.mts: SYNTHETIC ad group, keyword and
 * search term metrics for one synthetic Google campaign, an approved blog record with a made-up published address and an
 * approved "rendered" video record, inserted directly into a THROWAWAY database whose URI must contain "ui_review". No
 * real ad account, page or video exists. Never point this at a real database.
 *
 *   npx tsx e2e/seed-google-fixture.mts <mongoUri> <organizationId>
 */
import mongoose, { Types } from 'mongoose';
import { addDays, todayIn } from '@mp/shared';
import { seedAdGroup, seedMetric } from '../apps/api/test/fakes/seed-performance';
import { ContentItemModel } from '../apps/api/src/modules/content-studio/models';
import { AdAccountModel } from '../apps/api/src/modules/integrations/models/ad-account.model';
import { CampaignModel } from '../apps/api/src/modules/integrations/models/ad-entities.model';
import { PerformanceMetricModel } from '../apps/api/src/modules/performance/models/performance-metric.model';
import { VideoProjectModel } from '../apps/api/src/modules/video/models';

const [mongoUri, orgArg] = process.argv.slice(2);
if (!mongoUri?.includes('ui_review') || !orgArg || !Types.ObjectId.isValid(orgArg)) {
  console.error('Usage: <mongoUri containing "ui_review"> <organizationId>. Refusing to seed any other database.');
  process.exit(1);
}
await mongoose.connect(mongoUri);
const organizationId = new Types.ObjectId(orgArg);
const account = await AdAccountModel.findOne({ organizationId, provider: 'GOOGLE_ADS' });
if (!account) throw new Error('Run seed-ai-fixture first: no Google account found for this organization.');
const campaign = await CampaignModel.findOne({ organizationId, externalId: '940000001' });
if (!campaign) throw new Error('The synthetic campaign was not found.');

const today = todayIn('UTC');
const adGroup = '940000101';
await seedAdGroup(account, adGroup, campaign.externalId, 'Fixture · Berlin rooms');
for (let d = 1; d <= 40; d += 1) {
  const date = addDays(today, -d);
  const metrics = { spendMicros: 8_000_000, impressions: 400, clicks: 16, conversions: 1, conversionValueMicros: 24_000_000 };
  await seedMetric(account, { date, campaign: campaign.externalId, level: 'AD_GROUP', entity: adGroup, entityName: 'Fixture · Berlin rooms', adGroup, metrics });
  await seedMetric(account, { date, campaign: campaign.externalId, level: 'KEYWORD', entity: `${adGroup}~1`, entityName: 'student rooms berlin [phrase]', adGroup, metrics });
  await seedMetric(account, { date, campaign: campaign.externalId, level: 'SEARCH_TERM', entity: `${adGroup}~a1`, entityName: 'cheap student rooms berlin', adGroup, metrics });
}
// A real sync links each metric row to its campaign record.
await PerformanceMetricModel.updateMany({ organizationId, campaignExternalId: campaign.externalId }, { $set: { campaignId: campaign._id } });

const by = new Types.ObjectId();
const blog = await ContentItemModel.create({ organizationId, type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title: 'SYNTHETIC Berlin housing guide', searchText: 'berlin housing guide', status: 'APPROVED', body: {}, version: 1, language: 'en', createdBy: by, ownerId: by } as never);
await ContentItemModel.collection.updateOne({ _id: blog._id }, { $set: { publication: { url: 'https://blog.example/berlin-guide', publishedAt: today, recordedAt: new Date(), method: 'MANUAL' } } });
await VideoProjectModel.collection.insertOne({ organizationId, title: 'SYNTHETIC Berlin room walkthrough', status: 'APPROVED', renders: [{ status: 'SUCCEEDED' }], ugc: null, createdBy: by, createdAt: new Date(), updatedAt: new Date() });

await mongoose.disconnect();
console.log(JSON.stringify({ ok: true }));
