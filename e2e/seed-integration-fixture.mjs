/**
 * UI-review fixture: seeds a Google Ads connection with a manager hierarchy and sync
 * states into a THROWAWAY review database, so the account-selection screen can be
 * reviewed without live provider credentials. Never point this at a real database.
 *
 *   node e2e/seed-integration-fixture.mjs <apiUrl> <mongoUri> <email> <password>
 */
import { MongoClient, ObjectId } from 'mongodb';

const [apiUrl, mongoUri, email, password] = process.argv.slice(2);
if (!mongoUri?.includes('ui_review')) {
  console.error('Refusing to seed: the database name must contain "ui_review".');
  process.exit(1);
}

const json = { 'Content-Type': 'application/json', Origin: 'http://localhost:3001' };
const register = await fetch(`${apiUrl}/api/v1/auth/register`, {
  method: 'POST',
  headers: json,
  body: JSON.stringify({ name: 'Fixture Reviewer', email, password }),
});
const cookie = register.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const org = await fetch(`${apiUrl}/api/v1/organizations`, {
  method: 'POST',
  headers: { ...json, Cookie: cookie },
  body: JSON.stringify({ name: 'Fixture Agency', currency: 'USD' }),
}).then((r) => r.json());
const organizationId = new ObjectId(org.data.organization.id);
const userId = new ObjectId((await fetch(`${apiUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } }).then((r) => r.json())).data.user.id);

const client = await MongoClient.connect(mongoUri);
const db = client.db();
const now = new Date();
const ago = (minutes) => new Date(now.getTime() - minutes * 60_000);
const idle = { status: 'IDLE', trigger: null, lastStartedAt: null, lastCompletedAt: null, lastSuccessfulAt: null, cursor: null, itemsSynced: null, consecutiveFailures: 0, lastError: null, lockedUntil: null, lockToken: null };
const ok = (items) => ({ ...idle, status: 'SUCCEEDED', trigger: 'scheduled', lastStartedAt: ago(42), lastCompletedAt: ago(41), lastSuccessfulAt: ago(42), itemsSynced: items });

const integrationId = new ObjectId();
await db.collection('integrations').insertOne({
  _id: integrationId,
  organizationId,
  provider: 'GOOGLE_ADS',
  status: 'ACTIVE',
  displayName: 'Google Ads · fixture.owner@example.test',
  externalAccountId: 'fixture-google-sub',
  providerUser: { id: 'fixture-google-sub', name: 'Fixture Owner', email: 'fixture.owner@example.test' },
  scopes: ['https://www.googleapis.com/auth/adwords', 'openid', 'email'],
  tokenExpiresAt: new Date(now.getTime() + 3_000_000),
  connectedBy: userId,
  connectedAt: ago(60 * 24 * 3),
  accountSync: ok(5),
  lastSyncedAt: ago(41),
  lastError: null,
  metadata: { apiVersion: 'v26', reviewFixture: true },
  createdAt: ago(60 * 24 * 3),
  updatedAt: now,
});

const account = (externalId, name, extra) => ({
  _id: new ObjectId(),
  organizationId,
  integrationId,
  provider: 'GOOGLE_ADS',
  externalId,
  name,
  currency: 'USD',
  timezone: 'America/New_York',
  status: 'ACTIVE',
  providerStatus: 'ENABLED',
  isManager: false,
  testAccount: false,
  parentExternalId: '1111111111',
  hierarchyPath: ['1111111111', externalId],
  loginCustomerId: '1111111111',
  business: null,
  selected: false,
  selectedAt: null,
  selectedBy: null,
  selectable: true,
  unavailableReason: null,
  sync: {},
  lastSyncedAt: null,
  lastDiscoveredAt: now,
  metadata: { reviewFixture: true },
  archivedAt: null,
  createdAt: now,
  updatedAt: now,
  ...extra,
});
const shoes = account('3333333333', 'Client Shoes', { selected: true, sync: { campaigns: ok(14) }, lastSyncedAt: ago(41) });
const hats = account('5555555555', 'Client Hats', {
  parentExternalId: '4444444444',
  hierarchyPath: ['1111111111', '4444444444', '5555555555'],
  selected: true,
  sync: { campaigns: { ...idle, status: 'FAILED', trigger: 'scheduled', lastStartedAt: ago(40), lastCompletedAt: ago(40), consecutiveFailures: 3, lastError: { code: 'PERMISSION:USER_PERMISSION_DENIED', message: 'The authorized Google user cannot access this account (check manager-account access).', occurredAt: ago(40), retryable: false } } },
});
await db.collection('adaccounts').insertMany([
  account('1111111111', 'Agency MCC', { isManager: true, parentExternalId: null, hierarchyPath: ['1111111111'], selectable: false, unavailableReason: 'Manager accounts have no campaigns of their own; select their client accounts.' }),
  shoes,
  account('4444444444', 'Regional MCC', { isManager: true, selectable: false, unavailableReason: 'Manager accounts have no campaigns of their own; select their client accounts.' }),
  hats,
  account('6666666666', 'Closed Client', { parentExternalId: '4444444444', hierarchyPath: ['1111111111', '4444444444', '6666666666'], status: 'CLOSED', providerStatus: 'CANCELED', selectable: false, unavailableReason: 'Account status is CANCELED.' }),
  account('2222222222', 'Direct Store', { parentExternalId: null, hierarchyPath: ['2222222222'], loginCustomerId: '2222222222', currency: 'EUR', timezone: 'Europe/Berlin' }),
]);
const campaigns = Array.from({ length: 6 }, (_, i) => ({
  organizationId, integrationId, adAccountId: shoes._id, provider: 'GOOGLE_ADS', externalId: String(900 + i), name: `Fixture campaign ${i}`,
  status: 'ACTIVE', lastSyncedAt: ago(41), removedAt: null, createdAt: now, updatedAt: now,
}));
await db.collection('campaigns').insertMany(campaigns);
await db.collection('adgroups').insertMany(campaigns.slice(0, 4).map((c, i) => ({ ...c, _id: new ObjectId(), kind: 'AD_GROUP', externalId: String(5000 + i), campaignExternalId: c.externalId })));
await client.close();
console.log(JSON.stringify({ organizationId: String(organizationId), integrationId: String(integrationId) }));
