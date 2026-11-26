import type { AnalyseLifecycle, AnalyseStateDto, CoverageItemDto } from '@mp/types';
import type { AiTask } from '../../ai/models/runtime.models';

export interface StateInput {
  canAds: boolean;
  scope: 'ORG' | 'OWN' | 'NONE';
  coverage: CoverageItemDto[];
  accounts: Array<{ performanceSync: { status: string } }>;
  hasData: boolean;
  report: { createdAt: Date } | null;
  tasks: Array<Pick<AiTask, '_id' | 'status' | 'createdAt' | 'progress' | 'error'>>;
  dataStamp: number | null;
  aiOk: boolean;
  aiReason: string | null;
  canUseAi: boolean;
  canReview: boolean;
}

const MESSAGES: Record<AnalyseLifecycle, { headline: string; detail: string }> = {
  NOT_STARTED: { headline: 'Ready to analyse', detail: 'Your numbers are shown below. Run the AI analysis to get explanations and recommendations.' },
  COLLECTING_DATA: { headline: 'Collecting fresh data', detail: 'Your ad accounts are synchronizing. The figures update when it finishes.' },
  ANALYZING: { headline: 'Analysing your marketing', detail: 'The AI is reading your results, CRM outcomes and competitor evidence.' },
  COMPLETED: { headline: 'Analysis complete', detail: 'The findings below are based on your latest data.' },
  PARTIAL: { headline: 'Analysis complete, with gaps', detail: 'Some data could not be refreshed. The findings below use what was available; see Data coverage.' },
  FAILED: { headline: 'The analysis could not finish', detail: 'Your numbers are still shown. Try again, or check the AI settings.' },
  NEEDS_CONFIGURATION: { headline: 'Connect your data to begin', detail: 'Connect an advertising account or add CRM leads and this page fills in automatically.' },
};

/** Derives the stage's life cycle from stored state. Nothing is guessed and nothing is kept in a separate flag. */
export function analyseState(i: StateInput): AnalyseStateDto {
  const active = i.tasks.find((t) => t.status === 'QUEUED' || t.status === 'RUNNING') ?? null;
  const latest = i.tasks[0] ?? null;
  const syncing = i.accounts.some((a) => a.performanceSync.status === 'QUEUED' || a.performanceSync.status === 'RUNNING');
  const failedLatest = Boolean(latest && latest.status === 'FAILED' && (!i.report || latest.createdAt > i.report.createdAt));
  const ads = i.coverage.find((c) => c.id === 'ads');
  const crm = i.coverage.find((c) => c.id === 'crm');
  const needsConfig = !i.hasData && (!ads || ads.state === 'NEEDS_CONFIGURATION' || ads.state === 'UNAVAILABLE') && (!crm || crm.state === 'NEEDS_CONFIGURATION' || crm.state === 'UNAVAILABLE');
  const syncFailed = i.coverage.some((c) => c.state === 'SYNC_FAILED');

  let lifecycle: AnalyseLifecycle;
  if (active) lifecycle = 'ANALYZING';
  else if (syncing) lifecycle = 'COLLECTING_DATA';
  else if (needsConfig) lifecycle = 'NEEDS_CONFIGURATION';
  else if (i.report) lifecycle = failedLatest || syncFailed ? 'PARTIAL' : 'COMPLETED';
  else lifecycle = failedLatest ? 'FAILED' : 'NOT_STARTED';

  const msg = MESSAGES[lifecycle];
  const detail = lifecycle === 'ANALYZING' && active?.progress.message ? active.progress.message : lifecycle === 'FAILED' && latest?.error ? `${latest.error.message} ${msg.detail}` : msg.detail;
  const runBlockedReason = !i.canUseAi ? 'Running the AI analysis needs AI access.' : !i.aiOk ? (i.aiReason ?? 'No AI provider is configured.') : !i.hasData ? 'There is no advertising or CRM data to analyse yet.' : active ? 'An analysis is already running.' : null;
  return {
    lifecycle,
    headline: msg.headline,
    detail,
    taskId: active ? String(active._id) : failedLatest && latest ? String(latest._id) : null,
    progress: active ? { stage: active.progress.stage, percent: active.progress.percent, message: active.progress.message } : null,
    lastAnalysedAt: i.report ? i.report.createdAt.toISOString() : null,
    dataChanged: i.report ? i.dataStamp !== null && i.dataStamp > i.report.createdAt.getTime() : i.hasData,
    canRun: runBlockedReason === null,
    runBlockedReason,
    canSendToStrategy: i.canUseAi,
  };
}
