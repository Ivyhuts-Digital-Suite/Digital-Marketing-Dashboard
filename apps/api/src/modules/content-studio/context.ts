import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { CONTENT_SOURCE_KINDS, detectInjection, fenceUntrusted, type ContentPlatform, type ContentSourceKind, type ContentStatus, type ContextEvidenceType } from '@mp/shared';
import type { ContextAvailabilityDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { IntelligenceContextService } from '../ai/context/intelligence-context.service';
import type { AiActor } from '../ai/runtime/tenant';
import { ResearchSessionModel, type ResearchSession } from '../research/models';
import { ContentItemModel, ContentSettingsModel, type ContentSettings, type StoredSource } from './models';

export interface ContextRequest {
  type: 'SOCIAL' | 'BLOG';
  platform: string;
  format: string;
  topic: string;
  keywords?: string[];
  audienceSegmentId?: string | null | undefined;
  productItemId?: string | null | undefined;
  campaignId?: string | null | undefined;
  strategyId?: string | null | undefined;
  researchIds?: string[] | undefined;
  /** Shared research sessions (Phase 3) whose sources and findings may be cited. */
  researchSessionIds?: string[] | undefined;
  reference?: string | undefined;
  referenceUrls?: string[] | undefined;
  /** The planning brief the content is made from (member input). */
  brief?: { title: string; objective: string; audience?: string | null | undefined; keyMessages?: string[] | undefined; cta?: string | null | undefined; tone?: string | null | undefined; notes?: string | null | undefined } | undefined;
}

export interface ContextItem extends StoredSource {
  /** Text sent to the model (never stored on the content). */
  text: string;
}

export interface BuiltContext {
  items: ContextItem[];
  availability: ContextAvailabilityDto[];
  contextVersion: string;
  builtAt: Date;
  settings: ContentSettings | null;
  /** Notes about missing intelligence (shown to the member). */
  notes: string[];
  crmScope: 'ORG' | 'OWN' | 'NONE';
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Content context: the shared intelligence context (IntelligenceContextService — Brain, research,
 * strategy, analytics, recommendations, campaigns, audiences, CRM, optimization) plus the
 * content-specific sources: brand guidelines, the brief, previous approved content, member
 * reference material. Items are numbered C1…Cn for citation and stored as evidence on content.
 */
export class ContentContextBuilder {
  private readonly intelligence: IntelligenceContextService;

  constructor(ctx: AppContext) {
    this.intelligence = new IntelligenceContextService(ctx);
  }

  settings(organizationId: Types.ObjectId) {
    return ContentSettingsModel.findOne({ organizationId }).lean<ContentSettings>();
  }

  async build(actor: AiActor, req: ContextRequest): Promise<BuiltContext> {
    const org = actor.tenant.organizationId;
    const items: Array<Omit<ContextItem, 'id'>> = [];
    const availability: ContextAvailabilityDto[] = [];
    const versionParts: string[] = [];
    const add = (kind: ContentSourceKind, evidence: ContextEvidenceType, label: string, text: string, extra: Partial<StoredSource> = {}) => {
      if (!text.trim()) return;
      items.push({ kind, evidence, label: clip(label, 200), detail: extra.detail ?? null, ref: extra.ref ?? null, url: extra.url ?? null, asOf: extra.asOf ?? null, text: clip(text, 1500) });
    };
    const mark = (kind: ContentSourceKind, reason: string | null, lastUpdatedAt: Date | null = null) => {
      const count = items.filter((i) => i.kind === kind).length;
      availability.push({ kind, available: count > 0, reason: count ? null : reason, lastUpdatedAt: lastUpdatedAt?.toISOString() ?? null, items: count });
    };

    // ── Brand guidelines (content settings) ──
    const settings = await this.settings(org);
    if (settings) {
      const rules = [settings.brandVoice && `Brand voice: ${settings.brandVoice}`, settings.messagingRules.length && `Messaging rules: ${settings.messagingRules.join('; ')}`, settings.bannedPhrases.length && `Never use: ${settings.bannedPhrases.join(', ')}`, settings.requiredDisclaimer && `Required disclaimer: ${settings.requiredDisclaimer}`].filter(Boolean).join('\n');
      add('SETTINGS', 'MEMBER_INPUT', 'Brand guidelines (voice and messaging rules)', rules, { ref: '/content-studio/settings', asOf: settings.updatedAt });
      versionParts.push(`settings:${settings.version}`);
    }
    mark('SETTINGS', 'No brand guidelines saved yet.', settings?.updatedAt ?? null);

    // ── Brief ──
    if (req.brief) {
      const b = req.brief;
      add('BRIEF', 'MEMBER_INPUT', `Content brief “${clip(b.title, 80)}”`, [`Objective: ${b.objective}`, b.audience && `Audience: ${b.audience}`, b.keyMessages?.length && `Key messages: ${b.keyMessages.join(' | ')}`, b.tone && `Tone: ${b.tone}`, b.cta && `CTA: ${b.cta}`, b.notes && `Notes: ${b.notes}`].filter(Boolean).join('\n'), { asOf: new Date() });
    }
    mark('BRIEF', 'Not created from a brief.');

    // ── Shared intelligence ──
    const shared = await this.intelligence.collect(actor, req);
    for (const i of shared.items) add(i.kind, i.evidence, i.label, i.text, { detail: i.detail, ref: i.ref, url: i.url, asOf: i.asOf });
    availability.push(...shared.availability);
    versionParts.push(...shared.versionParts);

    // ── Shared research sessions (Phase 3): provider data and sourced observations, labelled as such ──
    if (req.researchSessionIds?.length) {
      const sessions = await ResearchSessionModel.find({ organizationId: org, _id: { $in: req.researchSessionIds.slice(0, 6) } }, { sources: 1, findings: 1, title: 1, dataAsOf: 1 }).lean<ResearchSession[]>();
      for (const sess of sessions) {
        const urlOf = (ids: string[]) => sess.sources.find((x) => ids.includes(x.id) && x.url)?.url ?? null;
        for (const f of sess.findings.slice(0, 20)) {
          if (f.aiGenerated || f.kind === 'INFERENCE' || f.kind === 'RECOMMENDATION') continue;
          const evidence: ContextEvidenceType = f.kind === 'VERIFIED_FACT' ? 'VERIFIED_FACT' : 'EXTERNAL_RESEARCH';
          const note = f.kind === 'PROVIDER_METRIC' ? ' [provider-reported, not independently verified]' : f.kind === 'OBSERVATION' ? ' [what a source says]' : '';
          add('RESEARCH', evidence, `Research “${clip(sess.title, 60)}”: ${clip(f.text, 90)}`, `${f.text}${note}`, { ref: `research-session:${String(sess._id)}:${f.id}`, url: urlOf(f.sourceIds), asOf: sess.dataAsOf });
        }
        for (const src of sess.sources.filter((x) => x.url && x.type === 'WEB' && !x.flagged).slice(0, 6)) add('RESEARCH', 'EXTERNAL_RESEARCH', `Source: ${clip(src.title, 100)}`, src.excerpt ?? src.title, { ref: `research-session:${String(sess._id)}:${src.id}`, url: src.url, asOf: sess.dataAsOf });
      }
      versionParts.push(...sessions.map((s) => `rs:${String(s._id)}:${s.dataAsOf?.getTime() ?? 0}`));
    }

    // ── Previous content (consistency, avoid repetition) ──
    const previous = await ContentItemModel.find({ organizationId: org, archivedAt: null, platform: req.platform as ContentPlatform, status: { $in: ['APPROVED', 'SCHEDULED', 'PUBLISHED'] as ContentStatus[] } }, { title: 1, body: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(5).lean();
    for (const p of previous) add('CONTENT_HISTORY', 'MEMBER_INPUT', `Approved content: ${p.title}`, String((p.body as { hook?: string; seoTitle?: string }).hook ?? (p.body as { seoTitle?: string }).seoTitle ?? p.title), { ref: `/content-studio/${p._id}`, asOf: p.updatedAt });
    mark('CONTENT_HISTORY', 'No approved content on this platform yet.', previous[0]?.updatedAt ?? null);
    availability.push({ kind: 'CONTENT_PERFORMANCE', available: false, reason: 'No organic content performance data source is integrated yet.', lastUpdatedAt: null, items: 0 });

    // ── Member-provided reference material (untrusted) ──
    if (req.reference) {
      const flagged = detectInjection(req.reference).length > 0;
      add('REFERENCE', 'MEMBER_INPUT', `Reference material provided by the member${flagged ? ' (instruction-like text removed)' : ''}`, req.reference, { asOf: new Date() });
    }
    for (const url of req.referenceUrls ?? []) add('REFERENCE', 'MEMBER_INPUT', 'Reference URL provided by the member (not fetched or verified)', url, { url, asOf: new Date() });
    mark('REFERENCE', 'No reference material provided.');

    const numbered: ContextItem[] = items.map((it, i) => ({ id: `C${i + 1}`, ...it }));
    const contextVersion = createHash('sha256').update([...versionParts, ...numbered.map((i) => `${i.kind}:${i.ref ?? ''}:${i.asOf?.getTime() ?? 0}`)].join('|')).digest('hex').slice(0, 16);
    const order = (k: ContentSourceKind) => CONTENT_SOURCE_KINDS.indexOf(k);
    return { items: numbered, availability: availability.sort((a, b) => order(a.kind) - order(b.kind)), contextVersion, builtAt: new Date(), settings, notes: shared.notes, crmScope: shared.crmScope };
  }

  static promptBlock(ctx: BuiltContext, boundary: string): string {
    const body = ctx.items.map((i) => `${i.id} [${i.kind} · ${i.evidence.toLowerCase().replace(/_/g, ' ')}${i.asOf ? ` · as of ${i.asOf.toISOString().slice(0, 10)}` : ''}${i.url ? ` · ${i.url}` : ''}] ${i.label}\n${i.text}`).join('\n\n');
    return fenceUntrusted('content-context', body || 'No organization intelligence is available.', boundary, 45_000).text;
  }
}

export const toStoredSources = (items: ContextItem[]): StoredSource[] => items.map(({ text: _t, ...s }) => s);
