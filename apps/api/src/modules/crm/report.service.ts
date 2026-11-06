import { Types } from 'mongoose';
import { daysBetween, periodOf, periodsBetween, todayIn, winRate } from '@mp/shared';
import type { AttributionRevenueDto, CrmOverviewDto, ForecastDto, PerformanceDto, PipelineReportDto } from '@mp/types';
import type { TenantContext } from '../../middleware/organization-context';
import { CampaignModel } from '../integrations/models/ad-entities.model';
import { LeadModel, type Lead } from '../leads/models/lead.model';
import { endOfDayIn, startOfDayIn } from '../leads/zoned-time';
import { ownedAccess, withAccess, type CrmViewer } from './access';
import { CrmActivityService } from './activity.service';
import { moneyOf } from './dto';
import { CrmActivityModel, type CrmActivity } from './models/activity.model';
import { CompanyModel } from './models/company.model';
import { ContactModel } from './models/contact.model';
import { DealModel, type Deal } from './models/deal.model';
import { PipelineModel, type Pipeline } from './models/pipeline.model';
import { MeetingModel, TaskModel, type Meeting, type Task } from './models/work.models';
import { RefResolver } from './references';
import type { WorkService } from './work.service';

type Filter = { pipelineId?: string | undefined; ownerId?: string | undefined; companyId?: string | undefined; currency?: string | undefined };
type Evidence = AttributionRevenueDto['byEvidence'][number]['evidence'];

/** Per-deal weighted amount, half-up, in integer minor units (matches `weightedMinor`). */
const WEIGHTED = { $floor: { $divide: [{ $add: [{ $multiply: [{ $ifNull: ['$amountMinor', 0] }, '$probability'] }, 50] }, 100] } };
const AMOUNT = { $ifNull: ['$amountMinor', 0] };

/**
 * Sales reports. Every figure is computed from CRM deals only (never from platform-reported
 * conversions), stays separated by currency, and respects record-level access: members without
 * org-wide access see reports over the deals they own or that are shared with them.
 */
export class CrmReportService {
  private readonly activity = new CrmActivityService();

  private dealMatch(tenant: TenantContext, viewer: CrmViewer, f: Filter, extra: Record<string, unknown> = {}) {
    const match: Record<string, unknown> = { organizationId: tenant.organizationId, archivedAt: null, ...extra };
    if (f.pipelineId) match.pipelineId = new Types.ObjectId(f.pipelineId);
    if (f.ownerId) match.ownerId = new Types.ObjectId(f.ownerId);
    if (f.companyId) match.companyId = new Types.ObjectId(f.companyId);
    if (f.currency) match.currency = f.currency;
    return withAccess(match, ownedAccess(viewer));
  }

  async pipeline(tenant: TenantContext, viewer: CrmViewer, f: Filter): Promise<PipelineReportDto> {
    const match = this.dealMatch(tenant, viewer, f, { status: 'OPEN' });
    const [rows, unvalued, pipelines] = await Promise.all([
      DealModel.aggregate<{ _id: { c: string; p: Types.ObjectId; s: Types.ObjectId; m: string | null }; count: number; amount: number; weighted: number }>([
        { $match: { ...match, amountMinor: { $ne: null } } },
        { $group: { _id: { c: '$currency', p: '$pipelineId', s: '$stageId', m: { $substrBytes: [{ $ifNull: ['$expectedCloseDate', ''] }, 0, 7] } }, count: { $sum: 1 }, amount: { $sum: AMOUNT }, weighted: { $sum: WEIGHTED } } },
      ]),
      DealModel.countDocuments({ ...match, amountMinor: null }),
      PipelineModel.find({ organizationId: tenant.organizationId }).lean<Pipeline[]>(),
    ]);
    const stageOf = (p: Types.ObjectId, s: Types.ObjectId) => {
      const pipe = pipelines.find((x) => x._id.equals(p));
      return { pipeline: pipe?.name ?? 'Pipeline', stage: pipe?.stages.find((x) => x._id.equals(s)), order: pipe?.stages.find((x) => x._id.equals(s))?.order ?? 0 };
    };
    const currencies = [...new Set(rows.map((r) => r._id.c))].sort();
    return {
      unvaluedOpenDeals: unvalued,
      currencies: currencies.map((currency) => {
        const mine = rows.filter((r) => r._id.c === currency);
        const sum = (list: typeof mine, k: 'count' | 'amount' | 'weighted') => list.reduce((a, r) => a + r[k], 0);
        const group = <K extends string>(key: (r: (typeof mine)[number]) => K) => {
          const m = new Map<K, typeof mine>();
          for (const r of mine) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
          return [...m.entries()];
        };
        const openCount = sum(mine, 'count');
        const open = sum(mine, 'amount');
        return {
          currency,
          openCount,
          open: moneyOf(open, currency),
          weighted: moneyOf(sum(mine, 'weighted'), currency),
          averageOpenDeal: openCount ? moneyOf(Math.round(open / openCount), currency) : null,
          byStage: group((r) => `${r._id.p}:${r._id.s}` as string)
            .map(([, list]) => {
              const { stage, order, pipeline } = stageOf(list[0]!._id.p, list[0]!._id.s);
              return { pipelineId: String(list[0]!._id.p), stageId: String(list[0]!._id.s), stage: stage ? `${stage.name}` : 'Stage', pipeline, order, category: stage?.category ?? 'OPEN', count: sum(list, 'count'), amount: moneyOf(sum(list, 'amount'), currency), weighted: moneyOf(sum(list, 'weighted'), currency) };
            })
            .sort((a, b) => a.pipeline.localeCompare(b.pipeline) || a.order - b.order)
            .map(({ pipelineId, stageId, stage, category, count, amount, weighted }) => ({ pipelineId, stageId, stage, category, count, amount, weighted })),
          byPipeline: group((r) => String(r._id.p)).map(([pid, list]) => ({ pipelineId: pid, pipeline: stageOf(list[0]!._id.p, list[0]!._id.s).pipeline, count: sum(list, 'count'), amount: moneyOf(sum(list, 'amount'), currency), weighted: moneyOf(sum(list, 'weighted'), currency) })),
          expectedByMonth: group((r) => r._id.m ?? '')
            .filter(([m]) => m)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([period, list]) => ({ period, count: sum(list, 'count'), amount: moneyOf(sum(list, 'amount'), currency), weighted: moneyOf(sum(list, 'weighted'), currency) })),
          withoutExpectedDate: sum(mine.filter((r) => !r._id.m), 'count'),
        };
      }),
    };
  }

  /**
   * Forecast: open deals by expected close period (unweighted and weighted) next to closed-won
   * revenue by actual close period. Lost deals never count toward either.
   */
  async forecast(tenant: TenantContext, viewer: CrmViewer, q: Filter & { from: string; to: string; granularity: 'month' | 'quarter' }): Promise<ForecastDto> {
    const periods = periodsBetween(q.from, q.to, q.granularity);
    const [open, won, overdue] = await Promise.all([
      DealModel.find(this.dealMatch(tenant, viewer, q, { status: 'OPEN', expectedCloseDate: { $gte: q.from, $lte: q.to } }), { amountMinor: 1, currency: 1, probability: 1, expectedCloseDate: 1 }).lean<Deal[]>(),
      DealModel.find(this.dealMatch(tenant, viewer, q, { status: 'WON', actualCloseDate: { $gte: q.from, $lte: q.to } }), { amountMinor: 1, currency: 1, actualCloseDate: 1 }).lean<Deal[]>(),
      DealModel.countDocuments(this.dealMatch(tenant, viewer, q, { status: 'OPEN', expectedCloseDate: { $lt: q.from } })),
    ]);
    const currencies = [...new Set([...open, ...won].map((d) => d.currency))].sort();
    const weightedOf = (d: Deal) => Math.floor(((d.amountMinor ?? 0) * d.probability + 50) / 100);
    return {
      granularity: q.granularity,
      periods,
      overdueOpenDeals: overdue,
      currencies: currencies.map((currency) => {
        const rows = periods.map((period) => {
          const o = open.filter((d) => d.currency === currency && periodOf(d.expectedCloseDate!, q.granularity) === period);
          const w = won.filter((d) => d.currency === currency && d.actualCloseDate && periodOf(d.actualCloseDate, q.granularity) === period);
          return {
            period,
            forecastUnweighted: moneyOf(o.reduce((a, d) => a + (d.amountMinor ?? 0), 0), currency),
            forecastWeighted: moneyOf(o.reduce((a, d) => a + weightedOf(d), 0), currency),
            openDeals: o.length,
            closedWon: moneyOf(w.reduce((a, d) => a + (d.amountMinor ?? 0), 0), currency),
            wonDeals: w.length,
          };
        });
        const total = (k: 'forecastUnweighted' | 'forecastWeighted' | 'closedWon') => moneyOf(rows.reduce((a, r) => a + r[k].minor, 0), currency);
        return { currency, rows, totals: { forecastUnweighted: total('forecastUnweighted'), forecastWeighted: total('forecastWeighted'), closedWon: total('closedWon') } };
      }),
    };
  }

  /** Rep performance over a date range (created / closed within the range). */
  async performance(tenant: TenantContext, viewer: CrmViewer, q: Filter & { from: string; to: string }): Promise<PerformanceDto> {
    const tz = tenant.organization.timezone || 'UTC';
    const createdRange = { $gte: startOfDayIn(q.from, tz), $lte: endOfDayIn(q.to, tz) };
    const [created, closed, open] = await Promise.all([
      DealModel.find(this.dealMatch(tenant, viewer, q, { createdAt: createdRange }), { ownerId: 1 }).lean<Deal[]>(),
      DealModel.find(this.dealMatch(tenant, viewer, q, { status: { $in: ['WON', 'LOST'] }, actualCloseDate: { $gte: q.from, $lte: q.to } }), { ownerId: 1, status: 1, amountMinor: 1, currency: 1, createdAt: 1, actualCloseDate: 1 }).lean<Deal[]>(),
      DealModel.find(this.dealMatch(tenant, viewer, q, { status: 'OPEN' }), { ownerId: 1, amountMinor: 1, currency: 1 }).lean<Deal[]>(),
    ]);
    const owners = [...new Set([...created, ...closed, ...open].map((d) => (d.ownerId ? String(d.ownerId) : '')))];
    const refs = await new RefResolver(tenant, viewer).load({ users: owners.filter(Boolean) });
    const summarize = (pick: (d: Deal) => boolean) => {
      const c = created.filter(pick);
      const won = closed.filter((d) => pick(d) && d.status === 'WON');
      const lost = closed.filter((d) => pick(d) && d.status === 'LOST');
      const o = open.filter(pick);
      const cycles = won.filter((d) => d.actualCloseDate).map((d) => daysBetween(todayIn(tz, d.createdAt), d.actualCloseDate!));
      const currencies = [...new Set([...won, ...lost, ...o].map((d) => d.currency))].sort();
      return {
        dealsCreated: c.length,
        won: won.length,
        lost: lost.length,
        winRate: winRate(won.length, lost.length),
        averageCycleDays: cycles.length >= 3 ? Math.round((cycles.reduce((a, b) => a + Math.max(0, b), 0) / cycles.length) * 10) / 10 : null,
        byCurrency: currencies.map((currency) => {
          const sum = (list: Deal[]) => list.filter((d) => d.currency === currency).reduce((a, d) => a + (d.amountMinor ?? 0), 0);
          const wonValued = won.filter((d) => d.currency === currency && d.amountMinor !== null);
          return {
            currency,
            wonRevenue: moneyOf(sum(won), currency),
            averageWon: wonValued.length ? moneyOf(Math.round(sum(wonValued) / wonValued.length), currency) : null,
            openPipeline: moneyOf(sum(o), currency),
            lostValue: moneyOf(sum(lost), currency),
          };
        }),
      };
    };
    return {
      range: { from: q.from, to: q.to },
      reps: owners
        .map((owner) => ({ owner: owner ? refs.user(owner) : null, ...summarize((d) => (d.ownerId ? String(d.ownerId) : '') === owner) }))
        .sort((a, b) => b.won - a.won || b.dealsCreated - a.dealsCreated || (a.owner?.name ?? '~').localeCompare(b.owner?.name ?? '~')),
      totals: summarize(() => true),
    };
  }

  /**
   * Won revenue traced back to marketing. Revenue is credited to a campaign only through an
   * evidence chain: won deal → origin lead (deal source / linked lead) → the lead's stored
   * attribution with a campaign and VERIFIED, INFERRED or MANUAL confidence. Everything else is
   * reported as PARTIAL or UNKNOWN, never guessed.
   */
  async attribution(tenant: TenantContext, viewer: CrmViewer, q: { from: string; to: string; pipelineId?: string | undefined; currency?: string | undefined }): Promise<AttributionRevenueDto> {
    const deals = await DealModel.find(this.dealMatch(tenant, viewer, q, { status: 'WON', actualCloseDate: { $gte: q.from, $lte: q.to } }), { title: 1, amountMinor: 1, currency: 1, actualCloseDate: 1, source: 1, leadIds: 1, primaryContactId: 1 })
      .sort({ actualCloseDate: -1 })
      .lean<Deal[]>();
    const originOf = (d: Deal) => d.source.leadId ?? d.leadIds[0] ?? null;
    const leadIds = [...new Set(deals.map(originOf).filter(Boolean).map(String))];
    const leads = leadIds.length ? await LeadModel.find({ organizationId: tenant.organizationId, _id: { $in: leadIds } }, { attribution: 1, attributionByModel: 1, source: 1 }).lean<Lead[]>() : [];
    const leadOf = (d: Deal) => {
      const id = originOf(d);
      return id ? leads.find((l) => l._id.equals(id)) ?? null : null;
    };
    const credited = (s: { status: string; confidence: string; campaignId: Types.ObjectId | null } | undefined | null) => Boolean(s && s.campaignId && ['VERIFIED', 'INFERRED', 'MANUAL'].includes(s.confidence) && s.status !== 'PARTIAL');
    const evidenceOf = (lead: Lead | null): Evidence => {
      if (!lead) return 'UNKNOWN';
      const a = lead.attribution;
      if (a.status === 'PARTIAL') return 'PARTIAL';
      if (!credited(a)) return a.provider ? 'PARTIAL' : 'UNKNOWN';
      return a.confidence as Evidence;
    };
    const campaignIds = new Set<string>();
    for (const l of leads) for (const s of [l.attribution, l.attributionByModel?.FIRST_TOUCH, l.attributionByModel?.LAST_TOUCH]) if (credited(s)) campaignIds.add(String(s!.campaignId));
    const [campaigns, refs] = await Promise.all([
      campaignIds.size ? CampaignModel.find({ organizationId: tenant.organizationId, _id: { $in: [...campaignIds] } }, { name: 1, provider: 1 }).lean() : [],
      new RefResolver(tenant, viewer).load({ contacts: deals.map((d) => d.primaryContactId) }),
    ]);
    const campaignRef = (id: Types.ObjectId | null | undefined) => {
      if (!id) return null;
      const c = campaigns.find((x) => x._id.equals(id));
      return c ? { id: String(c._id), name: c.name, provider: c.provider } : null;
    };

    const bucket = <K extends string>() => new Map<K, { deals: number; revenue: number; leads: Set<string> }>();
    const add = <K extends string>(map: Map<K, { deals: number; revenue: number; leads: Set<string> }>, key: K, d: Deal, lead: Lead | null) => {
      const b = map.get(key) ?? { deals: 0, revenue: 0, leads: new Set<string>() };
      b.deals += 1;
      b.revenue += d.amountMinor ?? 0;
      if (lead) b.leads.add(String(lead._id));
      map.set(key, b);
    };
    const byEvidence = bucket<string>();
    const byCampaign = bucket<string>();
    const bySource = bucket<string>();
    for (const d of deals) {
      const lead = leadOf(d);
      add(byEvidence, `${evidenceOf(lead)}|${d.currency}`, d, lead);
      add(bySource, `${lead ? lead.source.type : `DEAL_${d.source.type}`}|${d.currency}`, d, lead);
      const models: Array<['ORIGINAL' | 'FIRST_TOUCH' | 'LAST_TOUCH', typeof lead extends null ? never : Lead['attribution'] | undefined]> = [
        ['ORIGINAL', lead?.attribution],
        ['FIRST_TOUCH', lead?.attributionByModel?.FIRST_TOUCH as never],
        ['LAST_TOUCH', lead?.attributionByModel?.LAST_TOUCH as never],
      ];
      for (const [model, s] of models) add(byCampaign, `${model}|${credited(s) ? String(s!.campaignId) : ''}|${d.currency}`, d, lead);
    }
    const unpack = (key: string) => key.split('|');
    return {
      range: { from: q.from, to: q.to },
      byEvidence: [...byEvidence.entries()].map(([k, v]) => {
        const [evidence, currency] = unpack(k) as [Evidence, string];
        return { evidence, currency, deals: v.deals, revenue: moneyOf(v.revenue, currency) };
      }),
      byCampaign: [...byCampaign.entries()]
        .map(([k, v]) => {
          const [model, campaignId, currency] = unpack(k) as ['ORIGINAL' | 'FIRST_TOUCH' | 'LAST_TOUCH', string, string];
          return { model, campaign: campaignRef(campaignId ? new Types.ObjectId(campaignId) : null), currency, deals: v.deals, revenue: moneyOf(v.revenue, currency), leads: v.leads.size };
        })
        .sort((a, b) => a.model.localeCompare(b.model) || a.currency.localeCompare(b.currency) || b.revenue.minor - a.revenue.minor),
      bySourceType: [...bySource.entries()].map(([k, v]) => {
        const [source, currency] = unpack(k) as [string, string];
        return { source, currency, deals: v.deals, revenue: moneyOf(v.revenue, currency) };
      }),
      wonDeals: deals.slice(0, 200).map((d) => {
        const lead = leadOf(d);
        const c = credited(lead?.attribution) ? campaignRef(lead!.attribution.campaignId) : null;
        return {
          id: String(d._id),
          title: d.title,
          amount: d.amountMinor === null ? null : moneyOf(d.amountMinor, d.currency),
          actualCloseDate: d.actualCloseDate,
          evidence: evidenceOf(lead),
          campaign: c ? { id: c.id, name: c.name } : null,
          leadId: lead ? String(lead._id) : null,
          contact: refs.contact(d.primaryContactId),
        };
      }),
      notes: [
        'Revenue comes from won CRM deals, not from ad platform conversion values.',
        'A campaign is credited only when the deal’s origin lead has stored attribution to it (verified click ID, inferred UTM/form match, or a manual assignment).',
        'Deals without an origin lead, or whose lead has no campaign evidence, are reported as Unknown or Partial.',
        'Amounts in different currencies are never added together.',
      ],
    };
  }

  async overview(tenant: TenantContext, viewer: CrmViewer, work: WorkService): Promise<CrmOverviewDto> {
    const org = tenant.organizationId;
    const tz = tenant.organization.timezone || 'UTC';
    const today = todayIn(tz);
    const mine = { organizationId: org, assignedTo: viewer.oid, status: { $in: ['OPEN' as const, 'IN_PROGRESS' as const] } };
    const now = new Date();
    const access = ownedAccess(viewer);
    const [overdue, dueToday, upcoming, myTasks, meetings, pipeline, activities, contacts, companies, openDeals, leadsUnconverted] = await Promise.all([
      TaskModel.countDocuments({ ...mine, dueAt: { $lt: now } }),
      TaskModel.countDocuments({ ...mine, dueAt: { $gte: startOfDayIn(today, tz), $lte: endOfDayIn(today, tz) } }),
      TaskModel.countDocuments({ ...mine, dueAt: { $gt: endOfDayIn(today, tz) } }),
      TaskModel.find(mine).sort({ dueAt: 1, _id: 1 }).limit(6).lean<Task[]>(),
      MeetingModel.find({ organizationId: org, status: 'SCHEDULED', startAt: { $gte: now }, $or: [{ organizerId: viewer.oid }, { attendeeUserIds: viewer.oid }] }).sort({ startAt: 1 }).limit(5).lean<Meeting[]>(),
      this.pipeline(tenant, viewer, {}),
      CrmActivityModel.find({ organizationId: org }).sort({ occurredAt: -1 }).limit(60).lean<CrmActivity[]>(),
      ContactModel.countDocuments(withAccess({ organizationId: org, status: { $in: ['ACTIVE', 'INACTIVE'] } }, access)),
      CompanyModel.countDocuments(withAccess({ organizationId: org, status: 'ACTIVE' }, access)),
      DealModel.countDocuments(withAccess({ organizationId: org, status: 'OPEN', archivedAt: null }, access)),
      LeadModel.countDocuments(withAccess({ organizationId: org, conversion: null, erasedAt: null, 'duplicate.status': { $ne: 'MERGED' }, status: { $nin: ['UNQUALIFIED', 'ARCHIVED', 'CONVERTED'] } }, access)),
    ]);
    // Only activity whose primary record the member can see.
    const visible = await this.activity.visiblePrimaries(tenant, viewer, activities.map((a) => a.primary));
    const shown = activities.filter((a) => visible.has(`${a.primary.type}:${a.primary.id}`)).slice(0, 12);
    const refs = await new RefResolver(tenant, viewer).load({
      users: shown.map((a) => a.actorId),
      contacts: shown.filter((a) => a.primary.type === 'contact').map((a) => a.primary.id),
      companies: shown.filter((a) => a.primary.type === 'company').map((a) => a.primary.id),
      deals: shown.filter((a) => a.primary.type === 'deal').map((a) => a.primary.id),
    });
    const leadNames = await LeadModel.find({ organizationId: org, _id: { $in: shown.filter((a) => a.primary.type === 'lead').map((a) => a.primary.id) } }, { 'contact.fullName': 1, 'contact.email': 1 }).lean<Lead[]>();
    const nameOf = (a: CrmActivity) => {
      if (a.primary.type === 'contact') return refs.contact(a.primary.id)?.name ?? null;
      if (a.primary.type === 'company') return refs.company(a.primary.id)?.name ?? null;
      if (a.primary.type === 'deal') return refs.deal(a.primary.id)?.name ?? null;
      const l = leadNames.find((x) => x._id.equals(a.primary.id));
      return l ? (l.contact.fullName ?? l.contact.email ?? 'Lead') : null;
    };
    const [taskDtos, meetingDtos] = await Promise.all([work.listTasksFrom(tenant, viewer, myTasks), work.listMeetingsFrom(tenant, viewer, meetings)]);
    return {
      tasks: { overdue, dueToday, upcoming },
      myTasks: taskDtos,
      upcomingMeetings: meetingDtos,
      pipeline: pipeline.currencies,
      recentActivity: shown.map((a) => ({
        id: String(a._id),
        kind: 'activity' as const,
        type: a.type,
        occurredAt: a.occurredAt.toISOString(),
        actor: refs.user(a.actorId),
        data: a.data ?? {},
        note: null,
        record: { type: a.primary.type, id: String(a.primary.id), name: nameOf(a) },
      })),
      counts: { contacts, companies, openDeals, leadsUnconverted },
    };
  }
}
