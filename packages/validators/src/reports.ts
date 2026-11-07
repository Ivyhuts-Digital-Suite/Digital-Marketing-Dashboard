import { z } from 'zod';
import { CHAT_LIMITS, INTEGRATION_PROVIDERS, isValidDay, isValidTimeZone, MAX_REPORT_RECIPIENTS, REPORT_FORMATS, REPORT_FREQUENCIES, REPORT_RANGE_PRESETS, REPORT_SECTIONS } from '@mp/shared';
import { objectIdSchema } from './common';

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const optionalText = (max: number) => z.preprocess(blankToUndefined, text(max).optional());
const day = z.string().refine(isValidDay, 'Must be a date (YYYY-MM-DD)');
const version = z.number().int().min(0);

/** What a report contains. Used for previews, exports, saved definitions and schedules. */
export const reportConfigSchema = z
  .object({
    title: text(150).min(1, 'Name the report'),
    sections: z.array(z.enum(REPORT_SECTIONS)).min(1, 'Choose at least one section').max(REPORT_SECTIONS.length),
    rangePreset: z.enum([...REPORT_RANGE_PRESETS, 'custom']),
    from: day.optional(),
    to: day.optional(),
    compare: z.boolean().default(true),
    providers: z.array(z.enum(INTEGRATION_PROVIDERS)).max(2).optional(),
    currency: z.preprocess(blankToUndefined, z.string().regex(/^[A-Z]{3}$/, 'Must be a 3-letter currency code').optional()),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.rangePreset !== 'custom') return;
    if (!v.from || !v.to) return ctx.addIssue({ code: 'custom', path: ['from'], message: 'from and to are required for a custom range' });
    if (v.from > v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
    if ((Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) / 86_400_000 > 366) ctx.addIssue({ code: 'custom', path: ['from'], message: 'The range can be at most 366 days' });
  });

export const reportExportQuerySchema = z.object({ format: z.enum(['pdf', 'csv']) }).strict();

export const reportDefinitionCreateSchema = z.object({ config: reportConfigSchema, description: optionalText(500) }).strict();
export const reportDefinitionUpdateSchema = z.object({ config: reportConfigSchema.optional(), description: z.preprocess((v) => (v === '' ? null : v), text(500).nullable()).optional(), version }).strict();

const scheduleFields = {
  name: text(150).min(1, 'Name the schedule'),
  config: reportConfigSchema,
  frequency: z.enum(REPORT_FREQUENCIES),
  hour: z.number().int().min(0).max(23),
  dayOfWeek: z.number().int().min(0).max(6).nullable().default(null),
  dayOfMonth: z.number().int().min(1).max(28).nullable().default(null),
  timezone: z.string().max(64).refine(isValidTimeZone, 'Unknown time zone'),
  recipientIds: z.array(objectIdSchema).min(1, 'Add at least one recipient').max(MAX_REPORT_RECIPIENTS),
  formats: z.array(z.enum(REPORT_FORMATS)).min(1).max(2),
  enabled: z.boolean().default(true),
};
const scheduleRules = (v: { frequency?: string; dayOfWeek?: number | null; dayOfMonth?: number | null; config?: { rangePreset: string } }, ctx: z.RefinementCtx) => {
  if (v.frequency === 'WEEKLY' && (v.dayOfWeek === null || v.dayOfWeek === undefined)) ctx.addIssue({ code: 'custom', path: ['dayOfWeek'], message: 'Choose a weekday' });
  if (v.frequency === 'MONTHLY' && (v.dayOfMonth === null || v.dayOfMonth === undefined)) ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: 'Choose a day of the month' });
  if (v.config?.rangePreset === 'custom') ctx.addIssue({ code: 'custom', path: ['config', 'rangePreset'], message: 'Scheduled reports need a relative range (e.g. last 7 days)' });
};
export const reportScheduleCreateSchema = z.object(scheduleFields).strict().superRefine(scheduleRules);
export const reportScheduleUpdateSchema = z.object({ ...scheduleFields, version }).strict().superRefine(scheduleRules);
export const reportListQuerySchema = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25), scheduleId: objectIdSchema.optional() }).strict();

// ── Chat ─────────────────────────────────────────────────────────────────────

export const chatMessageSchema = z.object({ content: text(CHAT_LIMITS.maxMessageChars).min(1, 'Type a question') }).strict();
export const chatConversationCreateSchema = z.object({ content: text(CHAT_LIMITS.maxMessageChars).min(1).optional() }).strict();

export type ReportConfigInput = z.output<typeof reportConfigSchema>;
export type ReportScheduleInput = z.output<typeof reportScheduleCreateSchema>;
