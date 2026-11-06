import { model, Schema, type Types } from 'mongoose';
import { COMPANY_SIZES, COMPANY_STATUSES, REVENUE_RANGES, type CompanySize, type CompanyStatus, type RevenueRange } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * A business. The normalized domain is unique per organization (the database rejects a
 * second company with the same domain); names only produce possible-duplicate hints.
 * Company data is entered by members or taken from converted leads — never enriched from
 * external sources.
 */
export interface Company {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  normalizedName: string | null;
  searchName: string;
  domain: string | null;
  website: string | null;
  industry: string | null;
  size: CompanySize | null;
  revenueRange: RevenueRange | null;
  address: { line1: string | null; line2: string | null; city: string | null; region: string | null; postalCode: string | null; country: string | null };
  description: string | null;
  ownerId: Types.ObjectId | null;
  sharedWith: Types.ObjectId[];
  status: CompanyStatus;
  tags: string[];
  customFields: Record<string, string | number | boolean | null>;
  source: { type: 'LEAD' | 'MANUAL'; leadId: Types.ObjectId | null };
  /** Domain held by a merged company (its own `domain` is cleared to free the unique key). */
  mergedDomain: string | null;
  mergedIntoId: Types.ObjectId | null;
  archivedAt: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const str = { type: String, default: null };

const companySchema = createSchema<Company>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, maxlength: 200 },
    normalizedName: str,
    searchName: { type: String, required: true },
    domain: str,
    website: str,
    industry: str,
    size: { type: String, enum: [...COMPANY_SIZES, null], default: null },
    revenueRange: { type: String, enum: [...REVENUE_RANGES, null], default: null },
    address: {
      type: new Schema({ line1: str, line2: str, city: str, region: str, postalCode: str, country: str }, { _id: false }),
      default: () => ({}),
    },
    description: str,
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    sharedWith: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
    status: { type: String, enum: COMPANY_STATUSES, default: 'ACTIVE' },
    tags: { type: [String], default: [] },
    customFields: { type: Schema.Types.Mixed, default: () => ({}) },
    source: {
      type: new Schema({ type: { type: String, enum: ['LEAD', 'MANUAL'], default: 'MANUAL' }, leadId: { type: Schema.Types.ObjectId, ref: 'Lead', default: null } }, { _id: false }),
      default: () => ({}),
    },
    mergedDomain: str,
    mergedIntoId: { type: Schema.Types.ObjectId, ref: 'Company', default: null },
    archivedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);

companySchema.plugin(tenantGuardPlugin);
companySchema.index({ organizationId: 1, domain: 1 }, { unique: true, name: 'unique_company_domain', partialFilterExpression: { domain: { $type: 'string' } } });
companySchema.index({ organizationId: 1, normalizedName: 1 });
companySchema.index({ organizationId: 1, status: 1, searchName: 1 });
companySchema.index({ organizationId: 1, ownerId: 1, status: 1 });
companySchema.index({ organizationId: 1, sharedWith: 1 });

export const CompanyModel = model<Company>('Company', companySchema);
