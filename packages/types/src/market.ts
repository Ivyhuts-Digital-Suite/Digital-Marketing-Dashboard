import type { MarketField, WorkbookStatus } from '@mp/shared';
import type { IsoDate } from './domain';

export interface WorkbookColumnDto {
  index: number;
  header: string;
  field: MarketField | null;
  source: 'auto' | 'manual' | 'none';
  samples: string[];
}

export interface WorkbookSheetDto {
  name: string;
  hidden: boolean;
  skipped: boolean;
  reason: string | null;
  headerRow: number | null;
  brandFromSheet: boolean;
  columns: WorkbookColumnDto[];
  rowCount: number;
  imported: number;
  skippedRows: number;
  duplicates: number;
  errorRows: number;
  formulaCount: number;
  warnings: string[];
}

export interface WorkbookVersionDto {
  id: string;
  version: number;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  status: WorkbookStatus;
  active: boolean;
  counts: { records: number; brands: number; duplicates: number; skippedRows: number; errors: number };
  diff: { added: number; removed: number; unchanged: number; previousVersion: number | null } | null;
  failure: string | null;
  uploadedBy: { id: string; name: string } | null;
  uploadedAt: IsoDate;
  processedAt: IsoDate | null;
}

export interface WorkbookDetailDto extends WorkbookVersionDto {
  sheets: WorkbookSheetDto[];
  errors: Array<{ sheet: string; row: number; message: string }>;
}

export interface MarketRecordDto {
  id: string;
  brand: string | null;
  brandKey: string;
  platform: string | null;
  headline: string | null;
  adText: string | null;
  format: string | null;
  creativeUrl: string | null;
  landingUrl: string | null;
  campaign: string | null;
  theme: string | null;
  cta: string | null;
  country: string | null;
  category: string | null;
  positioning: string | null;
  notes: string | null;
  startDate: string | null;
  endDate: string | null;
  observedAt: string | null;
  extra: Record<string, string>;
  inferred: MarketField[];
  /** Where this observation comes from in the workbook. */
  provenance: { workbookVersion: number; sheet: string; row: number; alsoAt: Array<{ sheet: string; row: number }>; importedAt: IsoDate };
}

export interface MarketBrandDto {
  brandKey: string;
  brand: string;
  records: number;
  platforms: string[];
  formats: string[];
  themes: string[];
  firstDate: string | null;
  lastDate: string | null;
  /** Competitor profile with the same name, when one exists. */
  competitorId: string | null;
}

export interface MarketSummaryDto {
  /** False until a workbook version has been imported successfully. */
  available: boolean;
  workbook: WorkbookVersionDto | null;
  totals: { records: number; brands: number };
  brands: MarketBrandDto[];
  platforms: Array<{ name: string; count: number }>;
  formats: Array<{ name: string; count: number }>;
  themes: Array<{ name: string; count: number }>;
  countries: Array<{ name: string; count: number }>;
  dateSpan: { from: string | null; to: string | null };
  /** Plain-language reminder shown wherever workbook data appears. */
  caveat: string;
}

export interface MarketRecordsPageDto {
  items: MarketRecordDto[];
  total: number;
  page: number;
  pageSize: number;
}
