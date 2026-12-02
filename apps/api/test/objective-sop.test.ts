import { strToU8, zipSync } from 'fflate';
import { Types } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest } from '../src/modules/ai/providers/types';
import { objectiveSopInstructions, readSopDocument } from '../src/modules/objectives/sop';
import { BlogAiSuggestionModel, ContentItemModel, ObjectiveSopModel, VideoProjectModel } from '../src/models';
import { addMember, buildApp, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

/** The SOP a member uploads on an objective: reading the file, who may change it, and that AI work for it carries it. */
useTestDatabase();

const provider = new TestAiProvider();
const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
const logger = createLogger({ level: 'silent' });
const ctx = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), aiProviders: new AiProviderRegistry(config.ai, { test: provider }) });
const app = buildApp(ctx);
const prompts: AiGenerateRequest[] = [];
provider.handler = (req) => {
  prompts.push(req);
  return { text: '{}', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end', raw: null, model: 'test-model' };
};

const SOP = 'RULE-ALPHA: always open with the student’s question and keep every sentence short.';
let owner: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrg: string;

const as = (u: TestUser, org = orgId) => ({
  get: (p: string) => u.agent.get(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  patch: (p: string, b?: unknown) => u.agent.patch(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  delete: (p: string) => u.agent.delete(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
  upload: (p: string, name: string, data: Buffer, org2 = org) => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org2).set('X-File-Name', encodeURIComponent(name)).set('Content-Type', 'application/octet-stream').send(data),
});
const create = async (type: string) => (await as(owner).post('/objectives', { type, title: `SOP ${type}` })).body.data.objective.id as string;

beforeAll(async () => {
  [owner, viewer, outsider] = (await Promise.all(['S Owner', 'S Viewer', 'S Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser];
  orgId = (await createOrganization(owner, 'SOP Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other SOP Org')).id;
  await addMember(owner, orgId, viewer, 'VIEWER');
});

describe('reading the document', () => {
  it('reads text and Word files and refuses what it cannot follow', () => {
    expect(readSopDocument('sop.md', Buffer.from(`FEFF${SOP}\r\n`))).toBe(SOP);
    const docx = zipSync({ 'word/document.xml': strToU8(`<w:document><w:body><w:p><w:r><w:t>Tone &amp; voice</w:t></w:r></w:p><w:p><w:r><w:t>${SOP}</w:t></w:r></w:p></w:body></w:document>`) });
    expect(readSopDocument('SOP.DOCX', Buffer.from(docx))).toBe(`Tone & voice\n${SOP}`);
    expect(() => readSopDocument('sop.doc', Buffer.from(SOP))).toThrow(/Word \(\.docx\)/);
    expect(() => readSopDocument('sop.txt', Buffer.from('short'))).toThrow(/too little text/);
    expect(() => readSopDocument('sop.txt', Buffer.from('word '.repeat(7000)))).toThrow(/at most 30,000/);
    expect(() => readSopDocument('sop.pdf', Buffer.from('%PDF-1.4\nnothing readable here at all'))).toThrow(/could not be read/);
    expect(() => readSopDocument('sop.docx', Buffer.from('not a zip'))).toThrow(/Word document/);
  });
});

describe('uploading', () => {
  it('stores, replaces and removes the SOP of the four content objectives only', async () => {
    for (const type of ['BLOG', 'REMOTION_VIDEO', 'UGC_VIDEO', 'LINKEDIN_CONTENT']) {
      const id = await create(type);
      expect((await as(owner).get(`/objectives/${id}/sop`)).body.data.sop).toBeNull();
      const up = await as(owner).upload(`/objectives/${id}/sop`, 'sop.txt', Buffer.from(SOP));
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      await as(owner).upload(`/objectives/${id}/sop`, 'new.txt', Buffer.from(`${SOP} Updated.`));
      expect((await as(owner).get(`/objectives/${id}/sop`)).body.data.sop).toMatchObject({ fileName: 'new.txt', text: `${SOP} Updated.` });
      expect(await ObjectiveSopModel.countDocuments({ organizationId: new Types.ObjectId(orgId), objectiveId: new Types.ObjectId(id) })).toBe(1);
      expect((await as(owner).delete(`/objectives/${id}/sop`)).status).toBe(200);
      expect((await as(owner).get(`/objectives/${id}/sop`)).body.data.sop).toBeNull();
    }
    const ads = await create('META_CAMPAIGN');
    expect((await as(owner).upload(`/objectives/${ads}/sop`, 'sop.txt', Buffer.from(SOP))).status).toBe(400);
  });

  it('lets a reader read it, and nobody without edit rights or outside the organization change it', async () => {
    const id = await create('BLOG');
    await as(owner).upload(`/objectives/${id}/sop`, 'sop.txt', Buffer.from(SOP));
    expect((await as(viewer).get(`/objectives/${id}/sop`)).status).toBe(200);
    expect((await as(viewer).upload(`/objectives/${id}/sop`, 'x.txt', Buffer.from(SOP))).status).toBe(403);
    expect((await as(viewer).delete(`/objectives/${id}/sop`)).status).toBe(403);
    expect((await as(outsider, otherOrg).get(`/objectives/${id}/sop`)).status).toBe(404);
    expect((await as(outsider, otherOrg).upload(`/objectives/${id}/sop`, 'x.txt', Buffer.from(SOP))).status).toBe(404);
  });
});

describe('AI work follows it', () => {
  it('is found from every kind of task input, and only inside its organization', async () => {
    const id = await create('REMOTION_VIDEO');
    await as(owner).upload(`/objectives/${id}/sop`, 'sop.txt', Buffer.from(SOP));
    const org = new Types.ObjectId(orgId);
    const objectiveId = new Types.ObjectId(id);
    const suggestion = new Types.ObjectId();
    const project = new Types.ObjectId();
    const content = new Types.ObjectId();
    await BlogAiSuggestionModel.collection.insertOne({ _id: suggestion, organizationId: org, objectiveId });
    await VideoProjectModel.collection.insertOne({ _id: project, organizationId: org, objectiveLink: { objectiveId, stepId: 'script' } });
    await ContentItemModel.collection.insertOne({ _id: content, organizationId: org, objectiveLink: { objectiveId, stepId: 'creation' } });
    for (const task of [{ objectiveId: id }, { suggestionId: String(suggestion) }, { projectId: String(project) }, { contentId: String(content) }]) {
      expect(await objectiveSopInstructions(org, task, 'B1'), JSON.stringify(task)).toContain('RULE-ALPHA');
      expect(await objectiveSopInstructions(new Types.ObjectId(otherOrg), task, 'B1')).toBeNull();
    }
    expect(await objectiveSopInstructions(org, { objectiveId: String(new Types.ObjectId()) }, 'B1')).toBeNull();
  });

  it('reaches the first AI draft of a blog and of a LinkedIn post', async () => {
    for (const [type, base] of [['BLOG', 'blogs'], ['LINKEDIN_CONTENT', 'linkedin']] as const) {
      const id = await create(type);
      await as(owner).upload(`/objectives/${id}/sop`, 'sop.txt', Buffer.from(SOP));
      const opportunity = { title: 'Housing in Berlin', topic: 'Housing', audience: 'Students', rationale: 'Intake', searchIntent: 'INFORMATIONAL', keywords: [], purpose: 'EDUCATIONAL', format: 'FEED_POST' };
      await as(owner).patch(`/objectives/${id}/steps/opportunity`, { output: { opportunity } });
      await as(owner).patch(`/objectives/${id}/steps/strategy`, { output: { strategy: { angle: 'Start early', keyMessage: 'Start early', format: 'FEED_POST' } } });
      prompts.length = 0;
      const res = await as(owner).post(`/${base}/${id}/draft`, { mode: 'ai' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      for (let i = 0; i < 200 && !prompts.length; i += 1) await new Promise((r) => setTimeout(r, 25));
      expect(prompts[0]!.system, type).toContain('RULE-ALPHA');
    }
  });
});
