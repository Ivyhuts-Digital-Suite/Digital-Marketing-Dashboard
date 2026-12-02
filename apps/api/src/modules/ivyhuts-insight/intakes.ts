import type { Types } from 'mongoose';
import { IntakeRecordModel, type IntakeRecord } from '../research/models';
import { intakeLabel } from './recommend.service';
import { countryId, InsightQueryService } from './query.service';

/**
 * Intake information for opportunity discovery: what people recorded, plus the typical windows synchronized from
 * Ivyhuts Insight. Insight windows are always treated as estimates (a month window, never a date), so an official
 * record entered by a person wins over them.
 */
export async function loadIntakeRows(org: Types.ObjectId, countryKeys: string[]): Promise<IntakeRecord[]> {
  const recorded = await IntakeRecordModel.find({ organizationId: org, countryKey: { $in: countryKeys } }).sort({ monthFrom: 1 }).lean<IntakeRecord[]>();
  const market = countryKeys.length ? await new InsightQueryService().market(org) : null;
  if (!market) return recorded;
  const synced: IntakeRecord[] = [];
  for (const key of countryKeys) {
    for (const r of market.intakeRecords()) {
      const months = Array.isArray(r.data.startMonths) ? (r.data.startMonths as number[]) : [];
      if (!r.country || !months.length || countryId(r.country) !== countryId(key)) continue;
      const source = (r.data.sources as Array<{ url?: string | null; title?: string | null }> | undefined)?.find((s) => s.url);
      synced.push({
        _id: r._id!, organizationId: org, country: r.country, countryKey: key, university: null, program: null, name: intakeLabel(String(r.data.intakeName)), kind: 'INFERRED_SEASONAL',
        monthFrom: months[0]!, monthTo: months.at(-1)!, startDate: null, applicationDeadline: null, sourceUrl: source?.url ?? null, sourceTitle: source?.title ?? null,
      } as unknown as IntakeRecord);
    }
  }
  return [...recorded, ...synced];
}
