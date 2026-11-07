import type { Request } from 'express';
import { Types, type PipelineStage } from 'mongoose';
import {
  AUDIT_ACTIONS,
  currencyExponent,
  deriveMetrics,
  LEAD_SOURCE_TYPE_LABELS,
  MAX_SAVED_SEGMENTS,
  MIN_SEGMENT_SIZE,
  PERMISSIONS,
  rate,
  SEGMENT_FIELD_LABELS,
  segmentFlag,
  type IntegrationProvider,
  type LeadSourceType,
  type SegmentField,
} from '@mp/shared';
import type { AudienceCompareDto, AudienceExploreDto, AudienceScopeDto, MoneyDto, PlatformAudienceDto, SavedSegmentDto, SegmentMetricsDto, SegmentRowDto } from '@mp/types';
import type { SegmentCreateInput, SegmentRuleInput, SegmentUpdateInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { has, type AiActor } from '../ai/runtime/tenant';
import { ownedAccess, withAccess } from '../crm/access';
import { DealModel } from '../crm/models/deal.model';
import { CampaignModel } from '../integrations/models/ad-entities.model';
import { LeadModel } from '../leads/models/lead.model';
import { endOfDayIn, startOfDayIn } from '../leads/zoned-time';
import { aggregateTotals } from '../performance/analytics/aggregation';
import { AnalyticsService } from '../performance/analytics/analytics.service';
import { UserModel } from '../users/user.model';
import { AudienceSegmentModel, type AudienceSegment } from '../optimization/models';

const P = PERMISSIONS;
const CREDITED = ['VERIFIED', 'INFERRED', 'MANUAL'];
const creditedExpr = { $and: [{ $ne: [{ $ifNull: ['$attribution.campaignId', null] }, null] }, { $in: ['$attribution.confidence', CREDITED] }, { $ne: ['$attribution.status', 'PARTIAL'] }] };

/**
 * The only lead fields segments can use, mapped to stored paths. No free-form fields, no
 * operators other than in / not in, no regular expressions — values are matched exactly.
 */
const FIELD_PATH: Record<SegmentField, string> = {
  source_type: 'source.type',
  channel: 'attribution.channel',
  provider: 'attribution.provider',
  campaign: 'attribution.campaignId',
  utm_source: 'utm.source',
  utm_medium: 'utm.medium',
  utm_campaign: 'utm.campaign',
  country: 'contact.country',
  lead_status: 'status',
  consent: 'consent.marketing',
  form: 'source.formName',
};
const groupExpr = (field: SegmentField) => (field === 'campaign' ? { $cond: [creditedExpr, '$attribution.campaignId', null] } : { $ifNull: [`$${FIELD_PATH[field]}`, null] });

const humanize = (v: string) => v.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const moneyOf = (minor: number, currency: string): MoneyDto => ({ minor, currency, value: (minor / 10 ** currencyExponent(currency)).toFixed(currencyExponent(currency)) });

/** Mongo filter for segment rules (AND of rules). Campaign rules apply only to credited attribution. */
export function rulesMatch(rules: SegmentRuleInput[]): Record<string, unknown>[] {
  return rules.map((r) => {
    if (r.field === 'campaign') {
      const ids = r.values.map((v) => new Types.ObjectId(v));
      return r.op === 'in'
        ? { 'attribution.campaignId': { $in: ids }, 'attribution.confidence': { $in: CREDITED }, 'attribution.status': { $ne: 'PARTIAL' } }
        : { $or: [{ 'attribution.campaignId': { $nin: ids } }, { 'attribution.confidence': { $nin: CREDITED } }, { 'attribution.status': 'PARTIAL' }] };
    }
    const values = r.values.map((v) => (v === '(not set)' ? null : v));
    return { [FIELD_PATH[r.field]]: r.op === 'in' ? { $in: values } : { $nin: values } };
  });
}

export function describeRules(rules: SegmentRuleInput[]): string {
  return rules.map((r) => `${SEGMENT_FIELD_LABELS[r.field]} ${r.op === 'in' ? 'is' : 'is not'} ${r.values.join(' or ')}`).join(' AND ');
}

interface GroupRow {
  key: string | null;
  size: number;
  qualified: number;
  unqualified: number;
  converted: number;
  consent: number;
  possibleDup: number;
  days: number[];
  dealIds: Types.ObjectId[];
}

/**
 * Audience intelligence (M8): aggregate segments of CRM leads and platform-reported audience
 * breakdowns. Members see segments only over the leads they may access; segments below the
 * minimum size are suppressed; erased and test leads are excluded; no individual is listed.
 */
export class AudiencesService {
  constructor(private readonly ctx: AppContext) {}

  private assertLeads(actor: AiActor) {
    if (!has(actor.tenant, P.LEADS_READ)) throw Errors.forbidden('Audience segments are built from leads; you do not have access to leads');
  }

  private baseMatch(actor: AiActor, q: { from: string; to: string; consentedOnly: boolean }) {
    const tz = actor.tenant.organization.timezone || 'UTC';
    return withAccess(
      {
        organizationId: actor.tenant.organizationId,
        receivedAt: { $gte: startOfDayIn(q.from, tz), $lte: endOfDayIn(q.to, tz) },
        'duplicate.status': { $ne: 'MERGED' },
        isTest: { $ne: true },
        erasedAt: null,
        ...(q.consentedOnly && { 'consent.marketing': 'GRANTED' }),
      },
      ownedAccess(actor.viewer),
    );
  }

  private async groups(match: Record<string, unknown>, key: unknown): Promise<GroupRow[]> {
    const pipeline: PipelineStage[] = [
      { $match: match },
      {
        $group: {
          _id: key,
          size: { $sum: 1 },
          qualified: { $sum: { $cond: [{ $or: [{ $in: ['$status', ['QUALIFIED', 'CONVERTED']] }, { $ne: [{ $ifNull: ['$conversion', null] }, null] }] }, 1, 0] } },
          unqualified: { $sum: { $cond: [{ $eq: ['$status', 'UNQUALIFIED'] }, 1, 0] } },
          converted: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$conversion', null] }, null] }, 1, 0] } },
          consent: { $sum: { $cond: [{ $eq: ['$consent.marketing', 'GRANTED'] }, 1, 0] } },
          possibleDup: { $sum: { $cond: [{ $eq: ['$duplicate.status', 'POSSIBLE'] }, 1, 0] } },
          days: { $push: { $cond: [{ $ne: [{ $ifNull: ['$conversion.convertedAt', null] }, null] }, { $divide: [{ $subtract: ['$conversion.convertedAt', '$receivedAt'] }, 86_400_000] }, '$$REMOVE'] } },
          dealIds: { $push: { $ifNull: ['$conversion.dealId', '$$REMOVE'] } },
        },
      },
      { $sort: { size: -1 } },
    ];
    const rows = await LeadModel.aggregate<Omit<GroupRow, 'key'> & { _id: unknown }>(pipeline);
    return rows.map((r) => ({ ...r, key: r._id === null || r._id === undefined ? null : String(r._id) }));
  }

  /** Won deals (any close date) created from the segment's converted leads, within record access. */
  private async wonByDeal(actor: AiActor, dealIds: Types.ObjectId[]) {
    if (!dealIds.length || !has(actor.tenant, P.DEALS_READ)) return new Map<string, { currency: string; minor: number | null }>();
    const deals = await DealModel.find(withAccess({ organizationId: actor.tenant.organizationId, _id: { $in: dealIds }, status: 'WON', archivedAt: null }, ownedAccess(actor.viewer)), { currency: 1, amountMinor: 1 }).lean();
    return new Map(deals.map((d) => [String(d._id), { currency: d.currency, minor: d.amountMinor }]));
  }

  private metrics(g: Pick<GroupRow, 'size' | 'qualified' | 'unqualified' | 'converted' | 'consent' | 'possibleDup' | 'days' | 'dealIds'>, total: number, won: Map<string, { currency: string; minor: number | null }>, dealsVisible: boolean): SegmentMetricsDto {
    if (g.size > 0 && g.size < MIN_SEGMENT_SIZE) {
      return { size: null, suppressed: true, shareOfLeads: null, qualifiedRate: null, unqualifiedRate: null, conversionRate: null, consentGrantedRate: null, possibleDuplicateRate: null, medianDaysToConvert: null, wonDeals: null, wonRevenue: [] };
    }
    const sorted = [...g.days].sort((a, b) => a - b);
    const median = sorted.length ? Math.round((sorted.length % 2 ? sorted[(sorted.length - 1) / 2]! : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2) * 10) / 10 : null;
    const revenue = new Map<string, number>();
    let wonDeals = 0;
    for (const id of g.dealIds) {
      const d = won.get(String(id));
      if (!d) continue;
      wonDeals += 1;
      if (d.minor !== null) revenue.set(d.currency, (revenue.get(d.currency) ?? 0) + d.minor);
    }
    return {
      size: g.size,
      suppressed: false,
      shareOfLeads: rate(g.size, total),
      qualifiedRate: rate(g.qualified, g.size),
      unqualifiedRate: rate(g.unqualified, g.size),
      conversionRate: rate(g.converted, g.size),
      consentGrantedRate: rate(g.consent, g.size),
      possibleDuplicateRate: rate(g.possibleDup, g.size),
      medianDaysToConvert: median,
      wonDeals: dealsVisible ? wonDeals : null,
      wonRevenue: dealsVisible ? [...revenue.entries()].map(([c, m]) => moneyOf(m, c)) : [],
    };
  }

  private segmentRow(key: string, label: string, value: string | null, g: GroupRow, totals: GroupRow, won: Map<string, { currency: string; minor: number | null }>, dealsVisible: boolean): SegmentRowDto {
    const m = this.metrics(g, totals.size, won, dealsVisible);
    if (m.suppressed) return { key, label, value, metrics: m, qualifiedIndex: null, flag: null, significance: null, evidence: null };
    const f = segmentFlag({ size: g.size, qualified: g.qualified, restSize: totals.size - g.size, restQualified: totals.qualified - g.qualified });
    const evidence = f.flag
      ? `${m.qualifiedRate}% qualified vs ${rate(totals.qualified - g.qualified, totals.size - g.size)}% for all other leads (${g.size} vs ${totals.size - g.size} leads; ${f.test!.pValue < 0.001 ? 'p < 0.001' : `p = ${f.test!.pValue}`}).`
      : null;
    return { key, label, value, metrics: m, qualifiedIndex: f.index, flag: f.flag, significance: f.test, evidence };
  }

  private sum(rows: GroupRow[]): GroupRow {
    return rows.reduce<GroupRow>((a, r) => ({ key: null, size: a.size + r.size, qualified: a.qualified + r.qualified, unqualified: a.unqualified + r.unqualified, converted: a.converted + r.converted, consent: a.consent + r.consent, possibleDup: a.possibleDup + r.possibleDup, days: a.days.concat(r.days), dealIds: a.dealIds.concat(r.dealIds) }), { key: null, size: 0, qualified: 0, unqualified: 0, converted: 0, consent: 0, possibleDup: 0, days: [], dealIds: [] });
  }

  private async scope(actor: AiActor, q: { from: string; to: string; consentedOnly: boolean }, definition: string): Promise<AudienceScopeDto> {
    const latest = await LeadModel.findOne(this.baseMatch(actor, q), { receivedAt: 1 }).sort({ receivedAt: -1 }).lean();
    const limitations = [
      `Segments with fewer than ${MIN_SEGMENT_SIZE} leads are suppressed so individuals cannot be singled out.`,
      'Qualified = lead status Qualified or Converted (or converted into a contact). Won deals are deals created from the segment’s converted leads, whatever their close date.',
      'Flags (high-performing / underperforming) need at least 20 leads, a qualified-rate index of ≥ 1.2 or ≤ 0.8 against all other leads, and p < 0.05. Correlation is not causation.',
      'Erased (anonymized) and test leads and merged duplicates are excluded. No sensitive characteristics are used or inferred; segments are never sent to ad platforms.',
    ];
    if (!actor.viewer.all) limitations.push('Only leads you own or that were shared with you are included.');
    if (!has(actor.tenant, P.DEALS_READ)) limitations.push('Won deals and revenue are not shown: you do not have access to deals.');
    return {
      crmScope: actor.viewer.all ? 'ORG' : 'OWN',
      consentedOnly: q.consentedOnly,
      range: { from: q.from, to: q.to },
      computedAt: new Date().toISOString(),
      latestLeadAt: latest?.receivedAt ? new Date(latest.receivedAt).toISOString() : null,
      definition,
      limitations,
    };
  }

  private async labels(actor: AiActor, field: SegmentField, keys: Array<string | null>): Promise<Map<string | null, string>> {
    const out = new Map<string | null, string>([[null, field === 'campaign' ? '(no campaign evidence)' : '(not set)']]);
    if (field === 'campaign') {
      const ids = keys.filter((k): k is string => Boolean(k) && Types.ObjectId.isValid(k!));
      const names = has(actor.tenant, P.CAMPAIGNS_READ) && ids.length ? await CampaignModel.find({ organizationId: actor.tenant.organizationId, _id: { $in: ids } }, { name: 1 }).lean() : [];
      for (const id of ids) out.set(id, names.find((c) => String(c._id) === id)?.name ?? `Campaign …${id.slice(-6)}`);
    }
    for (const k of keys) {
      if (!k || out.has(k)) continue;
      if (field === 'source_type') out.set(k, LEAD_SOURCE_TYPE_LABELS[k as LeadSourceType] ?? k);
      else if (field === 'provider') out.set(k, k === 'GOOGLE_ADS' ? 'Google Ads' : k === 'META_ADS' ? 'Meta Ads' : k);
      else if (['channel', 'lead_status', 'consent'].includes(field)) out.set(k, humanize(k));
      else out.set(k, k);
    }
    return out;
  }

  async explore(actor: AiActor, q: { from: string; to: string; consentedOnly: boolean; dimension: SegmentField }): Promise<AudienceExploreDto> {
    this.assertLeads(actor);
    if (q.dimension === 'campaign' && !has(actor.tenant, P.CAMPAIGNS_READ)) throw Errors.forbidden('Campaign segments require access to campaign data');
    const match = this.baseMatch(actor, q);
    const rows = await this.groups(match, groupExpr(q.dimension));
    const totals = this.sum(rows);
    // Values below the minimum size are folded into "Other" rather than listed one by one.
    const large = rows.filter((r) => r.size >= MIN_SEGMENT_SIZE);
    const top = large.slice(0, 25);
    const other = [...large.slice(25), ...rows.filter((r) => r.size < MIN_SEGMENT_SIZE)];
    // Complementary suppression: a small "Other" (1–4 leads) could be derived as the total minus
    // the visible segments, so the smallest visible segment is suppressed as well.
    const otherSize = this.sum(other).size;
    const complementary = otherSize > 0 && otherSize < MIN_SEGMENT_SIZE ? (top.at(-1) ?? null) : null;
    const dealsVisible = has(actor.tenant, P.DEALS_READ);
    const won = await this.wonByDeal(actor, totals.dealIds);
    const labels = await this.labels(actor, q.dimension, top.map((r) => r.key));
    const segments = top.map((r) => {
      const row = this.segmentRow(`dim:${q.dimension}:${r.key ?? '(not set)'}`, labels.get(r.key) ?? String(r.key), r.key, r === complementary ? { ...r, size: 1 } : r, totals, won, dealsVisible);
      return r === complementary ? { ...row, evidence: 'Suppressed together with a small group (complementary suppression), so neither can be derived from the totals.' } : row;
    });
    if (other.length) segments.push(this.segmentRow(`dim:${q.dimension}:__other__`, `Other (${other.length} values)`, null, this.sum(other), totals, won, dealsVisible));
    return {
      ...(await this.scope(actor, q, `Leads received ${q.from} – ${q.to}${q.consentedOnly ? ' with marketing consent' : ''}, grouped by ${SEGMENT_FIELD_LABELS[q.dimension].toLowerCase()}.`)),
      dimension: q.dimension,
      baseline: this.metrics(totals, totals.size, won, dealsVisible),
      segments,
    };
  }

  private async savedOrThrow(actor: AiActor, id: string) {
    const seg = await AudienceSegmentModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null }).lean<AudienceSegment>();
    if (!seg) throw Errors.notFound('Segment');
    return seg;
  }

  /** Metrics for one rule set compared with all other leads in scope. */
  private async ruleSegment(actor: AiActor, q: { from: string; to: string; consentedOnly: boolean }, rules: SegmentRuleInput[], key: string, label: string): Promise<{ row: SegmentRowDto; totals: GroupRow }> {
    const base = this.baseMatch(actor, q);
    const [totalsRows, segRows] = await Promise.all([this.groups(base, null), this.groups({ ...base, $and: [...((base.$and as unknown[]) ?? []), ...rulesMatch(rules)] }, null)]);
    const totals = totalsRows[0] ?? this.sum([]);
    const seg = segRows[0] ?? this.sum([]);
    const won = await this.wonByDeal(actor, totals.dealIds);
    const rest = totals.size - seg.size;
    if (rest > 0 && rest < MIN_SEGMENT_SIZE && seg.size > 0) {
      // Complementary suppression: the segment's metrics minus the total would describe 1–4 leads.
      const row = this.segmentRow(key, label, null, { ...seg, size: 1 }, totals, won, has(actor.tenant, P.DEALS_READ));
      return { row: { ...row, evidence: 'Suppressed: all other leads in scope number fewer than 5, so these figures would reveal them.' }, totals };
    }
    return { row: this.segmentRow(key, label, null, seg, totals, won, has(actor.tenant, P.DEALS_READ)), totals };
  }

  async segmentMetrics(actor: AiActor, id: string, q: { from: string; to: string; consentedOnly: boolean }) {
    this.assertLeads(actor);
    const seg = await this.savedOrThrow(actor, id);
    const { row, totals } = await this.ruleSegment(actor, q, seg.rules, `seg:${id}`, seg.name);
    const won = await this.wonByDeal(actor, totals.dealIds);
    return { ...(await this.scope(actor, q, describeRules(seg.rules))), baseline: this.metrics(totals, totals.size, won, has(actor.tenant, P.DEALS_READ)), segment: row };
  }

  async compare(actor: AiActor, q: { from: string; to: string; consentedOnly: boolean; refs: string[] }): Promise<AudienceCompareDto> {
    this.assertLeads(actor);
    const segments: AudienceCompareDto['segments'] = [];
    let totals: GroupRow | null = null;
    for (const ref of q.refs) {
      let rules: SegmentRuleInput[];
      let label: string;
      if (ref.startsWith('seg:')) {
        const seg = await this.savedOrThrow(actor, ref.slice(4));
        rules = seg.rules;
        label = seg.name;
      } else {
        const [, field, ...rest] = ref.split(':');
        const value = rest.join(':');
        if (!(field! in FIELD_PATH)) throw Errors.badRequest(`Unknown segment field: ${field}`);
        if (field === 'campaign' && (!Types.ObjectId.isValid(value) || !has(actor.tenant, P.CAMPAIGNS_READ))) throw Errors.badRequest('Invalid campaign segment');
        rules = [{ field: field as SegmentField, op: 'in', values: [value] }];
        label = `${SEGMENT_FIELD_LABELS[field as SegmentField]}: ${(await this.labels(actor, field as SegmentField, [value])).get(value) ?? value}`;
      }
      const r = await this.ruleSegment(actor, q, rules, ref, label);
      totals = r.totals;
      segments.push({ ...r.row, ref });
    }
    const won = await this.wonByDeal(actor, totals?.dealIds ?? []);
    return { ...(await this.scope(actor, q, 'Each segment is compared with all other leads in the same range and scope.')), baseline: this.metrics(totals ?? this.sum([]), totals?.size ?? 0, won, has(actor.tenant, P.DEALS_READ)), segments };
  }

  // ── Saved segments ─────────────────────────────────────────────────────

  private async dto(seg: AudienceSegment): Promise<SavedSegmentDto> {
    const user = seg.createdBy ? await UserModel.findById(seg.createdBy, { name: 1 }).lean() : null;
    return { id: String(seg._id), name: seg.name, description: seg.description, rules: seg.rules, definition: describeRules(seg.rules), createdBy: seg.createdBy ? { id: String(seg.createdBy), name: user?.name ?? 'Former member' } : null, createdAt: seg.createdAt.toISOString(), updatedAt: seg.updatedAt.toISOString(), version: seg.version };
  }

  async listSaved(actor: AiActor) {
    const items = await AudienceSegmentModel.find({ organizationId: actor.tenant.organizationId, archivedAt: null }).sort({ createdAt: -1 }).limit(MAX_SAVED_SEGMENTS).lean<AudienceSegment[]>();
    return Promise.all(items.map((s) => this.dto(s)));
  }

  private assertRules(actor: AiActor, rules: SegmentRuleInput[]) {
    if (rules.some((r) => r.field === 'campaign') && !has(actor.tenant, P.CAMPAIGNS_READ)) throw Errors.forbidden('Campaign rules require access to campaign data');
  }

  async create(req: Request, actor: AiActor, input: SegmentCreateInput) {
    this.assertRules(actor, input.rules);
    const count = await AudienceSegmentModel.countDocuments({ organizationId: actor.tenant.organizationId, archivedAt: null });
    if (count >= MAX_SAVED_SEGMENTS) throw new AppError(409, 'CONFLICT', `At most ${MAX_SAVED_SEGMENTS} saved segments are allowed. Delete one first.`);
    const [seg] = await AudienceSegmentModel.create([{ organizationId: actor.tenant.organizationId, name: input.name, description: input.description ?? null, rules: input.rules, createdBy: actor.userId }]);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AUDIENCE_SEGMENT_CREATE, resourceType: 'AudienceSegment', resourceId: seg!._id, metadata: { fields: input.rules.map((r) => r.field) } });
    return this.dto(seg!.toObject());
  }

  async update(req: Request, actor: AiActor, id: string, input: SegmentUpdateInput) {
    if (input.rules) this.assertRules(actor, input.rules);
    await this.savedOrThrow(actor, id);
    const { version, ...fields } = input;
    const seg = await AudienceSegmentModel.findOneAndUpdate({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, archivedAt: null, version }, { $set: fields, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<AudienceSegment>();
    if (!seg) throw Errors.conflict('The segment was changed by someone else. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AUDIENCE_SEGMENT_UPDATE, resourceType: 'AudienceSegment', resourceId: seg._id, metadata: { changed: Object.keys(fields) } });
    return this.dto(seg);
  }

  async remove(req: Request, actor: AiActor, id: string) {
    const seg = await this.savedOrThrow(actor, id);
    await AudienceSegmentModel.updateOne({ _id: seg._id, organizationId: actor.tenant.organizationId }, { $set: { archivedAt: new Date() }, $inc: { version: 1 } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AUDIENCE_SEGMENT_DELETE, resourceType: 'AudienceSegment', resourceId: seg._id });
  }

  // ── Platform audiences ─────────────────────────────────────────────────

  async platform(actor: AiActor, q: { from: string; to: string; provider?: IntegrationProvider | undefined }): Promise<PlatformAudienceDto> {
    if (!has(actor.tenant, P.CAMPAIGNS_READ)) throw Errors.forbidden('Platform audiences require access to campaign data');
    const rows = await aggregateTotals<{ provider: IntegrationProvider; type: string; value: string; currency: string }>({
      match: { organizationId: actor.tenant.organizationId, level: 'CAMPAIGN', breakdownType: { $ne: null }, date: { $gte: q.from, $lte: q.to }, ...(q.provider && { provider: q.provider }) },
      groupBy: { provider: '$provider', type: '$breakdownType', value: '$breakdownValue', currency: '$currency' },
      sort: { spendMicros: -1 },
    });
    const groupTotals = new Map<string, { spend: number; conv: number }>();
    for (const r of rows) {
      const k = `${r.key.provider}|${r.key.type}|${r.key.currency}`;
      const g = groupTotals.get(k) ?? { spend: 0, conv: 0 };
      g.spend += r.totals.spendMicros;
      g.conv += r.totals.leads ?? r.totals.conversions;
      groupTotals.set(k, g);
    }
    const ds = await new AnalyticsService(this.ctx).dataState(actor.tenant, { preset: 'custom', from: q.from, to: q.to, compare: false, providers: q.provider ? [q.provider] : undefined }, q);
    return {
      range: { from: q.from, to: q.to },
      rows: rows.map((r) => {
        const g = groupTotals.get(`${r.key.provider}|${r.key.type}|${r.key.currency}`)!;
        const d = deriveMetrics(r.totals);
        const results = r.totals.leads ?? r.totals.conversions;
        const shareOfSpend = g.spend > 0 ? Math.round((r.totals.spendMicros / g.spend) * 1000) / 10 : null;
        const shareOfConversions = g.conv > 0 ? Math.round((results / g.conv) * 1000) / 10 : null;
        return {
          provider: r.key.provider,
          breakdownType: r.key.type,
          value: r.key.value,
          currency: r.key.currency,
          spendMicros: r.totals.spendMicros,
          impressions: r.totals.impressions,
          clicks: r.totals.clicks,
          conversions: r.totals.conversions,
          leads: r.totals.leads,
          shareOfSpend,
          shareOfConversions,
          ctr: d.ctr,
          cplMicros: d.cplMicros,
          efficiencyIndex: shareOfSpend && shareOfConversions !== null ? Math.round((shareOfConversions / shareOfSpend) * 100) / 100 : null,
        };
      }),
      notes: [
        'Platform-reported aggregates from Google Ads and Meta breakdown reports. They describe ad delivery, not individual people, and are not linked to CRM records.',
        'Age and gender ranges are those Meta reports in aggregated form; the platform does not infer any personal characteristic.',
        'Shares are calculated within each platform, breakdown and currency. Efficiency index = share of results ÷ share of spend (1.0 = proportional); results are leads where tracked, otherwise conversions.',
        'Audiences are not created or changed on the ad platforms.',
      ],
      dataFreshness: ds.latestSuccessfulSyncAt,
    };
  }
}
