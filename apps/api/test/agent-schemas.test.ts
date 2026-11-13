import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { chatOutputSchema } from '../src/modules/chat/chat.agent';
import { blogOutputSchema, socialOutputSchema } from '../src/modules/content-studio/content.agent';
import { researchOutputSchema } from '../src/modules/ai/agents/research.agent';
import { strategyOutputSchema } from '../src/modules/ai/agents/strategy.agent';
import { toProviderJsonSchema } from '../src/modules/ai/providers/json-schema';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import { competitorOutputSchema, trendOutputSchema } from '../src/modules/intelligence/scans';
import { videoPlanOutputSchema } from '../src/modules/video/plan';

/**
 * Providers never see length/range limits (they are stripped from the JSON schema), so every
 * agent output schema must accept a structurally valid answer that ignores them — the default
 * test-provider output is exactly that. A failure here means live models can fail the same way.
 */
describe('agent output schemas accept provider-shaped output', () => {
  const schemas: Record<string, z.ZodType> = { research: researchOutputSchema, strategy: strategyOutputSchema, chat: chatOutputSchema, content_social: socialOutputSchema, content_blog: blogOutputSchema, competitor_scan: competitorOutputSchema, trend_scan: trendOutputSchema, video_plan: videoPlanOutputSchema };
  for (const [name, schema] of Object.entries(schemas)) {
    it(name, async () => {
      const res = await new TestAiProvider().generate({ model: 'm', system: '', messages: [], responseSchema: { name, schema: toProviderJsonSchema(schema) }, maxOutputTokens: 1 } as never);
      const parsed = schema.safeParse(JSON.parse(res.text));
      expect(parsed.success ? 'ok' : JSON.stringify(parsed.error.issues.slice(0, 3))).toBe('ok');
    });
  }
});
