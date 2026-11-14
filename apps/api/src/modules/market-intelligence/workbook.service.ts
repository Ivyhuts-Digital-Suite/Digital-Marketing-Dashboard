import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, MARKET_LIMITS, WORKBOOK_KEY, slugify, type MarketField } from '@mp/shared';
import type { MarketBrandDto, MarketRecordDto, MarketRecordsPageDto, MarketSummaryDto, WorkbookDetailDto, WorkbookVersionDto } from '@mp/types';
import type { MarketRecordsQuery } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { safeFileName } from '../../lib/file-name';
import { UserModel } from '../users/user.model';
import { CompetitorModel } from '../intelligence/models';
import { emitIntelligenceEventSafe } from '../intelligence/events';
import { storageFor } from '../settings/runtime';
import { extractRecords, planSheet, type MappingOverrides, type ParsedRecord, type SheetPlan } from './ingest';
import { MarketRecordModel, MarketWorkbookModel, type MarketRecord, type MarketWorkbook } from './models';
import { readWorkbook, WorkbookFormatError } from './xlsx-reader';

export const MARKET_CAVEAT = 'Workbook data are dated observations from the uploaded file. They are not verified as current market facts and are never mixed with external research or AI hypotheses.';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const top = (counts: Map<string, number>, n: number) => [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
const lower = (s: string | undefined) => (s ?? '').trim();

interface UploadInput {
  fileName: string;
  data: Buffer;
  mapping?: MappingOverrides;
  /** Reprocess the stored original of this version instead of a new upload. */
  reprocessOf?: MarketWorkbook;
}

/**
 * Versioned ingestion of the Market Intelligence workbook. The original file is stored unchanged;
 * each upload (or re-mapping) creates a new version whose records carry sheet/row provenance. The
 * previous active version stays active until the new one has been imported completely, so a failed
 * or partial import never degrades the intelligence already in use.
 */
export class MarketWorkbookService {
  constructor(private readonly ctx: AppContext) {}

  private recordText(r: ParsedRecord) {
    return [r.brand, r.fields.platform, r.fields.headline, r.fields.adText, r.fields.campaign, r.fields.theme, r.fields.positioning, r.fields.notes, r.fields.category, r.fields.cta].filter(Boolean).join(' ').toLowerCase().slice(0, 4000);
  }

  private async userRefs(ids: Array<Types.ObjectId | null | undefined>) {
    const unique = [...new Set(ids.filter((i): i is Types.ObjectId => Boolean(i)).map(String))].map((i) => new Types.ObjectId(i));
    const users = unique.length ? await UserModel.find({ _id: { $in: unique } }, { name: 1 }).lean() : [];
    return new Map(users.map((u) => [String(u._id), { id: String(u._id), name: u.name }]));
  }

  private versionDto(w: MarketWorkbook, users: Map<string, { id: string; name: string }>): WorkbookVersionDto {
    return {
      id: String(w._id),
      version: w.version,
      fileName: w.fileName,
      sha256: w.sha256,
      sizeBytes: w.sizeBytes,
      status: w.status,
      active: w.active,
      counts: w.counts,
      diff: w.diff,
      failure: w.failure,
      uploadedBy: w.uploadedBy ? (users.get(String(w.uploadedBy)) ?? { id: String(w.uploadedBy), name: 'Former member' }) : null,
      uploadedAt: w.createdAt.toISOString(),
      processedAt: w.processedAt ? w.processedAt.toISOString() : null,
    };
  }

  async versions(org: Types.ObjectId): Promise<WorkbookVersionDto[]> {
    const docs = await MarketWorkbookModel.find({ organizationId: org, key: WORKBOOK_KEY }, { sheets: 0, errors: 0, mappingOverrides: 0 }).sort({ version: -1 }).limit(MARKET_LIMITS.maxVersions).lean<MarketWorkbook[]>();
    const users = await this.userRefs(docs.map((d) => d.uploadedBy));
    return docs.map((d) => this.versionDto(d, users));
  }

  async detail(org: Types.ObjectId, id: string): Promise<WorkbookDetailDto> {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('Workbook');
    const w = await MarketWorkbookModel.findOne({ _id: new Types.ObjectId(id), organizationId: org }).lean<MarketWorkbook>();
    if (!w) throw Errors.notFound('Workbook');
    const users = await this.userRefs([w.uploadedBy]);
    return { ...this.versionDto(w, users), sheets: w.sheets, errors: w.errors };
  }

  async active(org: Types.ObjectId) {
    return MarketWorkbookModel.findOne({ organizationId: org, key: WORKBOOK_KEY, active: true }).lean<MarketWorkbook>();
  }

  /** Stored original of a version (administrators; audited by the caller). */
  async original(org: Types.ObjectId, id: string) {
    const w = await MarketWorkbookModel.findOne({ _id: new Types.ObjectId(id), organizationId: org }).lean<MarketWorkbook>();
    if (!w) throw Errors.notFound('Workbook');
    const file = await (await storageFor(this.ctx, org)).get(w.storageKey);
    if (!file) throw Errors.notFound('Workbook file');
    return { file, name: w.fileName };
  }

  async upload(req: Request, org: Types.ObjectId, userId: Types.ObjectId, input: UploadInput): Promise<WorkbookDetailDto & { unchanged: boolean }> {
    const sha256 = createHash('sha256').update(input.data).digest('hex');
    const current = await this.active(org);
    if (!input.reprocessOf && current && current.sha256 === sha256 && current.status === 'READY' && !input.mapping) {
      // Re-importing the same file is a no-op (idempotent), reported as such.
      return { ...(await this.detail(org, String(current._id))), unchanged: true };
    }
    let parsed;
    try {
      parsed = readWorkbook(new Uint8Array(input.data));
    } catch (e) {
      if (e instanceof WorkbookFormatError) throw new AppError(422, 'VALIDATION_ERROR', e.message);
      throw new AppError(422, 'VALIDATION_ERROR', 'The workbook could not be read.');
    }

    const latest = await MarketWorkbookModel.findOne({ organizationId: org, key: WORKBOOK_KEY }, { version: 1 }).sort({ version: -1 }).lean();
    const version = (latest?.version ?? 0) + 1;
    const storage = await storageFor(this.ctx, org);
    const storageKey = `${String(org)}/market-workbooks/v${version}-${sha256.slice(0, 12)}.xlsx`;
    await storage.put(storageKey, input.data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const safeName = safeFileName(input.fileName, 'workbook.xlsx', 180);
    let doc: MarketWorkbook;
    try {
      [doc] = (await MarketWorkbookModel.create([{ organizationId: org, key: WORKBOOK_KEY, version, fileName: safeName, sha256, sizeBytes: input.data.length, storageKey, status: 'PROCESSING', active: false, mappingOverrides: input.mapping ?? {}, uploadedBy: userId }])) as unknown as [MarketWorkbook];
    } catch (e) {
      await storage.delete(storageKey).catch(() => undefined);
      if ((e as { code?: number }).code === 11000) throw new AppError(409, 'CONFLICT', 'Another workbook upload is in progress. Try again in a moment.');
      throw e;
    }
    const workbookId = doc._id;

    try {
      const seen = new Map<string, ParsedRecord>();
      const plans: Array<{ plan: SheetPlan; imported: number; skippedRows: number; duplicates: number; errorRows: number; warnings: string[] }> = [];
      const errors: Array<{ sheet: string; row: number; message: string }> = [];
      let all: ParsedRecord[] = [];
      for (const sheet of parsed.sheets) {
        const plan = planSheet(sheet, input.mapping?.[sheet.name]);
        const ex = extractRecords(sheet, plan, seen);
        if (all.length + ex.records.length > MARKET_LIMITS.maxRecords) throw new WorkbookFormatError(`The workbook has more than ${MARKET_LIMITS.maxRecords} records.`);
        all = all.concat(ex.records);
        errors.push(...ex.errors);
        plans.push({ plan, imported: ex.records.length, skippedRows: ex.skippedRows, duplicates: ex.duplicates, errorRows: ex.errors.length, warnings: [...plan.warnings, ...ex.warnings, ...(sheet.truncated ? [`Only the first ${100_000} rows were read.`] : [])] });
      }
      if (!all.length) throw new WorkbookFormatError('No usable rows were found. Check the sheets and column mapping.');

      const importedAt = new Date();
      for (let i = 0; i < all.length; i += 1000) {
        await MarketRecordModel.insertMany(
          all.slice(i, i + 1000).map((r) => ({ organizationId: org, workbookId, workbookVersion: version, sheet: r.sheet, row: r.row, brand: r.brand, brandKey: r.brandKey, fields: r.fields, startDate: r.startDate, endDate: r.endDate, observedAt: r.observedAt, extra: r.extra, inferred: r.inferred, fingerprint: r.fingerprint, alsoAt: r.alsoAt.slice(0, 20), searchText: this.recordText(r), importedAt })),
          { ordered: true },
        );
      }

      let diff: MarketWorkbook['diff'] = null;
      if (current) {
        const before = new Set((await MarketRecordModel.distinct('fingerprint', { organizationId: org, workbookId: current._id })) as string[]);
        const now = new Set(all.map((r) => r.fingerprint));
        let unchanged = 0;
        for (const f of now) if (before.has(f)) unchanged += 1;
        diff = { added: now.size - unchanged, removed: before.size - unchanged, unchanged, previousVersion: current.version };
      }
      const brands = new Set(all.map((r) => r.brandKey)).size;
      const counts = { records: all.length, brands, duplicates: plans.reduce((n, p) => n + p.duplicates, 0), skippedRows: plans.reduce((n, p) => n + p.skippedRows, 0), errors: errors.length };
      await MarketWorkbookModel.updateOne(
        { _id: workbookId, organizationId: org },
        { $set: { status: 'READY', active: true, processedAt: new Date(), counts, diff, errors: errors.slice(0, MARKET_LIMITS.maxErrors), sheets: plans.map(({ plan, imported, skippedRows, duplicates, errorRows, warnings }) => ({ name: plan.name, hidden: plan.hidden, skipped: plan.skipped, reason: plan.reason, headerRow: plan.headerRow, brandFromSheet: plan.brandFromSheet, columns: plan.columns, rowCount: plan.rowCount, imported, skippedRows, duplicates, errorRows, formulaCount: plan.formulaCount, warnings: warnings.slice(0, 20) })) } },
      );
      // The new version is complete: only now does it replace the active one.
      await MarketWorkbookModel.updateMany({ organizationId: org, key: WORKBOOK_KEY, _id: { $ne: workbookId }, status: 'READY' }, { $set: { active: false, status: 'SUPERSEDED' } });
      await this.ctx.audit.recordFromRequest(req, { action: input.reprocessOf ? AUDIT_ACTIONS.MARKET_WORKBOOK_REPROCESS : AUDIT_ACTIONS.MARKET_WORKBOOK_UPLOAD, resourceType: 'MarketWorkbook', resourceId: workbookId, metadata: { version, fileName: safeName, sizeBytes: input.data.length, records: counts.records, brands, sheets: parsed.sheets.length } });
      emitIntelligenceEventSafe(org, 'workbook.updated', `Workbook version ${version} imported (${counts.records} records, ${brands} brands)`, { type: 'MarketWorkbook', id: String(workbookId) });
    } catch (error) {
      await MarketRecordModel.deleteMany({ organizationId: org, workbookId });
      const message = error instanceof WorkbookFormatError ? error.message : 'The workbook could not be imported.';
      await MarketWorkbookModel.updateOne({ _id: workbookId, organizationId: org }, { $set: { status: 'FAILED', active: false, failure: message, processedAt: new Date() } });
      if (!(error instanceof WorkbookFormatError)) this.ctx.logger.error({ err: error instanceof Error ? error.name : 'unknown', workbookId: String(workbookId) }, 'Workbook import failed');
      throw new AppError(422, 'VALIDATION_ERROR', message);
    }
    return { ...(await this.detail(org, String(workbookId))), unchanged: false };
  }

  /** Re-imports the stored original of a version with a different column mapping (a new version). */
  async reprocess(req: Request, org: Types.ObjectId, userId: Types.ObjectId, id: string, mapping: MappingOverrides) {
    const w = await MarketWorkbookModel.findOne({ _id: new Types.ObjectId(id), organizationId: org }).lean<MarketWorkbook>();
    if (!w) throw Errors.notFound('Workbook');
    const stored = await (await storageFor(this.ctx, org)).get(w.storageKey);
    if (!stored) throw Errors.notFound('Workbook file');
    return this.upload(req, org, userId, { fileName: w.fileName, data: stored.data, mapping, reprocessOf: w });
  }

  // ── Queries ───────────────────────────────────────────────────────────

  private recordDto(r: MarketRecord): MarketRecordDto {
    const f = r.fields ?? {};
    return {
      id: String(r._id),
      brand: r.brand,
      brandKey: r.brandKey,
      platform: f.platform ?? null,
      headline: f.headline ?? null,
      adText: f.adText ?? null,
      format: f.format ?? null,
      creativeUrl: f.creativeUrl ?? null,
      landingUrl: f.landingUrl ?? null,
      campaign: f.campaign ?? null,
      theme: f.theme ?? null,
      cta: f.cta ?? null,
      country: f.country ?? null,
      category: f.category ?? null,
      positioning: f.positioning ?? null,
      notes: f.notes ?? null,
      startDate: r.startDate,
      endDate: r.endDate,
      observedAt: r.observedAt,
      extra: r.extra ?? {},
      inferred: r.inferred ?? [],
      provenance: { workbookVersion: r.workbookVersion, sheet: r.sheet, row: r.row, alsoAt: r.alsoAt ?? [], importedAt: r.importedAt.toISOString() },
    };
  }

  async records(org: Types.ObjectId, q: MarketRecordsQuery): Promise<MarketRecordsPageDto> {
    const w = await this.active(org);
    if (!w) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    const filter: Record<string, unknown> = { organizationId: org, workbookId: w._id };
    if (q.brand) filter.brandKey = slugify(q.brand) || q.brand;
    if (q.platform) filter['fields.platform'] = new RegExp(`^${esc(q.platform)}$`, 'i');
    if (q.sheet) filter.sheet = q.sheet;
    if (q.q) filter.searchText = new RegExp(esc(q.q.toLowerCase()));
    const [items, total] = await Promise.all([
      MarketRecordModel.find(filter).sort({ brandKey: 1, sheet: 1, row: 1 }).skip((q.page - 1) * q.pageSize).limit(q.pageSize).lean<MarketRecord[]>(),
      MarketRecordModel.countDocuments(filter),
    ]);
    return { items: items.map((r) => this.recordDto(r)), total, page: q.page, pageSize: q.pageSize };
  }

  async summary(org: Types.ObjectId): Promise<MarketSummaryDto> {
    const w = await this.active(org);
    const empty: MarketSummaryDto = { available: false, workbook: null, totals: { records: 0, brands: 0 }, brands: [], platforms: [], formats: [], themes: [], countries: [], dateSpan: { from: null, to: null }, caveat: MARKET_CAVEAT };
    if (!w) return empty;
    const rows = await MarketRecordModel.find({ organizationId: org, workbookId: w._id }, { brand: 1, brandKey: 1, fields: 1, startDate: 1, endDate: 1, observedAt: 1 }).lean<MarketRecord[]>();
    const brands = new Map<string, { brand: string; n: number; platforms: Map<string, number>; formats: Map<string, number>; themes: Map<string, number>; first: string | null; last: string | null }>();
    const platforms = new Map<string, number>();
    const formats = new Map<string, number>();
    const themes = new Map<string, number>();
    const countries = new Map<string, number>();
    let from: string | null = null;
    let to: string | null = null;
    const inc = (m: Map<string, number>, k: string | undefined) => {
      const v = lower(k);
      if (v) m.set(v.toLowerCase(), (m.get(v.toLowerCase()) ?? 0) + 1);
    };
    for (const r of rows) {
      const b = brands.get(r.brandKey) ?? { brand: r.brand ?? 'Unknown brand', n: 0, platforms: new Map(), formats: new Map(), themes: new Map(), first: null, last: null };
      b.n += 1;
      inc(b.platforms, r.fields.platform);
      inc(b.formats, r.fields.format);
      inc(b.themes, r.fields.theme);
      for (const d of [r.startDate, r.endDate, r.observedAt]) {
        if (!d) continue;
        if (!b.first || d < b.first) b.first = d;
        if (!b.last || d > b.last) b.last = d;
        if (!from || d < from) from = d;
        if (!to || d > to) to = d;
      }
      brands.set(r.brandKey, b);
      inc(platforms, r.fields.platform);
      inc(formats, r.fields.format);
      inc(themes, r.fields.theme);
      inc(countries, r.fields.country);
    }
    const competitors = await CompetitorModel.find({ organizationId: org, archivedAt: null }, { name: 1 }).lean();
    const competitorByKey = new Map(competitors.map((c) => [slugify(c.name), String(c._id)]));
    const users = await this.userRefs([w.uploadedBy]);
    const brandDtos: MarketBrandDto[] = [...brands.entries()]
      .sort((a, b) => b[1].n - a[1].n || a[1].brand.localeCompare(b[1].brand))
      .slice(0, 200)
      .map(([key, b]) => ({ brandKey: key, brand: b.brand, records: b.n, platforms: top(b.platforms, 6).map(([k]) => k), formats: top(b.formats, 6).map(([k]) => k), themes: top(b.themes, 6).map(([k]) => k), firstDate: b.first, lastDate: b.last, competitorId: competitorByKey.get(key) ?? null }));
    const named = (m: Map<string, number>, n: number) => top(m, n).map(([name, count]) => ({ name, count }));
    return { available: true, workbook: this.versionDto(w, users), totals: { records: rows.length, brands: brands.size }, brands: brandDtos, platforms: named(platforms, 12), formats: named(formats, 12), themes: named(themes, 15), countries: named(countries, 12), dateSpan: { from, to }, caveat: MARKET_CAVEAT };
  }

  /**
   * Intelligence items for the shared context (deterministic, no AI): an overview, the most relevant
   * brands with their advertising patterns and a few representative examples. Every item names the
   * workbook version, sheet/row range and import date, and says plainly that it is workbook data.
   */
  async contextItems(org: Types.ObjectId, terms: Set<string>, limit = 6) {
    const w = await this.active(org);
    if (!w) return { workbook: null, items: [] as Array<{ label: string; text: string; detail: string | null; ref: string; asOf: Date }> };
    const importedAt = w.processedAt ?? w.createdAt;
    const stamp = `Brands to Ads workbook v${w.version} (${w.fileName}), imported ${importedAt.toISOString().slice(0, 10)}. Workbook data: dated observations, not verified as current.`;
    const rows = await MarketRecordModel.find({ organizationId: org, workbookId: w._id }).sort({ brandKey: 1, sheet: 1, row: 1 }).limit(20_000).lean<MarketRecord[]>();
    const byBrand = new Map<string, MarketRecord[]>();
    for (const r of rows) byBrand.set(r.brandKey, [...(byBrand.get(r.brandKey) ?? []), r]);
    const score = (list: MarketRecord[]) => {
      if (!terms.size) return 0;
      let n = 0;
      for (const r of list) for (const t of terms) if (r.searchText.includes(t)) n += 1;
      return n;
    };
    const ranked = [...byBrand.entries()].sort((a, b) => score(b[1]) - score(a[1]) || b[1].length - a[1].length).slice(0, limit);
    const items: Array<{ label: string; text: string; detail: string | null; ref: string; asOf: Date }> = [];
    const fieldCount = (list: MarketRecord[], f: MarketField) => {
      const m = new Map<string, number>();
      for (const r of list) {
        const v = lower(r.fields[f]).toLowerCase();
        if (v) m.set(v, (m.get(v) ?? 0) + 1);
      }
      return top(m, 4).map(([k, n]) => `${k} (${n})`).join(', ');
    };
    items.push({
      label: `Workbook overview · v${w.version}`,
      text: `${w.counts.records} advertising observations across ${w.counts.brands} brands. Platforms: ${fieldCount(rows, 'platform') || 'not stated'}. Formats: ${fieldCount(rows, 'format') || 'not stated'}. Themes: ${fieldCount(rows, 'theme') || 'not stated'}. ${stamp}`,
      detail: `${w.sheets.filter((s) => !s.skipped).length} sheet(s) imported; ${w.counts.duplicates} exact duplicate row(s) merged.`,
      ref: '/intelligence/market-workbook',
      asOf: importedAt,
    });
    for (const [key, list] of ranked) {
      const name = list[0]?.brand ?? 'Unknown brand';
      const examples = list.slice(0, 3).map((r) => `[${r.sheet} row ${r.row}] ${clip([r.fields.headline, r.fields.adText].filter(Boolean).join(' — ') || r.fields.campaign || r.fields.theme || '(no text)', 220)}`);
      const dates = list.flatMap((r) => [r.startDate, r.endDate, r.observedAt].filter((d): d is string => Boolean(d))).sort();
      items.push({
        label: `${name} · workbook observations`,
        text: `${list.length} observation(s). Platforms: ${fieldCount(list, 'platform') || 'not stated'}. Formats: ${fieldCount(list, 'format') || 'not stated'}. Themes/angles: ${fieldCount(list, 'theme') || 'not stated'}. CTAs: ${fieldCount(list, 'cta') || 'not stated'}. Positioning: ${clip(lower(list.find((r) => r.fields.positioning)?.fields.positioning), 200) || 'not stated'}. Dates in the data: ${dates.length ? `${dates[0]} to ${dates[dates.length - 1]}` : 'none recorded'}. Examples: ${examples.join(' | ')}. ${stamp}`,
        detail: null,
        ref: `/intelligence/market-workbook?brand=${encodeURIComponent(key)}`,
        asOf: importedAt,
      });
    }
    return { workbook: w, items };
  }
}
