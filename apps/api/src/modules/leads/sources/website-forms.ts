import type { Types } from 'mongoose';
import type { ConsentState } from '@mp/shared';
import type { WebsiteSubmission } from '@mp/validators';
import type { ValidationIssue } from '@mp/types';
import type { LeadSource } from '../models/lead-source.model';
import { emptyLeadInput, type LeadInput } from '../ingestion/types';

/** Minimum time a human needs to fill a form; faster submissions are treated as bots. */
export const MIN_HUMAN_FILL_MS = 1_500;

export type SpamVerdict = { spam: false } | { spam: true; reason: 'honeypot' | 'too_fast' | 'hook' };

/**
 * Spam protection hooks. The built-in checks are a honeypot field and a minimum fill time;
 * additional checks (CAPTCHA verification, IP reputation) can be registered without changing
 * the endpoint. Spam is acknowledged like a real submission so bots learn nothing.
 */
export type SpamCheck = (submission: WebsiteSubmission, context: { ip: string | null; origin: string | null }) => Promise<boolean> | boolean;

export async function checkSpam(submission: WebsiteSubmission, context: { ip: string | null; origin: string | null }, hooks: readonly SpamCheck[] = []): Promise<SpamVerdict> {
  if (submission._hp && submission._hp.trim() !== '') return { spam: true, reason: 'honeypot' };
  if (submission._elapsedMs !== undefined && submission._elapsedMs < MIN_HUMAN_FILL_MS) return { spam: true, reason: 'too_fast' };
  for (const hook of hooks) if (await hook(submission, context)) return { spam: true, reason: 'hook' };
  return { spam: false };
}

/** The browser origin must be on the form's allowlist. Server-to-server calls send no Origin. */
export function originAllowed(source: Pick<LeadSource, 'website'>, origin: string | null): boolean {
  if (!origin) return true;
  return (source.website?.allowedOrigins ?? []).includes(origin);
}

/** Validates custom fields against the form's definitions. Undefined keys are rejected. */
export function validateCustomFields(source: Pick<LeadSource, 'website'>, raw: Record<string, unknown> | undefined): { values: Record<string, string | number | boolean | null>; issues: ValidationIssue[] } {
  const definitions = source.website?.customFields ?? [];
  const values: Record<string, string | number | boolean | null> = {};
  const issues: ValidationIssue[] = [];
  const known = new Set(definitions.map((d) => d.key));
  for (const key of Object.keys(raw ?? {})) if (!known.has(key)) issues.push({ path: `body.customFields.${key}`, message: 'Unknown field' });
  for (const def of definitions) {
    const value = raw?.[def.key];
    const path = `body.customFields.${def.key}`;
    if (value === undefined || value === null || value === '') {
      if (def.required) issues.push({ path, message: `${def.label} is required` });
      continue;
    }
    switch (def.type) {
      case 'number': {
        const n = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(n)) issues.push({ path, message: 'Must be a number' });
        else values[def.key] = n;
        break;
      }
      case 'boolean':
        values[def.key] = value === true || value === 'true' || value === 'on' || value === 'yes';
        break;
      default: {
        const text = String(value).trim();
        const max = def.maxLength ?? 1000;
        if (text.length > max) issues.push({ path, message: `Must be at most ${max} characters` });
        else if (def.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) issues.push({ path, message: 'Must be an email address' });
        else if (def.type === 'url' && !/^https?:\/\/\S+$/i.test(text)) issues.push({ path, message: 'Must be an http(s) URL' });
        else values[def.key] = text;
      }
    }
  }
  return { values, issues };
}

/** Consent as given by the form: an explicit tick is GRANTED, an explicit "no" DENIED, otherwise UNKNOWN. */
export function websiteConsent(submission: WebsiteSubmission, source: Pick<LeadSource, 'website'>): LeadInput['consent'] {
  const raw = submission.consent;
  let marketing: ConsentState = 'UNKNOWN';
  let text = source.website?.consentText ?? null;
  let version: string | null = null;
  if (typeof raw === 'boolean') marketing = raw ? 'GRANTED' : 'DENIED';
  else if (typeof raw === 'string') marketing = ['true', 'on', 'yes'].includes(raw) ? 'GRANTED' : 'DENIED';
  else if (raw && typeof raw === 'object') {
    marketing = raw.marketing ? 'GRANTED' : 'DENIED';
    text = raw.text ?? text;
    version = raw.version ?? null;
  }
  return { marketing, text, version, method: raw === undefined ? 'none' : 'website_checkbox' };
}

export function websiteSubmissionToInput(submission: WebsiteSubmission, context: { sourceId: Types.ObjectId; sourceName: string; customFields: Record<string, string | number | boolean | null>; consent: LeadInput['consent']; receivedAt: Date }): LeadInput {
  const input = emptyLeadInput('WEBSITE_FORM', context.receivedAt);
  const utm = submission.utm ?? {};
  Object.assign(input, {
    sourceId: context.sourceId,
    providerLeadId: submission.submissionId ?? null,
    formName: context.sourceName,
    contact: {
      fullName: submission.fullName ?? submission.name ?? null,
      firstName: submission.firstName ?? null,
      lastName: submission.lastName ?? null,
      email: submission.email ?? null,
      phone: submission.phone ?? null,
      company: submission.company ?? null,
      jobTitle: submission.jobTitle ?? null,
      city: submission.city ?? null,
      country: submission.country ?? null,
      postalCode: submission.postalCode ?? null,
    },
    message: submission.message ?? null,
    customFields: context.customFields,
    consent: context.consent,
    landingPageUrl: submission.landingPageUrl ?? submission.pageUrl ?? null,
    referrer: submission.referrer ?? null,
    utm: {
      source: submission.utm_source ?? utm.source ?? null,
      medium: submission.utm_medium ?? utm.medium ?? null,
      campaign: submission.utm_campaign ?? utm.campaign ?? null,
      term: submission.utm_term ?? utm.term ?? null,
      content: submission.utm_content ?? utm.content ?? null,
      id: submission.utm_id ?? utm.id ?? null,
    },
    clickIds: {
      gclid: submission.gclid ?? null,
      gbraid: submission.gbraid ?? null,
      wbraid: submission.wbraid ?? null,
      fbclid: submission.fbclid ?? null,
      fbc: submission.fbc ?? null,
      fbp: submission.fbp ?? null,
      msclkid: submission.msclkid ?? null,
    },
  } satisfies Partial<LeadInput>);
  return input;
}
