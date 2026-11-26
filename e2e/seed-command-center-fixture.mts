/**
 * Extra fixture for the Command Center browser review. Run AFTER seed-ai-fixture.mts, against the same
 * THROWAWAY database (URI must contain "ui_review"). Inserts synthetic, clearly labeled competitor and
 * trend observations directly, because producing them for real needs a live web-search provider.
 * Autopilot then turns them into recommendations through the real pipeline.
 *
 *   npx tsx e2e/seed-command-center-fixture.mts <mongoUri ui_review> <organizationId>
 */
import mongoose, { Types } from 'mongoose';
import { BrainProfileModel } from '../apps/api/src/modules/ai/models/brain.models';
import { CompetitorModel, CompetitorSnapshotModel, MarketTrendModel } from '../apps/api/src/modules/intelligence/models';

const [mongoUri, orgId] = process.argv.slice(2);
if (!mongoUri?.includes('ui_review') || !orgId) {
  console.error('Usage: <mongoUri containing "ui_review"> <organizationId>');
  process.exit(1);
}
await mongoose.connect(mongoUri);
const organizationId = new Types.ObjectId(orgId);
const now = new Date();
const field = (value: string) => ({ value, origin: 'USER' as const, verification: 'VERIFIED' as const });

await BrainProfileModel.updateOne({ organizationId }, { $set: { fields: { businessName: field('Fixture Housing Co'), industry: field('Student accommodation'), description: field('Fixture: furnished student housing near campuses.') } } }, { upsert: true });

const competitor = await CompetitorModel.create({ organizationId, name: 'Fixture Rival Rooms', normalizedName: 'fixture rival rooms', status: 'TRACKED', createdBy: new Types.ObjectId(), domains: ['rival.example'], socialHandles: {}, adLibraryPageIds: [], adCountries: [], products: [], markets: [], lastScannedAt: now });
await CompetitorSnapshotModel.create({
  organizationId,
  competitorId: competitor._id,
  kind: 'WEB_SCAN',
  capturedAt: now,
  summary: 'Fixture: the rival promotes premium rooms and does not mention total monthly cost.',
  observations: [],
  opportunities: [{ text: 'Lead with all-inclusive monthly pricing; the rival does not state total cost.', basis: 'The offers page lists room prices without bills or fees.', evidence: 'EXTERNAL_RESEARCH' }],
  ads: [],
  sources: [{ id: 'S1', title: 'Fixture rival offers page', url: 'https://rival.example/offers', publishedAt: null, retrievedAt: now }],
  limitations: ['Fixture data, not a real scan.'],
  changes: ['New: premium rooms section'],
});
const evidence = { evidence: 'EXTERNAL_RESEARCH' as const, sourceKind: 'WEB' as const, source: 'Fixture housing report', url: 'https://example.org/housing-report', retrievedAt: now, publishedAt: now, verification: 'UNVERIFIED' as const, confidence: 'MEDIUM' as const, period: null };
await MarketTrendModel.create({ organizationId, key: 'fixture-affordability', title: 'Students compare total monthly cost', description: 'Fixture: interest in all-in monthly cost is rising.', direction: 'RISING', status: 'ACTIVE', markets: [], whyItMatters: 'Cost transparency drives enquiries.', relevance: 'Matches the housing offer.', opportunity: 'Own the cost-transparency message.', contentIdeas: ['Short video: what a month really costs'], evidence: [evidence], confidence: 'MEDIUM', firstSeenAt: now, lastSeenAt: now, observations: [], version: 0 });
console.log(JSON.stringify({ ok: true, competitor: String(competitor._id) }));
await mongoose.disconnect();
