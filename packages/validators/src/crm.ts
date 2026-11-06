import { z } from 'zod';
import {
  COMPANY_SIZES,
  CONSENT_STATES,
  CONTACT_STATUSES,
  CRM_LIMITS as L,
  CRM_RECORD_TYPES,
  DEAL_SOURCE_TYPES,
  DEAL_STATUSES,
  MEETING_STATUSES,
  NOTE_VISIBILITIES,
  REVENUE_RANGES,
  STAGE_CATEGORIES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  isValidCurrency,
  isValidDay,
} from '@mp/shared';
import { objectIdSchema } from './common';
import { customFieldsSchema } from './leads';

const csv = <T extends z.ZodType<unknown, string>>(item: T, max = 100) =>
  z
    .string()
    .transform((value) => value.split(',').map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(item).max(max));

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const optionalText = (max: number) => z.preprocess(blankToUndefined, text(max).optional());
const nullableText = (max: number) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), text(max).nullable().optional());
const day = z.string().refine(isValidDay, 'Must be a date (YYYY-MM-DD)');
const currency = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isValidCurrency, 'Must be an ISO 4217 currency code');
/** Decimal amount as a string ("1500.50"), parsed exactly on the server. */
const amount = z.union([z.string().trim().regex(/^\d{1,16}(\.\d{1,3})?$/, 'Must be a non-negative amount like 1500.50'), z.number().nonnegative().transform(String)]);
const timezone = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Must be an IANA time zone');
const isoDateTime = z.iso.datetime({ offset: true });
const version = z.number().int().min(0);
const tags = z.array(z.string().trim().min(1).max(L.tag)).max(L.tags);
const sortOrder = z.enum(['asc', 'desc']).default('desc');
const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(25);
const owners = csv(z.union([objectIdSchema, z.literal('unassigned'), z.literal('me')]));

const emailEntry = z.object({ value: z.string().trim().toLowerCase().max(254).pipe(z.email('Must be a valid email address')), label: optionalText(30), primary: z.boolean().optional() }).strict();
const phoneEntry = z.object({ value: z.string().trim().min(3).max(40).regex(/^[+\d\s().\-/#x]*(?:ext\.?\s*\d+)?$/i, 'Must be a phone number'), label: optionalText(30), primary: z.boolean().optional() }).strict();
const communicationPreferences = z.object({ email: z.boolean().nullable().optional(), phone: z.boolean().nullable().optional(), sms: z.boolean().nullable().optional() }).strict();
const consent = z.object({ marketing: z.enum(CONSENT_STATES), text: optionalText(2000), version: optionalText(100) }).strict();

// ── Contacts ────────────────────────────────────────────────────────────────

const contactFields = {
  firstName: optionalText(L.name),
  lastName: optionalText(L.name),
  emails: z.array(emailEntry).max(L.emails).optional(),
  phones: z.array(phoneEntry).max(L.phones).optional(),
  jobTitle: nullableText(L.title),
  companyId: objectIdSchema.nullable().optional(),
  ownerId: objectIdSchema.nullable().optional(),
  tags: tags.optional(),
  customFields: customFieldsSchema.optional(),
  communicationPreferences: communicationPreferences.optional(),
  consent: consent.optional(),
};

export const createContactSchema = z
  .object(contactFields)
  .strict()
  .refine((v) => Boolean(v.firstName || v.lastName || v.emails?.length || v.phones?.length), { message: 'Provide a name, email or phone', path: ['firstName'] });

export const updateContactSchema = z
  .object({ ...contactFields, status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(), version })
  .strict();

export const CONTACT_SORT_FIELDS = ['name', 'createdAt', 'updatedAt', 'lastActivityAt'] as const;
export const contactsQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    statuses: csv(z.enum(CONTACT_STATUSES)).optional(),
    owners: owners.optional(),
    companyId: objectIdSchema.optional(),
    tag: z.string().trim().max(L.tag).optional(),
    sort: z.enum(CONTACT_SORT_FIELDS).default('updatedAt'),
    order: sortOrder,
    page,
    limit,
  })
  .strict();

// ── Companies ───────────────────────────────────────────────────────────────

const address = z
  .object({ line1: optionalText(200), line2: optionalText(200), city: optionalText(120), region: optionalText(120), postalCode: optionalText(32), country: optionalText(120) })
  .strict();

const companyFields = {
  website: z.preprocess(blankToUndefined, z.string().trim().max(2048).optional()),
  domain: z.preprocess(blankToUndefined, z.string().trim().max(253).optional()),
  industry: nullableText(120),
  size: z.enum(COMPANY_SIZES).nullable().optional(),
  revenueRange: z.enum(REVENUE_RANGES).nullable().optional(),
  address: address.optional(),
  description: nullableText(L.description),
  ownerId: objectIdSchema.nullable().optional(),
  tags: tags.optional(),
  customFields: customFieldsSchema.optional(),
};

export const createCompanySchema = z.object({ name: text(L.name).min(1, 'Company name is required'), ...companyFields }).strict();
export const updateCompanySchema = z.object({ name: text(L.name).min(1).optional(), ...companyFields, status: z.enum(['ACTIVE', 'ARCHIVED']).optional(), version }).strict();

export const COMPANY_SORT_FIELDS = ['name', 'createdAt', 'updatedAt'] as const;
export const companiesQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    statuses: csv(z.enum(['ACTIVE', 'ARCHIVED', 'MERGED'])).optional(),
    owners: owners.optional(),
    industry: z.string().trim().max(120).optional(),
    size: z.enum(COMPANY_SIZES).optional(),
    sort: z.enum(COMPANY_SORT_FIELDS).default('name'),
    order: z.enum(['asc', 'desc']).default('asc'),
    page,
    limit,
  })
  .strict();

// ── Shared record operations ────────────────────────────────────────────────

export const mergeSchema = z.object({ sourceId: objectIdSchema, version }).strict();
export const assignmentSchema = z
  .object({ ownerId: objectIdSchema.nullable().optional(), sharedWith: z.array(objectIdSchema).max(L.sharedWith).optional(), version })
  .strict()
  .refine((v) => v.ownerId !== undefined || v.sharedWith !== undefined, { message: 'Provide ownerId or sharedWith', path: ['ownerId'] });
export const recordIdParamSchema = z.object({ id: objectIdSchema }).strict();

// ── Deals ───────────────────────────────────────────────────────────────────

const dealSource = z.object({ type: z.enum(DEAL_SOURCE_TYPES), note: optionalText(500) }).strict();

export const createDealSchema = z
  .object({
    title: text(L.title).min(1, 'Title is required'),
    description: nullableText(L.description),
    companyId: objectIdSchema.nullable().optional(),
    primaryContactId: objectIdSchema.nullable().optional(),
    contactIds: z.array(objectIdSchema).max(20).optional(),
    pipelineId: objectIdSchema.optional(),
    stageId: objectIdSchema.optional(),
    ownerId: objectIdSchema.nullable().optional(),
    amount: amount.nullable().optional(),
    currency,
    expectedCloseDate: day.nullable().optional(),
    probability: z.number().int().min(0).max(100).optional(),
    source: dealSource.optional(),
    leadIds: z.array(objectIdSchema).max(20).optional(),
    competitor: nullableText(200),
    tags: tags.optional(),
    customFields: customFieldsSchema.optional(),
  })
  .strict();

export const updateDealSchema = z
  .object({
    title: text(L.title).min(1).optional(),
    description: nullableText(L.description),
    companyId: objectIdSchema.nullable().optional(),
    primaryContactId: objectIdSchema.nullable().optional(),
    contactIds: z.array(objectIdSchema).max(20).optional(),
    amount: amount.nullable().optional(),
    currency: currency.optional(),
    expectedCloseDate: day.nullable().optional(),
    /** null resets to the stage default. */
    probability: z.number().int().min(0).max(100).nullable().optional(),
    source: dealSource.optional(),
    competitor: nullableText(200),
    tags: tags.optional(),
    customFields: customFieldsSchema.optional(),
    version,
  })
  .strict();

export const dealTransitionSchema = z
  .object({
    stageId: objectIdSchema,
    /** Move to another pipeline (the stage must belong to it). */
    pipelineId: objectIdSchema.optional(),
    actualCloseDate: day.optional(),
    lostReason: optionalText(L.lostReason),
    competitor: optionalText(200),
    note: optionalText(1000),
    version,
  })
  .strict();

export const DEAL_SORT_FIELDS = ['title', 'amount', 'expectedCloseDate', 'probability', 'createdAt', 'updatedAt'] as const;
const dealFilterShape = {
  search: z.string().trim().max(100).optional(),
  pipelineId: objectIdSchema.optional(),
  stageIds: csv(objectIdSchema).optional(),
  owners: owners.optional(),
  statuses: csv(z.enum(DEAL_STATUSES)).optional(),
  currency: currency.optional(),
  amountMin: z.string().regex(/^\d{1,16}(\.\d{1,3})?$/).optional(),
  amountMax: z.string().regex(/^\d{1,16}(\.\d{1,3})?$/).optional(),
  expectedFrom: day.optional(),
  expectedTo: day.optional(),
  companyId: objectIdSchema.optional(),
  contactId: objectIdSchema.optional(),
  includeArchived: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
};
const amountNeedsCurrency = (v: { amountMin?: string | undefined; amountMax?: string | undefined; currency?: string | undefined }, ctx: z.RefinementCtx) => {
  if ((v.amountMin || v.amountMax) && !v.currency) ctx.addIssue({ code: 'custom', path: ['currency'], message: 'Choose a currency to filter by amount' });
};
export const dealsQuerySchema = z
  .object({ ...dealFilterShape, sort: z.enum(DEAL_SORT_FIELDS).default('updatedAt'), order: sortOrder, page, limit })
  .strict()
  .superRefine(amountNeedsCurrency);
export const dealsExportQuerySchema = z.object(dealFilterShape).strict().superRefine(amountNeedsCurrency);
export const boardQuerySchema = z.object({ pipelineId: objectIdSchema.optional(), owners: owners.optional(), currency: currency.optional() }).strict();

// ── Pipelines ───────────────────────────────────────────────────────────────

const stageInput = z
  .object({
    id: objectIdSchema.optional(),
    name: text(60).min(1, 'Stage name is required'),
    category: z.enum(STAGE_CATEGORIES),
    probability: z.number().int().min(0).max(100),
    archived: z.boolean().default(false),
    requirements: z.object({ amount: z.boolean().optional(), expectedCloseDate: z.boolean().optional(), primaryContact: z.boolean().optional() }).strict().default({}),
  })
  .strict();

export const createPipelineSchema = z
  .object({
    name: text(80).min(1, 'Pipeline name is required'),
    description: nullableText(500),
    isDefault: z.boolean().optional(),
    /** Omit to start from the standard template. */
    stages: z.array(stageInput).min(3).max(30).optional(),
  })
  .strict();

export const updatePipelineSchema = z
  .object({ name: text(80).min(1).optional(), description: nullableText(500), isActive: z.boolean().optional(), isDefault: z.literal(true).optional(), version })
  .strict();

export const updateStagesSchema = z
  .object({
    /** The complete ordered list. Existing stages keep their id; removing one is not allowed (archive it). */
    stages: z.array(stageInput).min(3).max(30),
    /** Where open deals of newly archived stages go. */
    migrations: z.array(z.object({ fromStageId: objectIdSchema, toStageId: objectIdSchema }).strict()).max(30).default([]),
    version,
  })
  .strict();

// ── Tasks ───────────────────────────────────────────────────────────────────

const relatedShape = {
  contactId: objectIdSchema.nullable().optional(),
  companyId: objectIdSchema.nullable().optional(),
  dealId: objectIdSchema.nullable().optional(),
  leadId: objectIdSchema.nullable().optional(),
};

export const createTaskSchema = z
  .object({
    title: text(L.title).min(1, 'Title is required'),
    description: nullableText(L.description),
    type: z.enum(TASK_TYPES).default('GENERAL'),
    ...relatedShape,
    assignedTo: objectIdSchema.optional(),
    dueAt: isoDateTime.nullable().optional(),
    timezone: timezone.optional(),
    priority: z.enum(TASK_PRIORITIES).default('NORMAL'),
    reminderAt: isoDateTime.nullable().optional(),
    notes: nullableText(L.description),
  })
  .strict();

export const updateTaskSchema = z
  .object({
    title: text(L.title).min(1).optional(),
    description: nullableText(L.description),
    type: z.enum(TASK_TYPES).optional(),
    ...relatedShape,
    assignedTo: objectIdSchema.optional(),
    dueAt: isoDateTime.nullable().optional(),
    timezone: timezone.optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    status: z.enum(TASK_STATUSES).optional(),
    reminderAt: isoDateTime.nullable().optional(),
    notes: nullableText(L.description),
    version,
  })
  .strict();

export const tasksQuerySchema = z
  .object({
    statuses: csv(z.enum(TASK_STATUSES)).optional(),
    assignees: owners.optional(),
    due: z.enum(['overdue', 'today', 'upcoming', 'none']).optional(),
    priorities: csv(z.enum(TASK_PRIORITIES)).optional(),
    recordType: z.enum(CRM_RECORD_TYPES).optional(),
    recordId: objectIdSchema.optional(),
    sort: z.enum(['dueAt', 'createdAt', 'priority']).default('dueAt'),
    order: z.enum(['asc', 'desc']).default('asc'),
    page,
    limit,
  })
  .strict();

// ── Meetings ────────────────────────────────────────────────────────────────

const meetingFields = {
  title: text(L.title).min(1, 'Title is required'),
  description: nullableText(L.description),
  startAt: isoDateTime,
  endAt: isoDateTime,
  timezone: timezone.optional(),
  location: nullableText(300),
  meetingUrl: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().max(2048).pipe(z.url({ protocol: /^https?$/ })).nullable().optional()),
  attendeeUserIds: z.array(objectIdSchema).max(30).optional(),
  contactIds: z.array(objectIdSchema).max(30).optional(),
  companyId: objectIdSchema.nullable().optional(),
  dealId: objectIdSchema.nullable().optional(),
  leadId: objectIdSchema.nullable().optional(),
};
const endAfterStart = (v: { startAt?: string | undefined; endAt?: string | undefined }, ctx: z.RefinementCtx) => {
  if (v.startAt && v.endAt && Date.parse(v.endAt) <= Date.parse(v.startAt)) ctx.addIssue({ code: 'custom', path: ['endAt'], message: 'The end must be after the start' });
};

export const createMeetingSchema = z.object(meetingFields).strict().superRefine(endAfterStart);
export const updateMeetingSchema = z
  .object({
    ...meetingFields,
    title: meetingFields.title.optional(),
    startAt: isoDateTime.optional(),
    endAt: isoDateTime.optional(),
    status: z.enum(MEETING_STATUSES).optional(),
    notes: nullableText(L.note),
    outcome: nullableText(2000),
    version,
  })
  .strict()
  .superRefine(endAfterStart);

export const meetingsQuerySchema = z
  .object({
    from: isoDateTime.optional(),
    to: isoDateTime.optional(),
    statuses: csv(z.enum(MEETING_STATUSES)).optional(),
    mine: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    recordType: z.enum(CRM_RECORD_TYPES).optional(),
    recordId: objectIdSchema.optional(),
    order: z.enum(['asc', 'desc']).default('asc'),
    page,
    limit,
  })
  .strict();

// ── Notes & timeline ────────────────────────────────────────────────────────

const recordLink = z.object({ type: z.enum(CRM_RECORD_TYPES), id: objectIdSchema }).strict();
export const createNoteSchema = z
  .object({ content: text(L.note).min(1, 'Write something'), visibility: z.enum(NOTE_VISIBILITIES).default('RECORD'), links: z.array(recordLink).min(1).max(4) })
  .strict();
export const updateNoteSchema = z.object({ content: text(L.note).min(1), version }).strict();
export const timelineQuerySchema = z
  .object({ recordType: z.enum(CRM_RECORD_TYPES), recordId: objectIdSchema, before: isoDateTime.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) })
  .strict();

// ── Lead conversion ─────────────────────────────────────────────────────────

export const leadConversionSchema = z
  .object({
    contact: z.discriminatedUnion('mode', [z.object({ mode: z.literal('new') }).strict(), z.object({ mode: z.literal('existing'), contactId: objectIdSchema }).strict()]),
    company: z
      .discriminatedUnion('mode', [
        z.object({ mode: z.literal('none') }).strict(),
        z.object({ mode: z.literal('new'), name: text(L.name).min(1), domain: z.preprocess(blankToUndefined, z.string().trim().max(253).optional()), website: z.preprocess(blankToUndefined, z.string().trim().max(2048).optional()) }).strict(),
        z.object({ mode: z.literal('existing'), companyId: objectIdSchema }).strict(),
      ])
      .default({ mode: 'none' }),
    deal: z
      .object({
        title: text(L.title).min(1),
        pipelineId: objectIdSchema.optional(),
        stageId: objectIdSchema.optional(),
        amount: amount.nullable().optional(),
        currency,
        expectedCloseDate: day.nullable().optional(),
      })
      .strict()
      .optional(),
    ownerId: objectIdSchema.optional(),
  })
  .strict();

// ── Reports, retention ──────────────────────────────────────────────────────

const reportFilter = {
  pipelineId: objectIdSchema.optional(),
  ownerId: objectIdSchema.optional(),
  companyId: objectIdSchema.optional(),
  currency: currency.optional(),
};
const rangeRule = (v: { from?: string | undefined; to?: string | undefined }, ctx: z.RefinementCtx) => {
  if (v.from && v.to && v.from > v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
};
export const pipelineReportQuerySchema = z.object(reportFilter).strict();
export const forecastQuerySchema = z
  .object({ ...reportFilter, from: day, to: day, granularity: z.enum(['month', 'quarter']).default('month') })
  .strict()
  .superRefine(rangeRule);
export const performanceQuerySchema = z
  .object({ ...reportFilter, from: day, to: day, statuses: csv(z.enum(DEAL_STATUSES)).optional() })
  .strict()
  .superRefine(rangeRule);
export const attributionReportQuerySchema = z.object({ from: day, to: day, pipelineId: objectIdSchema.optional(), currency: currency.optional() }).strict().superRefine(rangeRule);

export const retentionPolicySchema = z
  .object({
    /** Archive active contacts with no activity and no open deal after this many months (null = never). */
    inactiveMonths: z.number().int().min(1).max(120).nullable(),
    /** Anonymize contacts that have been archived this long (null = never). */
    anonymizeAfterMonths: z.number().int().min(1).max(120).nullable(),
  })
  .strict();

export const crmExportQuerySchema = z.object({ search: z.string().trim().max(100).optional(), owners: owners.optional(), statuses: z.string().max(200).optional() }).strict();

export type CreateContactInput = z.output<typeof createContactSchema>;
export type UpdateContactInput = z.output<typeof updateContactSchema>;
export type ContactsQuery = z.output<typeof contactsQuerySchema>;
export type CreateCompanyInput = z.output<typeof createCompanySchema>;
export type UpdateCompanyInput = z.output<typeof updateCompanySchema>;
export type CompaniesQuery = z.output<typeof companiesQuerySchema>;
export type CreateDealInput = z.output<typeof createDealSchema>;
export type UpdateDealInput = z.output<typeof updateDealSchema>;
export type DealTransitionInput = z.output<typeof dealTransitionSchema>;
export type DealsQuery = z.output<typeof dealsQuerySchema>;
export type DealsExportQuery = z.output<typeof dealsExportQuerySchema>;
export type CreatePipelineInput = z.output<typeof createPipelineSchema>;
export type UpdateStagesInput = z.output<typeof updateStagesSchema>;
export type CreateTaskInput = z.output<typeof createTaskSchema>;
export type UpdateTaskInput = z.output<typeof updateTaskSchema>;
export type TasksQuery = z.output<typeof tasksQuerySchema>;
export type CreateMeetingInput = z.output<typeof createMeetingSchema>;
export type UpdateMeetingInput = z.output<typeof updateMeetingSchema>;
export type MeetingsQuery = z.output<typeof meetingsQuerySchema>;
export type CreateNoteInput = z.output<typeof createNoteSchema>;
export type LeadConversionInput = z.output<typeof leadConversionSchema>;
export type ForecastQuery = z.output<typeof forecastQuerySchema>;
export type PerformanceQuery = z.output<typeof performanceQuerySchema>;
