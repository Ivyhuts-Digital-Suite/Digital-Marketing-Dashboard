# Unified marketing intelligence (M13)

One evidence foundation shared by research, strategy, content, video, the Command Center and
Marketing Chat. Nothing in this layer invents data: every finding carries its provenance, and a
missing provider is shown as unavailable instead of being filled with generated text.

## Sources

| Source | Where it comes from | Module |
|---|---|---|
| Marketing Brain | Organization knowledge (business, products, audiences, competitors, positioning) | `ai/brain` (M6) |
| Historical campaign intelligence | Synced Google/Meta performance (M3) + CRM leads and outcomes (M4/M5), via `InsightsService.funnel` | `intelligence/campaign-intelligence.service.ts` |
| Audience intelligence | Lead segments (M8) | `analytics` (M8) |
| Saved research | Research Agent outputs with sources (M6) | `ai/agents/research.agent.ts` |
| Competitor intelligence | Public web sources (search provider) and the Meta Ad Library; stored as append-only snapshots | `intelligence/scans.ts`, `intelligence/ad-library.ts` |
| Brands to Ads workbook | Uploaded, versioned workbook; dated observations by brand, never verified current facts ([MARKET_WORKBOOK.md](MARKET_WORKBOOK.md)) | `market-intelligence` |
| Market trends | Web search; a trend needs **at least two dated sources** (`TREND_MIN_SOURCES`) and goes stale after 60 days | `intelligence/scans.ts` |

All sources are assembled by the existing `ai/context/intelligence-context.service.ts` (extended,
not replaced) and by `intelligence/strategy-evidence.ts` for strategies (evidence id prefixes
`F` facts, `K` knowledge, `T` trends, `A` audiences).

## Provenance contract

Every finding, snapshot item and trend source records (`packages/shared/src/ai/intelligence.ts`):
evidence type (verified fact · calculation from your data · external research · hypothesis),
`sourceKind`, `url`, `retrievedAt`, `publishedAt` (when known), verification state, confidence and
the period it covers. The UI shows these as badges and dates; "Why am I seeing this?" opens the
full explanation: what happened, why, evidence, what to do next, limitations.

Campaign findings keep **platform-reported** figures and **CRM** figures apart and always state the
attribution limitation.

## Change events (data flow, no AI chains)

`emitIntelligenceEvent` (`intelligence/events.ts`) records a change and flags dependent work:

| Event | Emitted by | Flags |
|---|---|---|
| `performance.synced` | performance sync | strategies |
| `brain.updated` | Marketing Brain changes | strategies, briefs |
| `research.updated` | research agent | strategies, briefs |
| `competitor.updated` | competitor scan / Ad Library sync | strategies, briefs |
| `trend.updated` | trend scan | strategies, briefs |
| `strategy.accepted` | strategy review | briefs built on other revisions of the same strategy |
| `content.published` | publication record | — (history only) |

Rules: events are deduplicated per type and reference for 10 minutes; flags are **markers only**
("potentially outdated" with the reasons) — approved outputs are never rewritten and **no AI work
is started**. A person clears the flag (`POST /intelligence/outdated/:kind/:id/clear`) or
regenerates; refreshing brief evidence clears it automatically. Events expire after 180 days.

## Competitors

- Up to 25 per organization; create manually or import from Marketing Brain competitor entries.
- **Scan public sources** (AI task `COMPETITOR_SCAN`) needs a web search provider
  (`RESEARCH_SEARCH_PROVIDER` + key) and an AI provider. Results are cached 24 h; 3 scans per
  competitor per day. Each scan creates a snapshot; the diff with the previous snapshot is shown.
- **Meta Ad Library** (`POST /competitors/:id/ads`, now a background collection run; see `docs/COMPETITOR_INTELLIGENCE.md`) needs `META_AD_LIBRARY_ACCESS_TOKEN`. Meta only
- **Analyse stage** (`/workflow/analyse`): one read model joining ad metrics, CRM outcomes, the AI analysis and the competitor analysis, with a derived life cycle and a data-coverage panel. See `docs/ANALYSE.md`.
- **Strategise stage** (`/workflow/strategise`): strategies are generated and reassessed automatically through one decision path (eligibility, dedup, throttle, lock); people review and approve. See `docs/STRATEGISE.md`.
- **UX redesign** (design system, shared components, what was and was not redesigned): `docs/UX_REDESIGN.md`.
  returns ads for political/issue ads globally and for all ads delivered in the EU/UK; the token
  needs a Meta developer account with completed identity verification.
- Snapshots are append-only (`appendOnlyPlugin`).

## Trends

`POST /trends/scan` (AI task `TREND_SCAN`, 5 per day, max 8 trends per scan). The scan fails with
an explanation when fewer than two dated sources are found in the window. A proposed trend needs at
least two dated sources from **different sites**; otherwise it is **rejected** and listed with the
reason on the scan — never stored. Trend statuses: Active, Watch, Stale (after 60 days without new
evidence), Dismissed; members with `intelligence:manage` can change them.

## API (`/api/v1/intelligence`)

`GET /status` · `GET /events` · `GET /campaigns?days=` · `GET /command-center` ·
`GET|POST /competitors` · `POST /competitors/import` · `GET|PATCH /competitors/:id` ·
`POST /competitors/:id/scan` (202) · `POST /competitors/:id/ads` · `GET /trends` ·
`POST /trends/scan` (202) · `PATCH /trends/:id` · `POST /outdated/:kind/:id/clear`.

Scans: 6 requests per member per minute. Permissions: `intelligence:read`, `intelligence:manage`
(+ `ai:use` for scans). See [RBAC.md](RBAC.md).

## Verification status

Tested with the deterministic test provider, mocked search and mocked Ad Library responses.
**No live search provider, Ad Library token or AI provider was configured, so live scans were not
verified.**
