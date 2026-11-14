# Content Studio

Content Studio is where the team plans, creates, reviews and schedules marketing content. Every content item keeps its business objective, target audience, strategy reference and the evidence it was built on. AI generation runs through the shared AI orchestrator, so the existing budgets, rate limits, permission re-checks, retries and recovery apply. When no AI provider is configured, generation is refused with a reason. Briefs, manual drafting, review, approval and scheduling keep working.

Content Studio never publishes to an external platform. "Published" means a member recorded that the content was posted elsewhere.

Backend: `apps/api/src/modules/content-studio/`. Frontend: `apps/web/src/features/content-studio/` and the routes under `/content-studio`.

## Concepts

| Concept | Model | Purpose |
|---|---|---|
| Brief | `ContentBrief` | The planning record: objective, purpose, audience (text and/or audience segment), platform and format, campaign, strategy, product, research, key messages, tone, CTA, keywords, notes. Holds an **evidence snapshot**. Status DRAFT → READY, can be archived. |
| Content item | `ContentItem` | A social post, carousel, reel script, story, text post or blog article. Holds the body plus lineage: `objective`, `audience`, `strategyId`, `audienceSegmentId`, `briefId`, `collectionIds`, `evidence`, and `generation` metadata (provider, model, execution, context version, sources, notes). |
| Version | `ContentVersion` (append-only) | Snapshot on creation, manual save, generation, section regeneration, variations and restore. Autosaves do **not** create versions. |
| Review event | `ContentReview` (append-only) | Lifecycle and approval history: created, edited, submitted, approved, changes requested, rejected, reopened, scheduled, published, archived, restored, comments. |
| Generation run | `ContentGenerationRun` | One AI request (generate, regenerate a section, variations), linked to its `AiTask`. |
| Collection | `ContentCollection` | A named group of items (campaign kit, series, theme). Names are unique per organization, case-insensitive. Deleting a collection keeps its items. |
| Calendar entry | `ContentCalendarEntry` | An internal calendar slot: a scheduled item, or a planned slot without content yet. |
| Brand guidelines | `ContentSettings` | Brand voice, messaging rules, banned phrases, required disclaimer, default CTA and language, always-include hashtags, posting cadence, time zone. Used by every brief and generation. |
| Asset | `ContentAsset` | Image or video prompt (`PROMPT_ONLY`). No media generation provider is integrated. |

All models are organization-scoped and use `tenantGuardPlugin`; `test/tenant-guard-coverage.test.ts` enforces this.

## Shared intelligence context

`apps/api/src/modules/ai/context/intelligence-context.service.ts` (`IntelligenceContextService`) collects relevant intelligence the member is allowed to read:

- Marketing Brain profile and items (verified, unverified, AI hypothesis, research-backed)
- Research findings (sourced live research keeps its URL; model knowledge is labeled as a hypothesis)
- Strategy (accepted strategies are approved plans)
- Latest Analytics Intelligence findings
- Accepted recommendations
- Campaign performance (platform-reported, campaign-level)
- Audience Intelligence (segments, flagged lead segments, efficient platform audiences)
- CRM aggregates (organization-wide or "your records only", depending on CRM visibility)
- Optimization findings

The service is deterministic and read-only: it makes no AI calls and writes nothing to those modules. A source the member cannot access is reported as unavailable with a reason, and is never read. Every item carries an evidence type from the shared vocabulary in `packages/shared/src/ai/intelligence.ts`:

`VERIFIED_FACT`, `UNVERIFIED_FACT`, `CALCULATION`, `EXTERNAL_RESEARCH`, `APPROVED_PLAN`, `ESTIMATE`, `AI_HYPOTHESIS`, `MEMBER_INPUT`

Only `VERIFIED_FACT`, `CALCULATION` and `EXTERNAL_RESEARCH` (with a retrieved URL) may support numbers in generated content.

`content-studio/context.ts` (`ContentContextBuilder`) is a thin adapter over the shared service. It adds the content-specific sources: brand guidelines, the brief, previous approved content and member reference material. It also numbers items C1…Cn for citation and computes the context version. The AI context-building logic is no longer duplicated in Content Studio.

## Lifecycle

```
DRAFT ──submit──▶ PENDING_REVIEW ──approve──▶ APPROVED ──schedule──▶ SCHEDULED
  ▲                  │      │                    │                      │
  │◀──reject (note)──┘      └─request changes──▶ CHANGES_REQUESTED      │
  │                           (note) ──submit──▶ PENDING_REVIEW         │
  │◀────────────── reopen (approver/manager) ◀── APPROVED / SCHEDULED ◀─┘
APPROVED / SCHEDULED ──record publication──▶ PUBLISHED   (any status ──archive──▶ ARCHIVED ──restore──▶ previous)
```

- Transitions are enforced on the server (`CONTENT_TRANSITIONS` in `packages/shared/src/content/index.ts`) with optimistic versions.
- Content can be edited only as DRAFT or CHANGES_REQUESTED, by its owner or a member with `content:manage`.
- **Record publication** needs `content:schedule`. It stores `publication` (date, optional URL, who recorded it, method `MANUAL_RECORD`) and does not post anything. Dates in the future are refused. Published content is final; duplicate it to make a new version.
- Archiving removes the item from the calendar. Restoring returns it to its previous status; scheduled content comes back as approved.

## Generation

- Endpoints: `POST /generate/social`, `/generate/blog`, `/briefs/:id/generate`, `/items/:id/generate` ("try again"), `/items/:id/regenerate` (one section) and `/items/:id/variations`. All are queued as `AiTask`s (202 + `taskId`); the item shows `generation.status` PENDING → SUCCEEDED / FAILED.
- Provider availability is checked first. With no provider: **409** with the orchestrator's reason, and no item is created. Paused or disabled providers are never activated by Content Studio.
- **Idempotency:** a `clientRequestId` (UUID) on generate requests replays the existing item for 60 minutes instead of creating a duplicate (200 with `replayed: true`). The UI sends one per form. The orchestrator also deduplicates identical tasks per minute, and only one generation can run per item (compare-and-set).
- **Usage limits:**
  - per-member rate limit: 10 generation requests per minute
  - daily cap: 60 generation runs per member per 24 hours (429)
  - the organization's AI token and cost budgets and concurrency limits
- **Recovery:** a generation whose task failed or was cancelled is shown as failed when read, with the task's safe error message. The orchestrator retries transient provider errors and recovers runs orphaned by a worker restart.
- **Output rules:** member input is fenced as untrusted data. The model may cite only context ids. Statistics without a citable source are removed, and external references come only from sourced research URLs. Hashtags are normalized and limited per platform, required disclaimers are appended, banned phrases are flagged, and posting times are never invented. Unsupported claims are listed as notes ("AI analysis, not a sourced fact").
- **Brief-based generation** carries the brief's objective, audience, key messages, tone and CTA into the prompt. The item stores `briefId`, objective, audience, strategy and segment.
- **Manual drafts from a brief** (`POST /briefs/:id/draft`) copy the brief's evidence snapshot into `item.evidence` and have no generation metadata, so the content never claims to be AI-generated.

## API (`/api/v1/content-studio`)

Every route authenticates the member, resolves the organization on the server, validates input with Zod and checks permissions. Write routes are rate-limited per member.

| Area | Routes |
|---|---|
| Overview | `GET /overview`, `GET /suggestions`, `GET /performance` |
| Generation | `POST /generate/social`, `POST /generate/blog` |
| Items | `GET/POST /items`, `GET/PATCH /items/:id`, `GET /items/:id/versions`, `POST /items/:id/versions/:versionId/restore`, `GET /items/:id/history`, `POST /items/:id/review`, `POST /items/:id/comments`, `POST /items/:id/generate`, `POST /items/:id/regenerate`, `POST /items/:id/variations`, `POST/DELETE /items/:id/schedule`, `POST /items/:id/archive`, `/restore`, `/duplicate` |
| Briefs | `GET/POST /briefs`, `GET/PATCH /briefs/:id`, `POST /briefs/:id/evidence`, `/archive`, `/restore`, `/generate`, `/draft` |
| Collections | `GET/POST /collections`, `PATCH/DELETE /collections/:id` |
| Calendar | `GET /calendar`, `GET /calendar/plan`, `POST /calendar/entries`, `PATCH/DELETE /calendar/entries/:id` |
| Assets | `GET/POST /items/:id/assets`, `POST /assets/:id/generate` (409: no provider), `DELETE /assets/:id` |
| Settings | `GET/PUT /settings` |

Library filters: `q`, `type`, `platform`, `format`, `status`, `campaignId`, `ownerId`, `tag`, `collectionId`, `briefId`, `strategyId`, `archived`, `sort`, `page`, `limit`.

## Permissions

| Permission | Owner / Admin | Marketing Manager | Marketing Analyst | Sales Manager | Viewer | Sales Rep |
|---|---|---|---|---|---|---|
| `content:read` | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `content:create`, `content:update`, `content:generate`, `content:assets_manage` | ✓ | ✓ | ✓ | — | — | — |
| `content:delete` (archive), `content:approve`, `content:schedule` (incl. record publication), `content:manage` (edit others' content, delete collections), `content:settings_manage` | ✓ | ✓ | — | — | — | — |
| `content:performance_read` | ✓ | ✓ | ✓ | ✓ | ✓ | — |

Generation also needs `ai:use`. References to strategies and research respect document visibility (CRM-scoped documents). A referenced record the member cannot read is shown without its title.

## Frontend

Sidebar section **Content Studio**, in-page tabs, and these routes:

| Route | Page |
|---|---|
| `/content-studio` | Overview: production pipeline (real counts), review queue, recent items, next 14 days, intelligence availability, opportunities with reasons, generator status |
| `/content-studio/create` | Creation workspace: from a brief (recommended), quick generate, blank draft |
| `/content-studio/briefs`, `/briefs/new`, `/briefs/[briefId]` | Brief list and editor with evidence, source availability, content created from the brief, generate / draft / archive |
| `/content-studio/library` | Search, filters, collections management |
| `/content-studio/review` | Review queue (pending review) |
| `/content-studio/[contentId]` | Editor (social: hook, caption with limits, CTA, hashtags, slides, scenes, frames, creative direction, variations; blog: SEO fields and checklist, rich-text introduction, sections, conclusion, FAQs, sources), preview, autosave + "Save version", section regeneration, review and approval actions, scheduling, record publication, comments, review history, version list and compare/restore, lineage and evidence panel |
| `/content-studio/calendar` | Month and list views, planned slots, items ready to schedule |
| `/content-studio/settings` | Brand guidelines |

`/intelligence/creative` (formerly a not-found placeholder) redirects to `/content-studio`. `/campaigns/creatives` (ad-creative analysis) remains intentionally not found; it is a different feature.

The editor keeps local edits and autosaves 3 seconds after the last change. A change from elsewhere (another editor, a review action, a finished generation) is shown as a conflict instead of overwriting local edits. Blog HTML is sanitized in the browser (allow-list) and again on the server on every save.

## Limitations

- **No publishing integration.** Nothing is posted to Instagram, Facebook, LinkedIn, X or a blog. Publication is recorded manually.
- **No content-level performance data.** Organic insights and web analytics are not integrated. `/performance` shows linked-campaign metrics only, labeled as campaign-level and not attributed to the content.
- **Image generation (M13)** uses OpenAI (`IMAGE_PROVIDER=openai`) with brand colors, typography and image style from settings; each image needs a person's approval. Without a provider only the test provider's labeled SVG placeholder exists. Live image generation was **not verified** (no key configured). Files are served through authenticated, organization-scoped endpoints.
- **Content plans from strategy (M13):** an accepted strategy creates briefs from its pillars, recommendations and themes (`POST /content-studio/plans`); existing briefs are not duplicated.
- **Video:** see [VIDEO_PRODUCTION.md](VIDEO_PRODUCTION.md). No voice-over generation.
- **Test provider only.** AI generation has been verified with the deterministic test provider only, not against a live provider. The current environment has no AI provider configured.
- **Point-in-time evidence.** Brief evidence is a snapshot; refresh it after the underlying intelligence changes. Editing the brief's focus fields re-collects it automatically.
