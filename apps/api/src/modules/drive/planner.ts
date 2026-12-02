import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import {
  composeLinkedInText,
  OBJECTIVE_APPROVAL_REQUIREMENTS,
  REQUIREMENTS_FROM_VERSION,
  type ContentStatus,
  type DrivePreferences,
  type ObjectiveType,
} from '@mp/shared';
import type { AppContext } from '../../app-context';
import { approvalState as googleApproval, getPlan as getGooglePlan } from '../google-campaigns/plan';
import { exportFile } from '../google-campaigns/export';
import { buildTextPdf, buildDocx, articleBlocks } from '../blogs/documents';
import { buildExport, type ExportInput } from '../blogs/export';
import { ContentAssetModel, ContentItemModel, type ContentAsset, type ContentItem } from '../content-studio/models';
import { buildPdf } from '../linkedin/carousel';
import { brandFor, carouselPages, designFor, postBody, renderCapability, renderPages } from '../linkedin/carousel-export';
import { linkedContent } from '../google-campaigns/data';
import { creativeReadiness } from '../meta-campaigns/data';
import { metaCopyCsv } from '../meta-campaigns/export';
import { approvalState as metaApproval, getPlan as getMetaPlan } from '../meta-campaigns/plan';
import { artifactApprovalState } from '../objectives/artifact-approval';
import { contentArtifact, objectiveItem } from '../objectives/content-artifact';
import { sourceAuthorizations } from '../objectives/content-eligibility';
import { ObjectiveInstanceModel, type ObjectiveInstance } from '../objectives/models';
import { OrganizationModel } from '../organizations/organization.model';
import { approvedRender, videoArtifact } from '../remotion/artifact';
import { storageFor } from '../settings/runtime';
import { VideoProjectModel, type VideoProject } from '../video/models';
import { bufferSource, DriveError, type ByteSource } from './destination';
import { extensionFor, fileName, safeName } from './names';

/**
 * Which files of a finished piece of work belong in external storage. Planning only reads: it never approves, reviews,
 * publishes or changes anything. A file is planned only while the work it belongs to is approved right now.
 */
export type PlanTarget = { objectiveId: string } | { contentId: string } | { videoProjectId: string };

export interface FolderSegment {
  /** Stable identity of the folder, so renaming a record keeps its folder. */
  key: string;
  name: string;
}

export type FileGroup = 'final' | 'source' | 'image';

export interface PlannedFile {
  recordKey: string;
  slot: string;
  /** Changes when the file's content changes; the same revision is never uploaded twice. */
  revisionKey: string;
  group: FileGroup;
  label: string;
  title: string;
  folder: FolderSegment[];
  stem: string;
  extension: string;
  mimeType: string;
  objective: { id: Types.ObjectId; type: ObjectiveType } | null;
  access: ObjectiveType | null;
  contentId: Types.ObjectId | null;
  videoProjectId: Types.ObjectId | null;
  assetId: Types.ObjectId | null;
  /** Produces the bytes. Stored files are read in pieces; generated files are built only when uploaded. */
  load(): Promise<ByteSource>;
}

export interface Plan {
  files: PlannedFile[];
  /** Why there is nothing to upload, in words a person can act on. */
  reason: string | null;
}

const APPROVED: ReadonlyArray<ContentStatus> = ['APPROVED', 'SCHEDULED', 'PUBLISHED'];
const hash = (value: unknown) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value ?? null)).digest('hex').slice(0, 32);
const nothing = (reason: string): Plan => ({ files: [], reason });
const category = (...names: string[]): FolderSegment[] => names.map((name) => ({ key: name, name }));
const leaf = (recordKey: string, title: string): FolderSegment => ({ key: recordKey, name: safeName(title) });

type Common = Pick<PlannedFile, 'recordKey' | 'title' | 'folder' | 'objective' | 'access' | 'contentId' | 'videoProjectId'>;

export class DrivePlanner {
  constructor(private readonly ctx: AppContext) {}

  async plan(org: Types.ObjectId, target: PlanTarget, preferences: DrivePreferences): Promise<Plan> {
    const plan = await this.resolve(org, target, preferences);
    // Preferences drop working files and images; finished deliverables are always included.
    const files = plan.files.filter((f) => (f.group === 'source' ? preferences.sourceFiles : f.group === 'image' ? preferences.images : true));
    return { files, reason: files.length ? null : (plan.reason ?? 'There are no finished files to upload.') };
  }

  private async resolve(org: Types.ObjectId, target: PlanTarget, preferences: DrivePreferences): Promise<Plan> {
    if ('objectiveId' in target) return this.objective(org, target.objectiveId, preferences);
    if ('contentId' in target) {
      const item = await this.item(org, target.contentId);
      if (!item) return nothing('The content no longer exists.');
      if (item.objectiveLink) return this.objective(org, String(item.objectiveLink.objectiveId), preferences);
      if (!APPROVED.includes(item.status)) return nothing('The content is not approved yet.');
      return { files: await this.contentFiles(org, item, null, preferences), reason: null };
    }
    const project = Types.ObjectId.isValid(target.videoProjectId) ? await VideoProjectModel.findOne({ _id: new Types.ObjectId(target.videoProjectId), organizationId: org }).lean<VideoProject>() : null;
    if (!project) return nothing('The video no longer exists.');
    if (project.objectiveLink) return this.objective(org, String(project.objectiveLink.objectiveId), preferences);
    if (project.status !== 'APPROVED') return nothing('The video is not approved yet.');
    return { files: await this.videoFiles(org, project, null), reason: null };
  }

  private item(org: Types.ObjectId, id: string) {
    return Types.ObjectId.isValid(id) ? ContentItemModel.findOne({ _id: new Types.ObjectId(id), organizationId: org, archivedAt: null }).lean<ContentItem>() : Promise.resolve(null);
  }

  // ── Objectives ─────────────────────────────────────────────────────────

  private async objective(org: Types.ObjectId, objectiveId: string, preferences: DrivePreferences): Promise<Plan> {
    const doc = Types.ObjectId.isValid(objectiveId) ? await ObjectiveInstanceModel.findOne({ _id: new Types.ObjectId(objectiveId), organizationId: org }).lean<ObjectiveInstance>() : null;
    if (!doc) return nothing('The objective no longer exists.');
    if (doc.status === 'CANCELLED') return nothing('The objective was cancelled.');
    if (doc.workflow.version < REQUIREMENTS_FROM_VERSION) return nothing('This older objective does not record the approvals needed to select finished files. Upload its content from Content Studio or Video Production after approving it there.');
    const objective = { id: doc._id, type: doc.type };

    if (doc.type === 'META_CAMPAIGN' || doc.type === 'GOOGLE_ADS') {
      return doc.type === 'META_CAMPAIGN' ? this.metaFiles(org, doc) : this.googleFiles(org, doc);
    }

    const video = doc.type === 'REMOTION_VIDEO' || doc.type === 'UGC_VIDEO';
    const project = video ? await VideoProjectModel.findOne({ organizationId: org, 'objectiveLink.objectiveId': doc._id }).lean<VideoProject>() : null;
    const artifact = video ? videoArtifact(project) : await contentArtifact(org, objectiveId);
    const kind = OBJECTIVE_APPROVAL_REQUIREMENTS[doc.type][0]!.kind!;
    const deliverables = doc.deliverables.map((d) => ({ id: d.id, kind: d.kind, approval: d.approval, ref: d.ref }));
    const state = await artifactApprovalState(org, objectiveId, deliverables, kind, artifact);
    if (state !== 'APPROVED') return nothing('The objective’s approval does not cover this work yet. Finished files are uploaded after it is approved.');
    if (project) return { files: await this.videoFiles(org, project, objective), reason: null };
    const item = await objectiveItem(org, objectiveId);
    if (!item) return nothing('The content no longer exists.');
    return { files: await this.contentFiles(org, item, objective, preferences, doc), reason: null };
  }

  // ── Written content ────────────────────────────────────────────────────

  private async contentFiles(org: Types.ObjectId, item: ContentItem, objective: PlannedFile['objective'], preferences: DrivePreferences, doc?: ObjectiveInstance): Promise<PlannedFile[]> {
    const blog = item.type === 'BLOG';
    const recordKey = `content:${item._id}`;
    const year = String(new Date(item.createdAt).getUTCFullYear());
    const platform = item.platform === 'LINKEDIN' ? 'LinkedIn' : safeName(item.platform.charAt(0) + item.platform.slice(1).toLowerCase().replace(/_/g, ' '));
    const path = blog ? category('Blogs', ...(preferences.organizeByYear ? [year] : [])) : category('Social Media', platform);
    const common: Common = { recordKey, title: item.title, folder: [...path, leaf(recordKey, item.title)], objective, access: objective?.type ?? null, contentId: item._id, videoProjectId: null };
    const files: PlannedFile[] = [];
    const generated = (slot: string, group: FileGroup, label: string, stem: string, extension: string, mimeType: string, revisionKey: string, build: () => Buffer) =>
      files.push({ ...common, slot, group, label, stem, extension, mimeType, revisionKey, assetId: null, load: async () => bufferSource(build()) });

    if (blog) {
      const input: ExportInput = { title: item.title, status: item.status === 'SCHEDULED' || item.status === 'PUBLISHED' ? 'APPROVED' : item.status, language: item.language, body: item.body as ExportInput['body'], publicationUrl: null };
      const html = buildExport(input, 'html').content;
      const markdown = buildExport(input, 'markdown').content;
      const blocks = articleBlocks(input);
      generated('article-html', 'final', 'Article (HTML)', 'article', 'html', 'text/html', hash(html), () => Buffer.from(html, 'utf8'));
      generated('article-docx', 'final', 'Article (Word)', 'article', 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', hash(blocks), () => buildDocx(blocks));
      // Articles with characters the PDF font cannot show get no PDF.
      const pdf = buildTextPdf(blocks);
      if (pdf) generated('article-pdf', 'final', 'Article (PDF)', 'article', 'pdf', 'application/pdf', hash(blocks), () => pdf);
      generated('article-markdown', 'source', 'Article (Markdown)', 'article', 'md', 'text/markdown', hash(markdown), () => Buffer.from(markdown, 'utf8'));
    } else {
      const body = postBody(item.body);
      const slides = body.slides.length ? `\n\n${body.slides.map((s, i) => `Slide ${i + 1}: ${s.title}\n${s.text}`).join('\n\n')}` : '';
      const text = item.platform === 'LINKEDIN' ? composeLinkedInText(body) : [body.hook, body.caption, body.cta, body.hashtags.join(' ')].filter(Boolean).join('\n\n');
      const copy = `${text}${slides}\n`;
      generated('post-copy', 'final', 'Post copy', 'post-copy', 'txt', 'text/plain', hash(copy), () => Buffer.from(copy, 'utf8'));
      // Planned when page rendering is enabled. A machine without the renderer then says so, instead of dropping the file.
      if (item.format === 'CAROUSEL' && body.slides.length >= 2 && this.ctx.config.media.videoRenderEnabled) {
        const organization = await OrganizationModel.findById(org, { name: 1 }).lean<{ name: string }>();
        const { brand } = await brandFor(org, organization?.name);
        const saved = (doc?.steps.find((s) => s.id === 'design')?.output as { design?: unknown } | undefined)?.design;
        const pages = carouselPages(body, brand, designFor(saved, body.slides.length));
        files.push({
          ...common, slot: 'carousel-pdf', group: 'final', label: 'Carousel (PDF)', stem: 'carousel', extension: 'pdf', mimeType: 'application/pdf', revisionKey: hash(pages), assetId: null,
          load: async () => {
            if (!renderCapability(this.ctx).available) throw new DriveError('RENDER_UNAVAILABLE', 'No page renderer on this machine');
            const r = await renderPages(this.ctx, pages);
            if (!r.ok) throw new DriveError('RENDER_UNAVAILABLE', 'The carousel pages could not be rendered', { retry: 'backoff' });
            return bufferSource(buildPdf(r.images));
          },
        });
      }
    }
    const images = await this.images(org, item._id);
    images.forEach((a, i) => files.push(this.stored(org, { ...common, folder: [...common.folder, { key: 'images', name: 'images' }] }, { slot: `image-${a._id}`, group: 'image', label: 'Image', stem: `image-${i + 1}`, storageKey: a.storageKey!, mimeType: a.mimeType ?? 'application/octet-stream', assetId: a._id })));
    return files;
  }

  /** Real generated images of an item. When any are approved, only those: the rest are drafts and variations. */
  private async images(org: Types.ObjectId, contentId: Types.ObjectId): Promise<ContentAsset[]> {
    const all = await ContentAssetModel.find({ organizationId: org, contentId, kind: 'IMAGE', status: 'GENERATED', placeholder: false, archivedAt: null, storageKey: { $ne: null } }).sort({ createdAt: 1, _id: 1 }).limit(30).lean<ContentAsset[]>();
    const approved = all.filter((a) => a.approvedAt);
    return approved.length ? approved : all;
  }

  private stored(org: Types.ObjectId, common: Common, file: { slot: string; group: FileGroup; label: string; stem: string; storageKey: string; mimeType: string; assetId: Types.ObjectId | null }): PlannedFile {
    const { storageKey, ...rest } = file;
    return {
      ...common,
      ...rest,
      extension: extensionFor(file.mimeType, storageKey),
      revisionKey: hash(storageKey),
      load: async () => {
        const storage = await storageFor(this.ctx, org);
        const size = await storage.size(storageKey);
        if (size === null) throw new DriveError('SOURCE_MISSING', 'The stored file is missing');
        return { size, read: (start, length) => storage.readRange(storageKey, start, length) };
      },
    };
  }

  // ── Video ──────────────────────────────────────────────────────────────

  private async videoFiles(org: Types.ObjectId, p: VideoProject, objective: PlannedFile['objective']): Promise<PlannedFile[]> {
    const index = approvedRender(p);
    const render = index === null ? null : p.renders[index]!;
    if (!render?.storageKey) return [];
    const recordKey = `video:${p._id}`;
    const common: Common = { recordKey, title: p.title, folder: [...category('Videos', p.ugc ? 'UGC' : 'Remotion'), leaf(recordKey, p.title)], objective, access: objective?.type ?? null, contentId: null, videoProjectId: p._id };
    const files = [this.stored(org, common, { slot: 'final-video', group: 'final', label: 'Final video', stem: 'final-video', storageKey: render.storageKey, mimeType: 'video/mp4', assetId: null })];
    const thumbnail = p.assets.find((a) => a.id === p.publicationPrep?.thumbnailAssetId && a.contentType.startsWith('image/'));
    if (thumbnail) files.push(this.stored(org, common, { slot: 'thumbnail', group: 'final', label: 'Thumbnail', stem: 'thumbnail', storageKey: thumbnail.storageKey, mimeType: thumbnail.contentType, assetId: null }));
    if (!p.ugc) {
      const script = p.script?.sections.length
        ? `${p.script.sections.map((s) => `[${s.section}]\n${s.voiceover}${s.onScreenText ? `\nOn screen: ${s.onScreenText}` : ''}`).join('\n\n')}${p.script.caption ? `\n\nCaption: ${p.script.caption}` : ''}\n`
        : (p.plan?.narrationScript ?? '').trim();
      if (script) files.push({ ...common, slot: 'script', group: 'source', label: 'Script', stem: 'script', extension: 'txt', mimeType: 'text/plain', revisionKey: hash(script), assetId: null, load: async () => bufferSource(Buffer.from(script, 'utf8')) });
    }
    return files;
  }

  // ── Advertising ────────────────────────────────────────────────────────

  private campaignCommon(doc: ObjectiveInstance, platform: 'Meta' | 'Google Ads', title: string): Common {
    const recordKey = `objective:${doc._id}`;
    return { recordKey, title, folder: [...category('Advertising', platform), leaf(recordKey, title)], objective: { id: doc._id, type: doc.type }, access: doc.type, contentId: null, videoProjectId: null };
  }

  /** The finished media of approved records a campaign uses: images of content, the approved render of a video. */
  private async linkedMedia(org: Types.ObjectId, common: Common, refs: Array<{ kind: string; refId: string | null; name: string }>): Promise<PlannedFile[]> {
    const ids = (kind: string) => [...new Set(refs.filter((r) => r.kind === kind && r.refId && Types.ObjectId.isValid(r.refId)).map((r) => r.refId!))].map((x) => new Types.ObjectId(x));
    const [items, projects] = await Promise.all([
      ContentItemModel.find({ organizationId: org, _id: { $in: ids('CONTENT_ITEM') }, archivedAt: null }).lean<ContentItem[]>(),
      VideoProjectModel.find({ organizationId: org, _id: { $in: ids('VIDEO_PROJECT') } }).lean<VideoProject[]>(),
    ]);
    const source = await sourceAuthorizations(org, [...items, ...projects]);
    const allowed = (id: Types.ObjectId) => source.get(String(id))?.eligible !== false;
    const files: PlannedFile[] = [];
    const done = new Set<string>();
    for (const ref of refs) {
      if (!ref.refId || done.has(ref.refId)) continue;
      done.add(ref.refId);
      const item = ref.kind === 'CONTENT_ITEM' ? items.find((x) => String(x._id) === ref.refId) : undefined;
      if (item && APPROVED.includes(item.status) && allowed(item._id)) {
        (await this.images(org, item._id)).forEach((a, i) => files.push(this.stored(org, common, { slot: `media-${a._id}`, group: 'final', label: 'Ad image', stem: `${safeName(ref.name, 'creative', 60)} image ${i + 1}`, storageKey: a.storageKey!, mimeType: a.mimeType ?? 'application/octet-stream', assetId: a._id })));
      }
      const project = ref.kind === 'VIDEO_PROJECT' ? projects.find((x) => String(x._id) === ref.refId) : undefined;
      const index = project && project.status === 'APPROVED' && allowed(project._id) ? approvedRender(project) : null;
      const key = index === null ? null : project!.renders[index]!.storageKey;
      if (key) files.push(this.stored(org, common, { slot: `media-${project!._id}`, group: 'final', label: 'Ad video', stem: `${safeName(ref.name, 'creative', 60)} video`, storageKey: key, mimeType: 'video/mp4', assetId: null }));
    }
    return files;
  }

  private async metaFiles(org: Types.ObjectId, doc: ObjectiveInstance): Promise<Plan> {
    const objectiveId = String(doc._id);
    const plan = await getMetaPlan(org, objectiveId);
    const [campaign, budget] = await Promise.all([metaApproval(org, plan, objectiveId, 'CAMPAIGN'), metaApproval(org, plan, objectiveId, 'BUDGET')]);
    if (!plan?.configuration || campaign.status !== 'APPROVED' || budget.status !== 'APPROVED') return nothing('The campaign and budget are not both approved. Finished ad files are uploaded after they are.');
    const common = this.campaignCommon(doc, 'Meta', plan.configuration.value.campaign.name || doc.title);
    const creatives = plan.creatives?.value ?? [];
    const ready = await creativeReadiness(org, creatives);
    const media = await this.linkedMedia(org, common, creatives.filter((c) => ready.find((r) => r.key === c.key)?.ready).map((c) => ({ kind: c.asset.kind, refId: c.asset.refId, name: c.name })));
    const copy = metaCopyCsv(plan, true);
    return { files: [...media, { ...common, slot: 'ad-copy', group: 'final', label: 'Ad copy (CSV)', stem: 'ad-copy', extension: 'csv', mimeType: 'text/csv', revisionKey: hash(copy), assetId: null, load: async () => bufferSource(Buffer.from(copy, 'utf8')) }], reason: null };
  }

  private async googleFiles(org: Types.ObjectId, doc: ObjectiveInstance): Promise<Plan> {
    const objectiveId = String(doc._id);
    const plan = await getGooglePlan(org, objectiveId);
    const [campaign, budget] = await Promise.all([googleApproval(org, plan, objectiveId, 'CAMPAIGN'), googleApproval(org, plan, objectiveId, 'BUDGET')]);
    if (!plan || campaign.status !== 'APPROVED' || budget.status !== 'APPROVED') return nothing('The campaign and budget are not both approved. Finished ad files are uploaded after they are.');
    const pages = plan.landing?.value ?? [];
    const common = this.campaignCommon(doc, 'Google Ads', plan.configuration?.value.campaign.name || doc.title);
    const { problems } = await linkedContent(org, pages);
    const media = problems.length ? [] : await this.linkedMedia(org, common, pages.flatMap((p) => p.content.map((c) => ({ kind: c.kind, refId: c.refId, name: p.title || p.key }))));
    if (!plan.ads?.value.length) return { files: media, reason: null };
    const ads = exportFile('ads', plan, doc.title, { campaign: campaign.status, budget: budget.status, budgetApprovedBy: budget.record?.approverName ?? null }).content;
    return { files: [...media, { ...common, slot: 'ads', group: 'final', label: 'Ads (CSV)', stem: 'ads', extension: 'csv', mimeType: 'text/csv', revisionKey: hash(ads), assetId: null, load: async () => bufferSource(Buffer.from(ads, 'utf8')) }], reason: null };
  }
}

export const plannedFileName = (file: Pick<PlannedFile, 'stem' | 'extension'>, revision: number) => fileName(file.stem, file.extension, revision);
