import type { Express } from 'express';
import { Types } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import type { AppContext } from '../src/app-context';
import { IntelligenceContextService } from '../src/modules/ai/context/intelligence-context.service';
import { actorForUser } from '../src/modules/ai/runtime/tenant';
import { MarketRecordModel, MarketWorkbookModel } from '../src/modules/market-intelligence/models';
import { excelSerialToIso, readWorkbook, WorkbookFormatError } from '../src/modules/market-intelligence/xlsx-reader';
import { parseDate } from '../src/modules/market-intelligence/ingest';
import { buildXlsx, type FixtureSheet } from './fakes/xlsx-builder';
import { addMember, buildApp, createOrganization, INTEGRATION_TEST_ENV, registerUser, testConfig, useTestDatabase, buildContext, type TestUser } from './helpers';

/** M14 — Brands to Ads workbook ingestion. Uses SYNTHETIC fixtures; the real workbook was not available. */
useTestDatabase();

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEETS: FixtureSheet[] = [
  {
    name: 'Ads',
    rows: [
      ['Brands to Ads (test fixture)'],
      [],
      ['Brand', 'Platform', 'Headline', 'Ad Text', 'Start Date', 'Link', 'CTA', 'Region note'],
      ['Acme Rival', 'Instagram', 'Save ten hours', 'Automate your reports today', { date: 45000 }, 'https://example.com/ad/1', 'Learn more', 'EU only'],
      [null, 'Facebook', 'Another angle', 'Different text for a different ad', '03/04/2025', 'https://example.com/ad/2', 'Sign up', null],
      ['Acme Rival', 'Instagram', 'Save ten hours', 'Automate your reports today', { date: 45000 }, 'https://example.com/ad/1', 'Learn more', 'duplicate'],
      ['Beta Co', 'TikTok', 'Hidden costs', 'What does a room really cost?', '15 Mar 2024', 'https://example.com/ad/3', 'Explore', null],
      [null, null, null],
      ['Gamma Inc'],
    ],
  },
  { name: 'Delta Brand', rows: [['Platform', 'Ad Text', 'Format'], ['Instagram', 'Delta says hello', 'Reel'], ['Facebook', 'Delta offer', 'Carousel']] },
  { name: 'Calculated', rows: [['Brand', 'Ad Text', 'Score'], ['Epsilon', 'Formula row', { formula: 'A2+1', cached: 7 }], ['Epsilon', 'No cache row', { formula: 'A3+1' }]] },
  { name: 'Hidden notes', hidden: true, rows: [['Brand', 'Notes'], ['Zeta', 'Hidden sheet note']] },
  { name: 'Empty', rows: [] },
];

let ctx: AppContext;
let app: Express;
let owner: TestUser;
let admin: TestUser;
let marketer: TestUser;
let outsider: TestUser;
let orgA: string;
let orgB: string;

const as = (user: TestUser, org = orgA) => ({
  get: (path: string) => user.agent.get(`/api/v1${path}`).set(ORGANIZATION_HEADER, org),
  post: (path: string, body?: unknown) => user.agent.post(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  upload: (file: Buffer, name = 'brands.xlsx') => user.agent.post('/api/v1/market-intelligence/workbooks').set(ORGANIZATION_HEADER, org).set('Content-Type', XLSX).set('X-File-Name', encodeURIComponent(name)).send(file),
});
async function ok<T = Record<string, unknown>>(res: { status: number; body: { data: T } }, status = 200): Promise<T> {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
}

beforeAll(async () => {
  ctx = buildContext(testConfig({ ...INTEGRATION_TEST_ENV }));
  app = buildApp(ctx);
  [owner, admin, marketer, outsider] = (await Promise.all(['Owner', 'Admin', 'Marketer', 'Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser];
  orgA = (await createOrganization(owner, 'Workbook Org A')).id;
  orgB = (await createOrganization(outsider, 'Workbook Org B')).id;
  await addMember(owner, orgA, admin, 'ADMIN');
  await addMember(owner, orgA, marketer, 'MARKETING_MANAGER');
});

describe('xlsx reader', () => {
  it('reads values, dates, hidden sheets and formulas without evaluating them', () => {
    const wb = readWorkbook(new Uint8Array(buildXlsx(SHEETS)));
    expect(wb.sheets.map((s) => s.name)).toEqual(['Ads', 'Delta Brand', 'Calculated', 'Hidden notes', 'Empty']);
    expect(wb.sheets[3]!.hidden).toBe(true);
    const ads = wb.sheets[0]!;
    expect(ads.rows.get(4)!.get(4)).toMatchObject({ value: '2023-03-15', isDate: true });
    expect(wb.sheets[2]!.formulaCount).toBe(2);
    expect(wb.sheets[2]!.uncachedFormulas).toBe(1);
    expect(excelSerialToIso(45000)).toBe('2023-03-15');
  });

  it('refuses non-workbooks, macro-enabled files and corrupt archives', () => {
    expect(() => readWorkbook(new Uint8Array(Buffer.from('hello world, not a zip')))).toThrow(WorkbookFormatError);
    expect(() => readWorkbook(new Uint8Array(buildXlsx(SHEETS, { 'xl/vbaProject.bin': 'macro' })))).toThrow(/Macro/);
    expect(() => readWorkbook(new Uint8Array(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('garbage-garbage-garbage')])))).toThrow(WorkbookFormatError);
  });

  it('never guesses ambiguous day/month dates', () => {
    expect(parseDate('03/04/2025')).toEqual({ date: null, ambiguous: true });
    expect(parseDate('25/04/2025')).toEqual({ date: '2025-04-25', ambiguous: false });
    expect(parseDate('15 Mar 2024')).toEqual({ date: '2024-03-15', ambiguous: false });
    expect(parseDate('2024-03-15')).toEqual({ date: '2024-03-15', ambiguous: false });
  });
});

describe('workbook import', () => {
  it('only administrators can upload; members with intelligence access can read', async () => {
    expect((await as(marketer).upload(buildXlsx(SHEETS))).status).toBe(403);
    expect((await as(marketer).get('/market-intelligence/summary')).status).toBe(200);
    expect((await as(outsider, orgA).get('/market-intelligence/summary')).status).toBe(403);
  });

  it('imports every sheet with provenance, dedup, inferred brands and honest warnings', async () => {
    const file = buildXlsx(SHEETS);
    const res = await ok<{ workbook: { id: string; version: number; status: string; active: boolean; counts: Record<string, number>; sheets: Array<{ name: string; skipped: boolean; reason: string | null; imported: number; skippedRows: number; duplicates: number; headerRow: number | null; brandFromSheet: boolean; warnings: string[]; hidden: boolean }> } }>(await as(admin).upload(file), 201);
    const w = res.workbook;
    expect(w).toMatchObject({ version: 1, status: 'READY', active: true });
    const sheet = (n: string) => w.sheets.find((s) => s.name === n)!;
    expect(sheet('Ads')).toMatchObject({ headerRow: 3, imported: 3, duplicates: 1 });
    expect(sheet('Ads').skippedRows).toBeGreaterThanOrEqual(1); // the brand-only heading row (fully empty rows are not stored in the file)
    expect(sheet('Ads').warnings.join(' ')).toMatch(/merged cells|ambiguous|could be day\/month/);
    expect(sheet('Delta Brand')).toMatchObject({ imported: 2, brandFromSheet: true });
    expect(sheet('Calculated').warnings.join(' ')).toMatch(/no stored result/);
    expect(sheet('Hidden notes')).toMatchObject({ hidden: true, imported: 1 });
    expect(sheet('Empty')).toMatchObject({ skipped: true });
    expect(w.counts.records).toBe(3 + 2 + 2 + 1);

    const records = await MarketRecordModel.find({ organizationId: new Types.ObjectId(orgA), workbookId: new Types.ObjectId(w.id) }).lean();
    const acme = records.filter((r) => r.brandKey === 'acme-rival');
    expect(acme).toHaveLength(2); // the exact duplicate collapsed, the distinct ad kept
    const first = acme.find((r) => r.row === 4)!;
    expect(first).toMatchObject({ sheet: 'Ads', startDate: '2023-03-15', workbookVersion: 1 });
    expect(first.alsoAt).toEqual([{ sheet: 'Ads', row: 6 }]);
    const inferred = acme.find((r) => r.row === 5)!;
    expect(inferred.inferred).toContain('brand');
    expect(inferred.startDate).toBeNull();
    expect(inferred.extra['startDate (as written)']).toBe('03/04/2025');
    expect(first.extra['Region note']).toBe('EU only');
    expect(records.find((r) => r.brandKey === 'delta-brand')?.inferred).toContain('brand');
  });

  it('serves a summary, records with provenance, and keeps the original file byte for byte', async () => {
    const summary = await ok<{ available: boolean; totals: { records: number; brands: number }; brands: Array<{ brand: string; records: number }>; caveat: string }>(await as(marketer).get('/market-intelligence/summary'));
    expect(summary.available).toBe(true);
    expect(summary.totals.brands).toBeGreaterThanOrEqual(5);
    expect(summary.caveat).toMatch(/not verified/);
    const page = await ok<{ total: number; items: Array<{ brand: string; platform: string; provenance: { sheet: string; row: number } }> }>(await as(marketer).get('/market-intelligence/records?brand=Acme%20Rival'));
    expect(page.total).toBe(2);
    expect(page.items[0]!.provenance).toMatchObject({ sheet: 'Ads' });
    const list = await ok<{ items: Array<{ id: string }> }>(await as(marketer).get('/market-intelligence/workbooks'));
    const dl = await as(admin).get(`/market-intelligence/workbooks/${list.items[0]!.id}/download`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect((dl.body as Buffer).equals(buildXlsx(SHEETS))).toBe(true);
    expect((await as(marketer).get(`/market-intelligence/workbooks/${list.items[0]!.id}/download`)).status).toBe(403);
  });

  it('re-importing the same file is a no-op; a changed file becomes a new version with a diff', async () => {
    const same = await ok<{ unchanged: boolean }>(await as(admin).upload(buildXlsx(SHEETS)), 200);
    expect(same.unchanged).toBe(true);
    const changed = SHEETS.map((s) => (s.name === 'Delta Brand' ? { ...s, rows: [...s.rows, ['TikTok', 'Delta new ad', 'Video']] } : s));
    const v2 = await ok<{ workbook: { version: number; diff: { added: number; removed: number; unchanged: number; previousVersion: number } } }>(await as(admin).upload(buildXlsx(changed)), 201);
    expect(v2.workbook.version).toBe(2);
    expect(v2.workbook.diff).toMatchObject({ added: 1, removed: 0, previousVersion: 1 });
    const versions = await ok<{ items: Array<{ version: number; status: string; active: boolean }> }>(await as(admin).get('/market-intelligence/workbooks'));
    expect(versions.items.map((v) => [v.version, v.status, v.active])).toEqual([[2, 'READY', true], [1, 'SUPERSEDED', false]]);
    expect(await MarketRecordModel.countDocuments({ organizationId: new Types.ObjectId(orgA), workbookVersion: 1 })).toBeGreaterThan(0); // history kept
  });

  it('a failed import leaves the active version untouched and records the failure', async () => {
    const bad = await as(admin).upload(Buffer.from('PK\x03\x04 not really a workbook, just bytes'));
    expect(bad.status).toBe(422);
    const noRows = await as(admin).upload(buildXlsx([{ name: 'Only title', rows: [['just a title']] }]));
    expect(noRows.status).toBe(422);
    const versions = await ok<{ items: Array<{ version: number; status: string; active: boolean; failure: string | null }> }>(await as(admin).get('/market-intelligence/workbooks'));
    expect(versions.items.filter((v) => v.active)).toHaveLength(1);
    expect(versions.items.find((v) => v.active)!.version).toBe(2);
    expect(versions.items.some((v) => v.status === 'FAILED' && v.failure)).toBe(true);
    const failed = await MarketWorkbookModel.findOne({ organizationId: new Types.ObjectId(orgA), status: 'FAILED' }).lean();
    expect(await MarketRecordModel.countDocuments({ organizationId: new Types.ObjectId(orgA), workbookId: failed!._id })).toBe(0);
  });

  it('re-processes the stored original with a corrected column mapping as a new version', async () => {
    const versions = await ok<{ items: Array<{ id: string; version: number; active: boolean }> }>(await as(admin).get('/market-intelligence/workbooks'));
    const active = versions.items.find((v) => v.active)!;
    const detail = await ok<{ workbook: { sheets: Array<{ name: string; columns: Array<{ index: number; header: string; field: string | null }> }> } }>(await as(admin).get(`/market-intelligence/workbooks/${active.id}`));
    const regionCol = detail.workbook.sheets.find((s) => s.name === 'Ads')!.columns.find((c) => c.header === 'Region note')!;
    expect(regionCol.field).toBeNull();
    const re = await ok<{ workbook: { version: number } }>(await as(admin).post(`/market-intelligence/workbooks/${active.id}/reprocess`, { mapping: { Ads: { columns: { [String(regionCol.index)]: 'country' } } } }), 201);
    expect(re.workbook.version).toBeGreaterThan(active.version); // failed imports also consume a version number
    const records = await ok<{ items: Array<{ country: string | null }> }>(await as(admin).get('/market-intelligence/records?brand=Acme%20Rival'));
    expect(records.items.some((r) => r.country === 'EU only')).toBe(true);
    expect((await as(admin).post(`/market-intelligence/workbooks/${active.id}/reprocess`, { mapping: { Ads: { columns: { '2': 'notAField' } } } })).status).toBe(400);
  });

  it('keeps each organization’s workbook private', async () => {
    const other = await ok<{ available: boolean; totals: { records: number } }>(await as(outsider, orgB).get('/market-intelligence/summary'));
    expect(other.available).toBe(false);
    const versions = await ok<{ items: unknown[] }>(await as(owner).get('/market-intelligence/workbooks'));
    const id = (versions.items[0] as { id: string }).id;
    expect((await as(outsider, orgB).get(`/market-intelligence/workbooks/${id}`)).status).toBe(404);
  });
});

describe('workbook intelligence reaches the shared context', () => {
  it('provides labeled, unverified workbook items with version and import date', async () => {
    const actor = await actorForUser(new Types.ObjectId(orgA), new Types.ObjectId(owner.user.id));
    const collected = await new IntelligenceContextService(ctx).collect(actor, { topic: 'Acme Rival instagram ads', sources: ['WORKBOOK'] });
    const items = collected.items.filter((i) => i.kind === 'WORKBOOK');
    expect(items.length).toBeGreaterThan(1);
    expect(items.every((i) => i.evidence === 'UNVERIFIED_FACT')).toBe(true);
    const acme = items.find((i) => /Acme Rival/.test(i.label))!;
    expect(acme.text).toMatch(/Brands to Ads workbook v\d+/);
    expect(acme.text).toMatch(/not verified as current/);
    expect(acme.text).toMatch(/\[Ads row 4\]/);
    expect(collected.availability.find((a) => a.kind === 'WORKBOOK')?.available).toBe(true);
    const none = await new IntelligenceContextService(ctx).collect(await actorForUser(new Types.ObjectId(orgB), new Types.ObjectId(outsider.user.id)), { topic: 'x', sources: ['WORKBOOK'] });
    expect(none.items).toHaveLength(0);
    expect(none.availability.find((a) => a.kind === 'WORKBOOK')?.available).toBe(false);
  });
});
