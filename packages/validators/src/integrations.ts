import { z } from 'zod';
import { INTEGRATION_PROVIDERS } from '@mp/shared';
import { objectIdSchema } from './common';

export const integrationProviderSchema = z.enum(INTEGRATION_PROVIDERS);

export const integrationIdParamSchema = z.object({ integrationId: objectIdSchema }).strict();

/** `GET /integrations/:provider/accounts` — optionally narrowed to one connection. */
export const listProviderAccountsQuerySchema = z.object({ integrationId: objectIdSchema.optional() }).strict();

/**
 * Replaces the selection for one connection: listed accounts become selected, every other
 * account of that connection is deselected. An empty list deselects everything.
 */
export const selectAccountsSchema = z
  .object({
    integrationId: objectIdSchema,
    accountIds: z.array(objectIdSchema).max(500, 'Select at most 500 accounts at once'),
  })
  .strict();

export const requestSyncSchema = z
  .object({
    integrationId: objectIdSchema,
    /** Limit the sync to these selected accounts; all selected accounts when omitted. */
    accountIds: z.array(objectIdSchema).max(500).optional(),
    /** `accounts` re-runs account discovery; `resources` syncs campaign metadata (default). */
    scope: z.enum(['accounts', 'resources']).default('resources'),
  })
  .strict();

/**
 * OAuth redirect parameters. Unknown parameters are tolerated (providers add their own,
 * e.g. Google's `scope`/`authuser`, Meta's `#_=_`), but every value we read is bounded.
 */
export const oauthCallbackQuerySchema = z.object({
  state: z.string().min(16).max(256).regex(/^[A-Za-z0-9_-]+$/).optional(),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(256).optional(),
  error_description: z.string().max(1024).optional(),
  error_reason: z.string().max(256).optional(),
});

export type SelectAccountsInput = z.infer<typeof selectAccountsSchema>;
export type RequestSyncInput = z.infer<typeof requestSyncSchema>;
export type OAuthCallbackQuery = z.infer<typeof oauthCallbackQuerySchema>;
