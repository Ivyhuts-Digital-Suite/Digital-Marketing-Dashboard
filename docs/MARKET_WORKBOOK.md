# Market Intelligence workbook — "Brands to Ads" (M14)

`/intelligence/market-workbook` turns the organization's *Brands to Ads* `.xlsx` into a reusable,
versioned intelligence source. It is **not** pasted into prompts: its rows become structured records that
the Research Agent context, Strategy Engine, Content Studio and Marketing Chat read through the shared
intelligence context.

> **The real workbook was not available when this was built.** Everything below was developed and tested with
> synthetic fixtures. Column names are auto-mapped from common headers and can be corrected in the dashboard.
> Upload the real file as an administrator and review the per-sheet import report before relying on it.

## Import pipeline

1. **Upload** (administrators; raw `.xlsx` body, ≤ 25 MB, 10 uploads/min). The original is stored unchanged in
   object storage with its SHA-256 and is downloadable by administrators.
2. **Read** (`xlsx-reader.ts`, `fflate` + `saxes`): zip-bomb and size limits, macro-enabled files and corrupt or
   encrypted archives refused, XML parsed without entity resolution. Cached values are read; formulas are
   counted and reported but **never evaluated** (formulas without a stored result import as empty, with a warning).
   Date-formatted cells become ISO dates; hidden sheets are imported and flagged.
3. **Plan each sheet** (`ingest.ts`): the header row is detected (title rows above it are fine), headers are
   matched to canonical fields by synonym (brand, platform, headline, ad text, format, creative/landing URL,
   campaign, theme, CTA, country, start/end/observed dates, category, positioning, notes). Unrecognized columns are
   kept as **extra data** under their original header — nothing is dropped. Duplicate matches keep the first
   column and warn. Overrides per sheet/column (or header row, or "use the sheet name as brand") can be applied
   in the dashboard and re-imported.
4. **Extract records.** Blank rows and brand-only heading rows are skipped and counted; unreadable rows are
   listed with their row number. A brand typed once above a block (merged cells) is carried down and the record is
   marked **inferred**. A sheet without a brand column uses its name (flagged). Dates such as `03/04/2025` are
   **never guessed** — they are kept as written in extra data with a warning.
5. **Deduplicate without destroying examples.** Records with the same brand, platform, headline, ad text, creative
   link, campaign and start date collapse into one that remembers every other sheet/row where it appeared.
   Distinct ads of the same brand are always kept apart.
6. **Version.** Each upload creates the next version. The previous active version stays active until the new one
   is imported completely; a failed or empty import leaves it untouched and is recorded as FAILED (its partial
   records removed). Uploading the same file again is a no-op. A new version reports added/removed/unchanged
   records against the previous one. Earlier versions and their records are kept for history.
7. **Re-process** with a corrected column mapping creates a new version from the stored original.

Every record keeps: workbook version, sheet, row, import time, fingerprint, inferred fields and extra columns.

## How the workbook is used

| Consumer | How |
|---|---|
| Shared intelligence context (`WORKBOOK` source) | An overview plus the most relevant brands (patterns, platforms, formats, themes, CTAs, positioning, three examples with `[sheet row n]`) |
| Strategy Engine | Evidence prefix **W** (workbook observations), alongside F/K/T/A |
| Content Studio / video planning | Reaches them through the same context |
| Marketing Chat | Tool `get_market_workbook`; claims from it use the **Workbook data (dated, unverified)** kind — never "Verified data" or "External research" |
| Command Center | Workbook status; attention item when none is imported |
| Change events | `workbook.updated` marks dependent strategies and briefs as potentially outdated (no AI work starts) |

**Provenance rule.** Workbook items are labeled with the version, file name and import date and carry the evidence
type *unverified fact*. They are dated observations from a file, **not verified current market facts**, and are
never mixed with external research or AI hypotheses. Generated content never becomes a workbook fact.

Competitor **scans** deliberately do not receive workbook items, so scan observations stay tied to the public
sources they retrieved.

## API (`/api/v1/market-intelligence`)

`GET /summary` · `GET /records?brand&platform&sheet&q&page&pageSize` · `GET /workbooks` · `GET /workbooks/:id` ·
`POST /workbooks` (admin, raw `.xlsx`, header `X-File-Name`) · `POST /workbooks/:id/reprocess {mapping}` (admin) ·
`GET /workbooks/:id/download` (admin, audited). Reading needs `intelligence:read`.

## Limits

100,000 records, 30 sheets, 200 columns, 5,000 characters per cell. The import runs in the API process; very
large workbooks take seconds. Per-brand matching to competitor profiles is by name only.
