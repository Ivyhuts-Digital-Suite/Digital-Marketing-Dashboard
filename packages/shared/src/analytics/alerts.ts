/** Rule-based performance alerts (no AI): types, severities and default thresholds. */
export const ALERT_TYPES = [
  'SPEND_SPIKE',
  'IMPRESSION_DROP',
  'CTR_DROP',
  'CPC_INCREASE',
  'CONVERSION_DROP',
  'CPL_INCREASE',
  'SPEND_WITHOUT_CONVERSIONS',
  'SYNC_FAILURE',
  'STALE_DATA',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const ALERT_SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const ALERT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/**
 * Thresholds compare the last complete day with the average of the preceding baseline days.
 * Minimum-volume guards keep small numbers from producing noisy alerts; money thresholds are
 * in major units of each account's own currency.
 */
export interface AlertThresholds {
  baselineDays: number;
  spendIncreasePct: number;
  minSpendForSpike: number;
  impressionDropPct: number;
  minBaselineImpressions: number;
  ctrDropPct: number;
  cpcIncreasePct: number;
  minBaselineClicks: number;
  conversionDropPct: number;
  minBaselineConversions: number;
  cplIncreasePct: number;
  minBaselineLeads: number;
  noConversionSpend: number;
  noConversionDays: number;
  staleAfterHours: number;
  /** An alert of the same type for the same campaign is not raised again within this window. */
  cooldownHours: number;
}

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = {
  baselineDays: 7,
  spendIncreasePct: 50,
  minSpendForSpike: 20,
  impressionDropPct: 50,
  minBaselineImpressions: 1000,
  ctrDropPct: 30,
  cpcIncreasePct: 30,
  minBaselineClicks: 50,
  conversionDropPct: 50,
  minBaselineConversions: 5,
  cplIncreasePct: 30,
  minBaselineLeads: 5,
  noConversionSpend: 50,
  noConversionDays: 7,
  staleAfterHours: 36,
  cooldownHours: 24,
};

export const ALERT_LABELS: Record<AlertType, string> = {
  SPEND_SPIKE: 'Sudden spend increase',
  IMPRESSION_DROP: 'Significant impression drop',
  CTR_DROP: 'CTR deterioration',
  CPC_INCREASE: 'CPC increase',
  CONVERSION_DROP: 'Unexpected conversion drop',
  CPL_INCREASE: 'CPL increase',
  SPEND_WITHOUT_CONVERSIONS: 'Spending without conversions',
  SYNC_FAILURE: 'Synchronization failure',
  STALE_DATA: 'Stale performance data',
};
