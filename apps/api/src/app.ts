import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Router, type Express } from 'express';
import helmet from 'helmet';
import { API_PREFIX } from '@mp/shared';
import type { AppContext } from './app-context';
import { authenticate } from './middleware/authenticate';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { requireOrganization } from './middleware/organization-context';
import { createRateLimiters, DEFAULT_RATE_LIMITS, type RateLimitSettings } from './middleware/rate-limit';
import { requestId, requestLogger } from './middleware/request-logging';
import { corsOptions, rejectDisallowedKeys, verifyOrigin } from './middleware/security';
import { createAuditRouter } from './modules/audit/audit.routes';
import { createAuthRouter } from './modules/auth/auth.routes';
import { createHealthRouter } from './modules/health/health.routes';
import { createIntegrationRouter } from './modules/integrations/integration.routes';
import { createMemberRouter } from './modules/members/member.routes';
import { createOrganizationRouter } from './modules/organizations/organization.routes';
import { createUserRouter } from './modules/users/user.routes';
import { createAnalyticsRouters } from './modules/performance/performance.routes';
import { createCrmRouters } from './modules/crm/crm.routes';
import { createAiModule, createAiRouter } from './modules/ai/ai.routes';
import { createOptimizationModule, createOptimizationRouter } from './modules/optimization/optimization.routes';
import { createAudiencesRouter, createInsightsRouter } from './modules/insights/insights.routes';
import { createChatRouter } from './modules/chat/chat.routes';
import { createReportsModule, createReportsRouter } from './modules/reports/reports.routes';
import { createContentStudioRouter } from './modules/content-studio/content-studio.routes';
import { createIntelligenceRouter } from './modules/intelligence/intelligence.routes';
import { createVideoRouter } from './modules/video/video.routes';
import { createObjectiveRouter } from './modules/objectives/objective.routes';
import { createResearchRouter } from './modules/research/research.routes';
import { createRemotionRouter } from './modules/remotion/remotion.routes';
import { createUgcRouter } from './modules/remotion/ugc.routes';
import { createBlogRouter } from './modules/blogs/blog.routes';
import { createLinkedInRouter } from './modules/linkedin/linkedin.routes';
import { createDriveModule } from './modules/drive/drive.routes';
import { createMetaCampaignRouter } from './modules/meta-campaigns/meta.routes';
import { createGoogleCampaignRouter } from './modules/google-campaigns/google.routes';
import { createIntegrationHealthRouter } from './modules/settings/integration-health';
import { createMarketRouter } from './modules/market-intelligence/market.routes';
import { createSettingsRouter } from './modules/settings/settings.routes';
import { createLeadModule, createLeadRouters, createLeadWebhookRouter, createPublicFormRouter } from './modules/leads/lead.routes';
import { createInsightRouter } from './modules/ivyhuts-insight/insight.routes';

export interface AppOptions {
  rateLimits?: Partial<RateLimitSettings>;
}

const BODY_LIMIT = '100kb';

export function createApp(ctx: AppContext, options: AppOptions = {}): Express {
  const app = express();
  const { config } = ctx;
  const limiters = createRateLimiters({ ...DEFAULT_RATE_LIMITS, ...options.rateLimits }, ctx.redis);

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  // Flat query strings only: `?a[$ne]=x` stays a literal key instead of becoming an object.
  app.set('query parser', 'simple');

  app.use(requestId());
  app.use(requestLogger(ctx.logger));
  app.use(helmet());

  // External callers (client websites, Google, Meta) — mounted before the dashboard's CORS and
  // CSRF origin checks, which only trust the web app. They use their own body parsing, rate
  // limits and per-form CORS, and never accept cookies or organization IDs.
  const leadModule = createLeadModule(ctx);
  app.use(`${API_PREFIX}/public/forms`, createPublicFormRouter(ctx, leadModule));
  app.use(`${API_PREFIX}/webhooks`, createLeadWebhookRouter(ctx, leadModule));

  app.use(cors(corsOptions(config.cors.allowedOrigins)));
  // A keyword plan or a pasted keyword file is larger than an ordinary request.
  app.use(`${API_PREFIX}/google-campaigns`, express.json({ limit: '400kb', strict: true }));
  app.use(express.json({ limit: BODY_LIMIT, strict: true }));
  app.use(cookieParser());
  app.use(rejectDisallowedKeys);

  const api = Router();
  api.use('/health', createHealthRouter(ctx));
  api.use(limiters.global);
  api.use(verifyOrigin(config.cors.allowedOrigins));

  const auth = authenticate(ctx);
  api.use('/auth', createAuthRouter(ctx, limiters));
  api.use('/users', auth, createUserRouter(ctx, limiters));
  api.use('/organizations', auth, createOrganizationRouter(ctx));
  api.use('/organization-members', auth, createMemberRouter(ctx));
  // Applies auth per route: its OAuth callbacks are unauthenticated provider redirects.
  api.use('/integrations', createIntegrationRouter(ctx));
  api.use('/audit-logs', auth, requireOrganization(ctx), createAuditRouter(ctx));
  const { analyticsRouter, campaignsRouter, performanceRouter } = createAnalyticsRouters(ctx);
  api.use('/analytics', analyticsRouter);
  api.use('/campaigns', campaignsRouter);
  api.use('/performance', performanceRouter);
  const { leadsRouter, sourcesRouter, ingestionRouter } = createLeadRouters(ctx, leadModule);
  const crm = createCrmRouters(ctx, leadModule);
  api.use('/leads', crm.leadCrm);
  api.use('/leads', leadsRouter);
  api.use('/contacts', crm.contacts);
  api.use('/companies', crm.companies);
  api.use('/deals', crm.deals);
  api.use('/pipelines', crm.pipelines);
  api.use('/tasks', crm.tasks);
  api.use('/meetings', crm.meetings);
  api.use('/notes', crm.notes);
  api.use('/crm', crm.crm);
  const aiModule = createAiModule(ctx);
  api.use('/ai', createAiRouter(ctx, aiModule));
  api.use('/optimization', createOptimizationRouter(ctx, createOptimizationModule(ctx), aiModule));
  api.use('/insights', createInsightsRouter(ctx));
  api.use('/chat', createChatRouter(ctx, aiModule));
  api.use('/reports', createReportsRouter(ctx, createReportsModule(ctx)));
  api.use('/content-studio', createContentStudioRouter(ctx, aiModule));
  api.use('/intelligence', createIntelligenceRouter(ctx, aiModule));
  api.use('/video', createVideoRouter(ctx, aiModule).router);
  api.use('/objectives', createObjectiveRouter(ctx).router);
  api.use('/research', createResearchRouter(ctx, aiModule, [], { runsPerMinute: options.rateLimits?.researchRunsPerMinute ?? DEFAULT_RATE_LIMITS.researchRunsPerMinute }).router);
  api.use('/remotion', createRemotionRouter(ctx, aiModule, { aiPerMinute: options.rateLimits?.blogAiPerMinute ?? DEFAULT_RATE_LIMITS.blogAiPerMinute, renderPerMinute: options.rateLimits?.remotionRenderPerMinute ?? DEFAULT_RATE_LIMITS.remotionRenderPerMinute }).router);
  api.use('/ugc', createUgcRouter(ctx, aiModule, { aiPerMinute: options.rateLimits?.blogAiPerMinute ?? DEFAULT_RATE_LIMITS.blogAiPerMinute, renderPerMinute: options.rateLimits?.remotionRenderPerMinute ?? DEFAULT_RATE_LIMITS.remotionRenderPerMinute, uploadPerMinute: options.rateLimits?.ugcUploadPerMinute ?? DEFAULT_RATE_LIMITS.ugcUploadPerMinute }).router);
  api.use('/meta-campaigns', createMetaCampaignRouter(ctx, aiModule, { aiPerMinute: options.rateLimits?.blogAiPerMinute ?? DEFAULT_RATE_LIMITS.blogAiPerMinute, approvalPerMinute: options.rateLimits?.metaApprovalPerMinute ?? DEFAULT_RATE_LIMITS.metaApprovalPerMinute }).router);
  api.use('/google-campaigns', createGoogleCampaignRouter(ctx, aiModule, { aiPerMinute: options.rateLimits?.blogAiPerMinute ?? DEFAULT_RATE_LIMITS.blogAiPerMinute, approvalPerMinute: options.rateLimits?.metaApprovalPerMinute ?? DEFAULT_RATE_LIMITS.metaApprovalPerMinute }).router);
  api.use('/linkedin', createLinkedInRouter(ctx, aiModule, { aiPerMinute: options.rateLimits?.blogAiPerMinute ?? DEFAULT_RATE_LIMITS.blogAiPerMinute, exportPerMinute: options.rateLimits?.linkedinExportPerMinute ?? DEFAULT_RATE_LIMITS.linkedinExportPerMinute }).router);
  api.use('/ivyhuts-insight', createInsightRouter(ctx));
  api.use('/blogs', createBlogRouter(ctx, aiModule, { aiPerMinute: options.rateLimits?.blogAiPerMinute ?? DEFAULT_RATE_LIMITS.blogAiPerMinute }).router);
  // After the objective modules, so their approval listeners run first. Authentication is per route (OAuth callback).
  const drive = createDriveModule(ctx);
  api.use('/drive', drive.router);
  if (drive.alias) api.get(drive.alias.path, drive.alias.handler);
  api.use('/integration-health', createIntegrationHealthRouter(ctx).router);
  api.use('/settings/services', createSettingsRouter(ctx));
  api.use('/market-intelligence', createMarketRouter(ctx));
  api.use('/audiences', createAudiencesRouter(ctx));
  api.use('/lead-sources', sourcesRouter);
  api.use('/lead-ingestion', ingestionRouter);

  app.use(API_PREFIX, api);
  app.use(notFoundHandler);
  app.use(errorHandler(ctx.logger));

  return app;
}
