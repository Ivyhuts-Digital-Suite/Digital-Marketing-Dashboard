/**
 * Review fixture for the Meta campaign objective: a SYNTHETIC Meta ad account, one past campaign with daily metrics, an
 * approved "rendered" video record and an approved post with two image records, inserted directly into a THROWAWAY
 * database whose URI must contain "ui_review". No real ad account, video or image file exists; only the records the
 * product reads. Never point this at a real database.
 *
 *   npx tsx e2e/seed-meta-fixture.mts <mongoUri> <organizationId>
 */
import mongoose, { Types } from 'mongoose';
import { addDays, todayIn } from '@mp/shared';
import { seedAccount, seedAdGroup, seedCampaign, seedMetric } from '../apps/api/test/fakes/seed-performance';
import { ContentAssetModel, ContentItemModel } from '../apps/api/src/modules/content-studio/models';
import { PerformanceMetricModel } from '../apps/api/src/modules/performance/models/performance-metric.model';
import { VideoProjectModel } from '../apps/api/src/modules/video/models';

const [mongoUri, orgArg] = process.argv.slice(2);
if (!mongoUri?.includes('ui_review') || !orgArg || !Types.ObjectId.isValid(orgArg)) {
  console.error('Usage: <mongoUri containing "ui_review"> <organizationId>. Refusing to seed any other database.');
  process.exit(1);
}
await mongoose.connect(mongoUri);
const organizationId = new Types.ObjectId(orgArg);
if (!(await mongoose.connection.db!.collection('organizations').countDocuments({ _id: organizationId }))) throw new Error('Organization not found in this database.');

const today = todayIn('UTC');
const { account } = await seedAccount(organizationId, 'META_ADS', 'EUR', 'SYNTHETIC Meta account');
const campaign = await seedCampaign(account, '950000001', { name: 'SYNTHETIC past lead campaign', objective: 'OUTCOME_LEADS' });
await seedAdGroup(account, '950000101', '950000001', 'SYNTHETIC ad set Berlin');
for (let d = 1; d <= 40; d += 1) {
  const metrics = { spendMicros: 10_000_000, impressions: 1000, reach: 800, clicks: 12, conversions: 2, leads: 2 };
  const date = addDays(today, -d);
  await seedMetric(account, { date, campaign: '950000001', metrics });
  await seedMetric(account, { date, campaign: '950000001', level: 'AD_GROUP', entity: '950000101', entityName: 'SYNTHETIC ad set Berlin', adGroup: '950000101', metrics });
}

// A real sync links each metric row to its campaign record.
await PerformanceMetricModel.updateMany({ organizationId, campaignExternalId: '950000001' }, { $set: { campaignId: campaign._id } });

const by = new Types.ObjectId();
await VideoProjectModel.collection.insertOne({ organizationId, title: 'SYNTHETIC room walkthrough', status: 'APPROVED', renders: [{ status: 'SUCCEEDED' }], ugc: null, createdBy: by, createdAt: new Date(), updatedAt: new Date() });
const post = await ContentItemModel.create({ organizationId, type: 'SOCIAL', platform: 'INSTAGRAM', format: 'FEED_POST', purpose: 'PROMOTIONAL', title: 'SYNTHETIC approved room post', searchText: 'berlin room', status: 'APPROVED', body: {}, version: 1, language: 'en', createdBy: by, ownerId: by } as never);
for (let i = 0; i < 2; i += 1) await ContentAssetModel.collection.insertOne({ organizationId, contentId: post._id, kind: 'IMAGE', status: 'GENERATED', placeholder: false, archivedAt: null, prompt: 'synthetic', storageKey: `synthetic/${i}`, createdAt: new Date(), updatedAt: new Date() });

await mongoose.disconnect();
console.log(JSON.stringify({ ok: true }));
