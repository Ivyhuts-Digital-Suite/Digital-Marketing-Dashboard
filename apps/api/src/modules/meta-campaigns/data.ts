import { Types } from 'mongoose';
import { isDay, META_LIMITS, type CreativeReadiness, type MetaCreative, type MetaHistory } from '@mp/shared';
import type { ContentStatus } from '@mp/shared';
import { ContentAssetModel, ContentItemModel, type ContentItem } from '../content-studio/models';
import { sourceAuthorizations } from '../objectives/content-eligibility';
import { PerformanceMetricModel } from '../performance/models/performance-metric.model';
import { VideoProjectModel, type VideoProject } from '../video/models';

const APPROVED_CONTENT: ContentStatus[] = ['APPROVED', 'SCHEDULED', 'PUBLISHED'];

/**
 * The organization's own synchronized Meta performance for the last months, per currency, from campaign-level rows only.
 * Nothing is estimated: these are sums of stored daily figures.
 */
export async function metaHistory(org: Types.ObjectId, today: string): Promise<MetaHistory[]> {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - META_LIMITS.historyDays * 86_400_000).toISOString().slice(0, 10);
  const rows = await PerformanceMetricModel.aggregate<{ _id: string; days: string[]; spend: number; impressions: number; clicks: number; leads: number | null; from: string; to: string }>([
    { $match: { organizationId: org, provider: 'META_ADS', level: 'CAMPAIGN', breakdownType: null, date: { $gte: from, $lte: today } } },
    { $group: { _id: '$currency', days: { $addToSet: '$date' }, spend: { $sum: '$metrics.spendMicros' }, impressions: { $sum: '$metrics.impressions' }, clicks: { $sum: '$metrics.clicks' }, leads: { $sum: '$metrics.leads' }, from: { $min: '$date' }, to: { $max: '$date' } } },
  ]);
  return rows.map((r) => ({ currency: r._id, days: r.days.length, spendMinor: Math.round(r.spend / 10_000), impressions: r.impressions, clicks: r.clicks, leads: r.leads ?? 0, from: isDay(r.from) ? r.from : from, to: isDay(r.to) ? r.to : today }));
}

/**
 * What the linked assets contain right now, for the campaign approval's fingerprint: a new render, edited content, other
 * images or a withdrawn approval changes it. Moving approved content to scheduled or published does not.
 */
export async function assetFingerprint(org: Types.ObjectId, creatives: MetaCreative[]) {
  const ids = (kind: string) => creatives.filter((c) => c.asset.kind === kind && c.asset.refId && Types.ObjectId.isValid(c.asset.refId)).map((c) => new Types.ObjectId(c.asset.refId!));
  const itemIds = ids('CONTENT_ITEM');
  const projectIds = ids('VIDEO_PROJECT');
  const [items, images, projects] = await Promise.all([
    itemIds.length ? ContentItemModel.find({ organizationId: org, _id: { $in: itemIds } }, { title: 1, status: 1, body: 1, archivedAt: 1, objectiveLink: 1 }).sort({ _id: 1 }).lean<ContentItem[]>() : [],
    itemIds.length ? ContentAssetModel.find({ organizationId: org, contentId: { $in: itemIds }, kind: 'IMAGE', status: 'GENERATED', placeholder: false, archivedAt: null }, { contentId: 1 }).sort({ _id: 1 }).lean<Array<{ _id: Types.ObjectId; contentId: Types.ObjectId }>>() : [],
    projectIds.length ? VideoProjectModel.find({ organizationId: org, _id: { $in: projectIds } }, { title: 1, status: 1, renders: 1, objectiveLink: 1 }).sort({ _id: 1 }).lean<VideoProject[]>() : [],
  ]);
  const source = await sourceAuthorizations(org, [...items, ...projects]);
  const allowed = (id: Types.ObjectId) => source.get(String(id))?.eligible !== false;
  return {
    content: items.map((i) => ({ id: String(i._id), usable: APPROVED_CONTENT.includes(i.status) && !i.archivedAt && allowed(i._id), title: i.title, body: JSON.parse(JSON.stringify(i.body ?? null)) as unknown, images: images.filter((x) => String(x.contentId) === String(i._id)).map((x) => String(x._id)) })),
    videos: projects.map((p) => ({ id: String(p._id), usable: p.status === 'APPROVED' && allowed(p._id), renders: p.renders.filter((r) => r.status === 'SUCCEEDED').map((r) => `${r.storageKey ?? ''}@${r.finishedAt ? new Date(r.finishedAt).toISOString() : ''}`) })),
  };
}

/**
 * Whether each creative's asset really exists, belongs to this organization, is approved and is the right kind. A creative
 * is never ready because someone says so: an image needs a generated (not placeholder) image on approved content, a video
 * needs an approved video project with a successful render.
 */
export async function creativeReadiness(org: Types.ObjectId, creatives: MetaCreative[]): Promise<CreativeReadiness[]> {
  const ids = (kind: string) => creatives.filter((c) => c.asset.kind === kind && c.asset.refId && Types.ObjectId.isValid(c.asset.refId)).map((c) => new Types.ObjectId(c.asset.refId!));
  const [items, projects] = await Promise.all([
    ContentItemModel.find({ organizationId: org, _id: { $in: ids('CONTENT_ITEM') }, archivedAt: null }, { title: 1, status: 1, platform: 1, format: 1, objectiveLink: 1 }).lean<ContentItem[]>(),
    VideoProjectModel.find({ organizationId: org, _id: { $in: ids('VIDEO_PROJECT') } }, { title: 1, status: 1, renders: 1, ugc: 1, objectiveLink: 1 }).lean<VideoProject[]>(),
  ]);
  const images = await ContentAssetModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { organizationId: org, contentId: { $in: items.map((i) => i._id) }, kind: 'IMAGE', status: 'GENERATED', placeholder: false, archivedAt: null } }, { $group: { _id: '$contentId', n: { $sum: 1 } } }]);
  const imageCount = new Map(images.map((i) => [String(i._id), i.n]));
  const source = await sourceAuthorizations(org, [...items, ...projects]);
  return creatives.map((c) => {
    const no = (reason: string): CreativeReadiness => ({ key: c.key, ready: false, reason });
    const yes = (reason: string): CreativeReadiness => ({ key: c.key, ready: true, reason });
    if (c.asset.kind === 'NONE' || !c.asset.refId) return no('No asset is linked. Link an approved asset, or create one in Content Studio or a video objective.');
    const wantsVideo = c.type === 'VIDEO' || c.type === 'UGC_VIDEO' || c.type === 'REMOTION_VIDEO';
    const wantsImage = c.type === 'IMAGE' || c.type === 'CAROUSEL';
    if (c.asset.kind === 'VIDEO_PROJECT') {
      const p = projects.find((x) => String(x._id) === c.asset.refId);
      if (!p) return no('The linked video was not found.');
      if (wantsImage) return no('This creative needs images, but a video is linked.');
      if (c.type === 'UGC_VIDEO' && !p.ugc) return no('A UGC video is needed; the linked video is not a UGC video.');
      if (c.type === 'REMOTION_VIDEO' && p.ugc) return no('A Remotion video is needed; the linked video is a UGC video.');
      if (!p.renders.some((r) => r.status === 'SUCCEEDED')) return no(`“${p.title}” has no successful render, so there is no video file.`);
      if (p.status !== 'APPROVED') return no(`“${p.title}” is not approved yet.`);
      const from = source.get(String(p._id));
      if (from && !from.eligible) return no(from.reason!);
      return yes(`“${p.title}” is approved and rendered.`);
    }
    const item = items.find((x) => String(x._id) === c.asset.refId);
    if (!item) return no('The linked content was not found.');
    if (wantsVideo) return no('This creative needs a video, but written content is linked.');
    if (!APPROVED_CONTENT.includes(item.status)) return no(`“${item.title}” is not approved yet.`);
    const from = source.get(String(item._id));
    if (from && !from.eligible) return no(from.reason!);
    const n = imageCount.get(String(item._id)) ?? 0;
    if (!n) return no(`“${item.title}” has no generated image file. Text or a prompt alone is not an ad creative.`);
    if (c.type === 'CAROUSEL' && n < 2) return no(`A carousel needs at least 2 images; “${item.title}” has ${n}.`);
    return yes(`“${item.title}” is approved with ${n} image${n === 1 ? '' : 's'}.`);
  });
}

/** Approved assets a creative can link to (existing records; nothing is copied). */
export async function availableAssets(org: Types.ObjectId) {
  const items = await ContentItemModel.find({ organizationId: org, archivedAt: null, status: { $in: APPROVED_CONTENT } }, { title: 1, status: 1, platform: 1, format: 1, objectiveLink: 1 }).sort({ updatedAt: -1 }).limit(60).lean<ContentItem[]>();
  const images = await ContentAssetModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { organizationId: org, contentId: { $in: items.map((i) => i._id) }, kind: 'IMAGE', status: 'GENERATED', placeholder: false, archivedAt: null } }, { $group: { _id: '$contentId', n: { $sum: 1 } } }]);
  const count = new Map(images.map((i) => [String(i._id), i.n]));
  const projects = await VideoProjectModel.find({ organizationId: org, status: 'APPROVED', 'renders.status': 'SUCCEEDED' }, { title: 1, status: 1, ugc: 1, objectiveLink: 1 }).sort({ updatedAt: -1 }).limit(60).lean<VideoProject[]>();
  const source = await sourceAuthorizations(org, [...items, ...projects]);
  const allowed = (r: { _id: Types.ObjectId }) => source.get(String(r._id))?.eligible !== false;
  return {
    content: items.filter(allowed).map((i) => ({ id: String(i._id), title: i.title, status: i.status, platform: i.platform, format: i.format, images: count.get(String(i._id)) ?? 0 })),
    videos: projects.filter(allowed).map((p) => ({ id: String(p._id), title: p.title, kind: p.ugc ? ('UGC' as const) : ('REMOTION' as const) })),
    // Approved in a studio, but not selectable: the reason is shown instead of leaving it silently missing.
    blocked: [...source].filter(([, s]) => !s.eligible).map(([id, s]) => ({ id, reason: s.reason!, objective: s.objective })),
  };
}
