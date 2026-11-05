import { type Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  addDays,
  deriveMetrics,
  emptyTotals,
  todayIn,
  type AlertSeverity,
  type AlertThresholds,
  type AlertType,
  type MetricTotals,
} from '@mp/shared';
import type { AlertDto } from '@mp/types';
import type { AlertsQuery } from '@mp/validators';
import type { Request } from 'express';
import type { AuditService } from '../../audit/audit.service';
import type { Logger } from '../../../lib/logger';
import { Errors } from '../../../lib/errors';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import { AdAccountModel, type AdAccount } from '../../integrations/models/ad-account.model';
import { CampaignModel } from '../../integrations/models/ad-entities.model';
import { aggregateTotals } from '../analytics/aggregation';
import { PerformanceAlertModel, type PerformanceAlert } from '../models/performance-alert.model';
import { loadSettings } from '../settings.service';

const CAMPAIGN_TYPES: AlertType[] = [
  'SPEND_SPIKE',
  'IMPRESSION_DROP',
  'CTR_DROP',
  'CPC_INCREASE',
  'CONVERSION_DROP',
  'CPL_INCREASE',
  'SPEND_WITHOUT_CONVERSIONS',
];

export interface AlertCandidate {
  type: AlertType;
  severity: AlertSeverity;
  campaignExternalId: string | null;
  metric: string;
  observedValue: number | null;
  baselineValue: number | null;
  threshold: number;
  message: string;
}

function scale(totals: MetricTotals, factor: number): MetricTotals {
  const scaled = { ...totals };
  for (const key of ['spendMicros', 'impressions', 'clicks', 'conversions'] as const) scaled[key] = totals[key] * factor;
  if (totals.leads !== null) scaled.leads = totals.leads * factor;
  scaled.leadSpendMicros = totals.leadSpendMicros * factor;
  return scaled;
}

function addTotals(a: MetricTotals, b: MetricTotals): MetricTotals {
  return {
    ...a,
    spendMicros: a.spendMicros + b.spendMicros,
    leadSpendMicros: a.leadSpendMicros + b.leadSpendMicros,
    impressions: a.impressions + b.impressions,
    clicks: a.clicks + b.clicks,
    conversions: a.conversions + b.conversions,
    leads: a.leads === null && b.leads === null ? null : (a.leads ?? 0) + (b.leads ?? 0),
  };
}

const money = (micros: number, currency: string) => `${(micros / 1_000_000).toFixed(2)} ${currency}`;
const pct = (value: number) => `${Math.round(value)}%`;

/**
 * Pure rule evaluation for one campaign: compares the last complete day (`last`) with the
 * average day of the baseline window, and the recent window for spend without conversions.
 * Minimum-volume guards stop small numbers from producing noise.
 */
export function evaluateCampaignRules(
  input: { last: MetricTotals; baselineAverage: MetricTotals; recentWindow: MetricTotals; currency: string; campaignName: string },
  t: AlertThresholds,
): AlertCandidate[] {
  const { last, baselineAverage: base, recentWindow, currency, campaignName } = input;
  const out: AlertCandidate[] = [];
  const lastD = deriveMetrics(last);
  const baseD = deriveMetrics(base);

  const spendLimit = base.spendMicros * (1 + t.spendIncreasePct / 100);
  if (base.spendMicros > 0 && last.spendMicros > spendLimit && last.spendMicros - base.spendMicros >= t.minSpendForSpike * 1_000_000) {
    const increase = ((last.spendMicros - base.spendMicros) / base.spendMicros) * 100;
    out.push({
      type: 'SPEND_SPIKE', severity: increase >= 200 ? 'CRITICAL' : 'WARNING', campaignExternalId: null, metric: 'spend',
      observedValue: last.spendMicros, baselineValue: Math.round(base.spendMicros), threshold: t.spendIncreasePct,
      message: `${campaignName}: spend ${money(last.spendMicros, currency)} is ${pct(increase)} above the daily average of ${money(base.spendMicros, currency)}.`,
    });
  }

  // All minimum-volume guards are totals over the baseline window (base values are per-day averages).
  const baselineTotal = (perDay: number) => perDay * t.baselineDays;

  if (baselineTotal(base.impressions) >= t.minBaselineImpressions && last.impressions < base.impressions * (1 - t.impressionDropPct / 100)) {
    const drop = (1 - last.impressions / base.impressions) * 100;
    out.push({
      type: 'IMPRESSION_DROP', severity: last.impressions === 0 ? 'CRITICAL' : 'WARNING', campaignExternalId: null, metric: 'impressions',
      observedValue: last.impressions, baselineValue: Math.round(base.impressions), threshold: t.impressionDropPct,
      message: `${campaignName}: impressions fell ${pct(drop)} (${last.impressions} vs. ${Math.round(base.impressions)} per day).`,
    });
  }

  if (baselineTotal(base.clicks) >= t.minBaselineClicks && baselineTotal(base.impressions) >= t.minBaselineImpressions && baseD.ctr !== null && lastD.ctr !== null && last.impressions >= base.impressions / 2 && lastD.ctr < baseD.ctr * (1 - t.ctrDropPct / 100)) {
    out.push({
      type: 'CTR_DROP', severity: 'WARNING', campaignExternalId: null, metric: 'ctr',
      observedValue: lastD.ctr, baselineValue: baseD.ctr, threshold: t.ctrDropPct,
      message: `${campaignName}: CTR dropped to ${lastD.ctr.toFixed(2)}% from ${baseD.ctr.toFixed(2)}%.`,
    });
  }

  if (baselineTotal(base.clicks) >= t.minBaselineClicks && last.clicks > 0 && baseD.cpcMicros !== null && lastD.cpcMicros !== null && lastD.cpcMicros > baseD.cpcMicros * (1 + t.cpcIncreasePct / 100)) {
    out.push({
      type: 'CPC_INCREASE', severity: 'WARNING', campaignExternalId: null, metric: 'cpc',
      observedValue: lastD.cpcMicros, baselineValue: baseD.cpcMicros, threshold: t.cpcIncreasePct,
      message: `${campaignName}: average CPC rose to ${money(lastD.cpcMicros, currency)} from ${money(baseD.cpcMicros, currency)}.`,
    });
  }

  if (baselineTotal(base.conversions) >= t.minBaselineConversions && last.conversions < base.conversions * (1 - t.conversionDropPct / 100)) {
    out.push({
      type: 'CONVERSION_DROP', severity: last.conversions === 0 ? 'CRITICAL' : 'WARNING', campaignExternalId: null, metric: 'conversions',
      observedValue: last.conversions, baselineValue: Math.round(base.conversions * 100) / 100, threshold: t.conversionDropPct,
      message: `${campaignName}: ${last.conversions} conversions vs. ${(Math.round(base.conversions * 10) / 10).toString()} per day on average.`,
    });
  }

  if (base.leads !== null && baselineTotal(base.leads) >= t.minBaselineLeads && (last.leads ?? 0) > 0 && baseD.cplMicros !== null && lastD.cplMicros !== null && lastD.cplMicros > baseD.cplMicros * (1 + t.cplIncreasePct / 100)) {
    out.push({
      type: 'CPL_INCREASE', severity: 'WARNING', campaignExternalId: null, metric: 'cpl',
      observedValue: lastD.cplMicros, baselineValue: baseD.cplMicros, threshold: t.cplIncreasePct,
      message: `${campaignName}: cost per lead rose to ${money(lastD.cplMicros, currency)} from ${money(baseD.cplMicros, currency)}.`,
    });
  }

  if (recentWindow.spendMicros >= t.noConversionSpend * 1_000_000 && recentWindow.conversions === 0 && !(recentWindow.leads && recentWindow.leads > 0)) {
    out.push({
      type: 'SPEND_WITHOUT_CONVERSIONS', severity: 'CRITICAL', campaignExternalId: null, metric: 'conversions',
      observedValue: 0, baselineValue: recentWindow.spendMicros, threshold: t.noConversionSpend,
      message: `${campaignName}: spent ${money(recentWindow.spendMicros, currency)} in the last ${t.noConversionDays} days without any conversion.`,
    });
  }
  return out;
}

export function toAlertDto(alert: PerformanceAlert, names: { accounts: Map<string, string>; campaigns: Map<string, string> }): AlertDto {
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return {
    id: String(alert._id),
    type: alert.type,
    severity: alert.severity,
    status: alert.status,
    provider: alert.provider,
    adAccountId: alert.adAccountId ? String(alert.adAccountId) : null,
    accountName: alert.adAccountId ? (names.accounts.get(String(alert.adAccountId)) ?? null) : null,
    campaignId: alert.campaignId ? String(alert.campaignId) : null,
    campaignName: alert.campaignId ? (names.campaigns.get(String(alert.campaignId)) ?? null) : null,
    metric: alert.metric,
    observedValue: alert.observedValue,
    baselineValue: alert.baselineValue,
    threshold: alert.threshold,
    currency: alert.currency,
    evaluatedDate: alert.evaluatedDate,
    message: alert.message,
    detectedAt: alert.detectedAt.toISOString(),
    lastObservedAt: alert.lastObservedAt.toISOString(),
    acknowledgedAt: iso(alert.acknowledgedAt),
    resolvedAt: iso(alert.resolvedAt),
  };
}

export class AlertService {
  constructor(
    private readonly logger: Logger,
    private readonly audit: AuditService,
  ) {}

  /** Evaluates campaign rules for one account after its performance data changed. */
  async evaluateAccount(scope: TenantScope, account: Pick<AdAccount, '_id' | 'provider' | 'timezone' | 'currency'>, now = new Date()): Promise<{ raised: number; resolved: number }> {
    const { alertThresholds: t } = await loadSettings(scope);
    const end = addDays(todayIn(account.timezone ?? 'UTC', now), -1);
    const baselineFrom = addDays(end, -t.baselineDays);
    const windowFrom = addDays(end, -(t.noConversionDays - 1));
    const from = windowFrom < baselineFrom ? windowFrom : baselineFrom;

    const rows = await aggregateTotals<{ campaign: string; date: string }>({
      match: { organizationId: scope.organizationId, adAccountId: account._id, level: 'CAMPAIGN', breakdownType: null, date: { $gte: from, $lte: end } },
      groupBy: { campaign: '$campaignExternalId', date: '$date' },
    });

    const campaigns = await CampaignModel.find({ organizationId: scope.organizationId, adAccountId: account._id }, { externalId: 1, name: 1 }).lean();
    const campaignByExternal = new Map(campaigns.map((c) => [c.externalId, c]));

    const byCampaign = new Map<string, Array<{ date: string; totals: MetricTotals }>>();
    for (const row of rows) {
      const list = byCampaign.get(row.key.campaign) ?? [];
      list.push({ date: row.key.date, totals: row.totals });
      byCampaign.set(row.key.campaign, list);
    }

    const currency = account.currency ?? 'XXX';
    const triggered = new Set<string>();
    let raised = 0;
    for (const [campaignExternalId, days] of byCampaign) {
      const last = days.find((d) => d.date === end)?.totals ?? emptyTotals();
      const baselineSum = days.filter((d) => d.date >= baselineFrom && d.date < end).reduce((sum, d) => addTotals(sum, d.totals), emptyTotals());
      const recentWindow = days.filter((d) => d.date >= windowFrom).reduce((sum, d) => addTotals(sum, d.totals), emptyTotals());
      const campaign = campaignByExternal.get(campaignExternalId);
      const candidates = evaluateCampaignRules(
        { last, baselineAverage: scale(baselineSum, 1 / t.baselineDays), recentWindow, currency, campaignName: campaign?.name ?? `Campaign ${campaignExternalId}` },
        t,
      );
      for (const candidate of candidates) {
        const key = `${account._id}:${campaignExternalId}:${candidate.type}`;
        triggered.add(key);
        if (await this.upsert(scope, { ...candidate, campaignExternalId }, { account, campaignId: campaign?._id ?? null, currency, evaluatedDate: end, dedupeKey: key, cooldownHours: t.cooldownHours, now })) raised += 1;
      }
    }

    // Conditions that no longer hold resolve their alerts.
    const resolved = await PerformanceAlertModel.updateMany(
      {
        organizationId: scope.organizationId,
        adAccountId: account._id,
        type: { $in: CAMPAIGN_TYPES },
        status: { $in: ['OPEN', 'ACKNOWLEDGED'] },
        dedupeKey: { $nin: [...triggered] },
      },
      { $set: { status: 'RESOLVED', resolvedAt: now } },
    );
    return { raised, resolved: resolved.modifiedCount };
  }

  /** Raises (or refreshes) an account-level alert such as SYNC_FAILURE or STALE_DATA. */
  async raiseAccountAlert(scope: TenantScope, account: Pick<AdAccount, '_id' | 'provider' | 'currency'>, type: 'SYNC_FAILURE' | 'STALE_DATA', message: string, now = new Date()) {
    const { alertThresholds } = await loadSettings(scope);
    await this.upsert(
      scope,
      { type, severity: type === 'SYNC_FAILURE' ? 'CRITICAL' : 'WARNING', campaignExternalId: null, metric: null as unknown as string, observedValue: null, baselineValue: null, threshold: type === 'STALE_DATA' ? alertThresholds.staleAfterHours : 0, message },
      { account, campaignId: null, currency: account.currency ?? null, evaluatedDate: null, dedupeKey: `${account._id}::${type}`, cooldownHours: 0, now },
    );
  }

  async resolveAccountAlert(scope: TenantScope, accountId: Types.ObjectId, type: 'SYNC_FAILURE' | 'STALE_DATA', now = new Date()) {
    await PerformanceAlertModel.updateMany(
      { organizationId: scope.organizationId, dedupeKey: `${accountId}::${type}`, status: { $in: ['OPEN', 'ACKNOWLEDGED'] } },
      { $set: { status: 'RESOLVED', resolvedAt: now } },
    );
  }

  /**
   * System check (scheduler): raises STALE_DATA for selected accounts whose last successful
   * performance sync is older than the organization's threshold, and resolves it otherwise.
   */
  async evaluateStaleness(now = new Date()): Promise<number> {
    const accounts = await AdAccountModel.find({ selected: true, archivedAt: null }, { organizationId: 1, provider: 1, currency: 1, name: 1, performanceSync: 1 })
      .setOptions({ skipTenantGuard: true })
      .lean();
    let stale = 0;
    for (const account of accounts) {
      const scope = { organizationId: account.organizationId };
      const { alertThresholds } = await loadSettings(scope);
      const last = account.performanceSync?.lastSuccessfulAt;
      const ageHours = last ? (now.getTime() - new Date(last).getTime()) / 3_600_000 : null;
      // Accounts still in their first sync are "pending", not stale.
      if (ageHours !== null && ageHours > alertThresholds.staleAfterHours) {
        stale += 1;
        await this.raiseAccountAlert(scope, account, 'STALE_DATA', `${account.name}: performance data was last updated ${Math.round(ageHours)} hours ago.`, now);
      } else {
        await this.resolveAccountAlert(scope, account._id, 'STALE_DATA', now);
      }
    }
    return stale;
  }

  async list(scope: TenantScope, query: AlertsQuery): Promise<{ alerts: AlertDto[]; total: number }> {
    const filter: Record<string, unknown> = { organizationId: scope.organizationId };
    filter.status = { $in: query.status ?? ['OPEN', 'ACKNOWLEDGED'] };
    if (query.types) filter.type = { $in: query.types };
    const [docs, total] = await Promise.all([
      PerformanceAlertModel.find(filter).sort({ detectedAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean<PerformanceAlert[]>(),
      PerformanceAlertModel.countDocuments(filter),
    ]);
    const names = await this.names(scope, docs);
    return { alerts: docs.map((d) => toAlertDto(d, names)), total };
  }

  async acknowledge(req: Request, scope: TenantScope, actorId: Types.ObjectId, alertId: string): Promise<AlertDto> {
    const updated = await PerformanceAlertModel.findOneAndUpdate(
      { _id: alertId, organizationId: scope.organizationId, status: 'OPEN' },
      { $set: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date(), acknowledgedBy: actorId } },
      { returnDocument: 'after' },
    ).lean<PerformanceAlert>();
    if (!updated) throw Errors.notFound('Open alert');
    await this.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.ALERT_ACKNOWLEDGE,
      resourceType: 'PerformanceAlert',
      resourceId: alertId,
      metadata: { type: updated.type },
    });
    return toAlertDto(updated, await this.names(scope, [updated]));
  }

  private async names(scope: TenantScope, alerts: PerformanceAlert[]) {
    const accountIds = [...new Set(alerts.flatMap((a) => (a.adAccountId ? [a.adAccountId] : [])))];
    const campaignIds = [...new Set(alerts.flatMap((a) => (a.campaignId ? [a.campaignId] : [])))];
    const [accounts, campaigns] = await Promise.all([
      AdAccountModel.find({ organizationId: scope.organizationId, _id: { $in: accountIds } }, { name: 1 }).lean(),
      CampaignModel.find({ organizationId: scope.organizationId, _id: { $in: campaignIds } }, { name: 1 }).lean(),
    ]);
    return {
      accounts: new Map(accounts.map((a) => [String(a._id), a.name])),
      campaigns: new Map(campaigns.map((c) => [String(c._id), c.name])),
    };
  }

  /** Returns true when a new alert was created (false when refreshed or suppressed by cooldown). */
  private async upsert(
    scope: TenantScope,
    candidate: AlertCandidate,
    context: {
      account: Pick<AdAccount, '_id' | 'provider'>;
      campaignId: Types.ObjectId | null;
      currency: string | null;
      evaluatedDate: string | null;
      dedupeKey: string;
      cooldownHours: number;
      now: Date;
    },
  ): Promise<boolean> {
    const observation = {
      severity: candidate.severity,
      metric: candidate.metric,
      observedValue: candidate.observedValue,
      baselineValue: candidate.baselineValue,
      threshold: candidate.threshold,
      message: candidate.message,
      evaluatedDate: context.evaluatedDate,
      lastObservedAt: context.now,
    };
    const refreshed = await PerformanceAlertModel.updateOne(
      { organizationId: scope.organizationId, dedupeKey: context.dedupeKey, status: { $in: ['OPEN', 'ACKNOWLEDGED'] } },
      { $set: observation },
    );
    if (refreshed.matchedCount > 0) return false;

    if (context.cooldownHours > 0) {
      const recent = await PerformanceAlertModel.exists({
        organizationId: scope.organizationId,
        dedupeKey: context.dedupeKey,
        status: 'RESOLVED',
        resolvedAt: { $gt: new Date(context.now.getTime() - context.cooldownHours * 3_600_000) },
      });
      if (recent) return false;
    }

    try {
      await PerformanceAlertModel.create({
        ...observation,
        organizationId: scope.organizationId,
        adAccountId: context.account._id,
        campaignId: context.campaignId,
        provider: context.account.provider,
        type: candidate.type,
        status: 'OPEN',
        currency: context.currency,
        detectedAt: context.now,
        dedupeKey: context.dedupeKey,
      });
      return true;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return false; // raced with a concurrent evaluation
      this.logger.error({ err: error }, 'Failed to store alert');
      return false;
    }
  }
}
