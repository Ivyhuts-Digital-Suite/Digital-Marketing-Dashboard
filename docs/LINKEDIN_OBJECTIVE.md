# LinkedIn Content objective (Phase 7)

The LinkedIn objective takes a post from an idea to a record of publication: find an opportunity, research it, plan it, write the
post or carousel, design the carousel pages, have it reviewed and approved, prepare it for publishing, and record how it did. It is
the **LINKEDIN_CONTENT** definition version 2 (version 1 instances keep working). Nothing here posts to LinkedIn: no LinkedIn
integration exists and no credentials are used. A person publishes the post and records it.

## Architecture decisions

| Decision | Why |
| --- | --- |
| The post is a Content Studio item (`platform: LINKEDIN`, formats `TEXT_POST`, `CAROUSEL`, `FEED_POST`) linked to the objective by `objectiveLink` | One record shared with the Content Library, with its versions, review log, images, schedule and publication record. No second content model or editor: the web workspace embeds the existing Content Studio editor. |
| `LinkedInService` follows the Blog objective's shape (service + routes under `/linkedin`) | Same bridge to the Phase 2 review, the same research service, AI orchestrator, audit and permissions. |
| New collection: `LinkedInOpportunity` only | Opportunities have LinkedIn-specific fields (format, source content, earlier objectives). AI proposals reuse `BlogAiSuggestion` (its action enum was extended); strategy, design, exports and measurements live on the objective's own step outputs. |
| Strategy and design are versioned on the step output (8 versions kept) | Restore, compare and regenerate-one-section without a new collection. |
| Carousel pages are rendered by the existing Remotion renderer (`LinkedInSlide` composition, stills mode of `apps/video/src/render.ts`) in an isolated child process; the server assembles a PDF (JPEG pages embedded unchanged) or a ZIP | There is no existing graphic tool that makes branded pages, and Remotion is already the rendering engine. No new dependency: the PDF and ZIP writers are small and tested. Brand colors come from the organization's video SOP, or neutral defaults that are labelled as such. |
| Platform rules are shared code (`validateLinkedInPost`) | The same checks run for the editor view, the review request, the approval guard and the publishing readiness list. |

## Workflow (8 steps)

Opportunity discovery → Research → Strategy → Content creation → Visual design *(optional)* → Review → Publishing → Measurement *(optional)*.
The Phase 2 engine provides save/resume, revisiting (a changed strategy flags later steps "needs a second look"), evidence, deliverables,
activity and reviews. Visual design can be skipped (a text post needs no visual) and never blocks review or publishing.

## What each part does

- **Opportunities** – deterministic, from post templates matched to a place and the real data that bears on them: intake records, Ivyhuts
  listing data, stored competitor *website* scans, existing LinkedIn content (so a new post differentiates), earlier LinkedIn objectives
  and research sessions. It also offers existing **blog articles, video scripts and approved content** to repurpose. Every card says what
  supports it and what is unavailable; "No LinkedIn analytics or audience data is connected" is always stated. Nothing predicts reach,
  engagement, demand or trends. Filter, sort, dismiss, restore, create an objective, or attach to an existing one.
- **Research** – the Phase 3 service: place, audience, competitor content and (when the topic depends on it) intake. Research that cannot
  run is reported, never faked. No live LinkedIn access is claimed.
- **Strategy** – objective, target market, audience, segment, topic, angle, key message, desired audience action, format, tone, positioning,
  CTA, evidence, **assumptions the research does not support**, and missing information. Generate, edit, save versions, restore, or
  regenerate one section (the rest is kept).
- **Content creation** – the Content Studio editor (hook, body, CTA, hashtags, slides, versions, image tools) plus LinkedIn checks and AI
  help. AI edits (rewrite, expand, shorten, clarity, tone, alternative hooks, improve CTA, follow an instruction) work on a selection or one
  part and arrive as **proposals**; applying is explicit and creates a new Content Studio version, and is refused if the part changed since.
  Figures in a proposal that are in neither the original nor the research are flagged.
- **Repurposing** – the source's text is given to the generator as reference material with an instruction to write a new LinkedIn-native
  post; the relationship is kept (`inputs.repurposedFrom`, the objective step and the opportunity), the source is never changed, and a
  check warns when 12 or more consecutive words match it. A source from another organization is ignored.
- **Visual design** – carousel: layout and theme per page, a layout preview in the brand colors, design versions with restore, and export as
  PDF or page images (JPEG in a ZIP) through the renderer. Image post: the existing Content Studio image tools (a prompt is saved if no
  image provider is connected; nothing is pretended to be generated). Text post: not needed.
- **Review and approval** – the Phase 2 review bridged to the post's status. Blockers (hook, body, 3,000-character limit, 5 hashtags,
  carousel structure, banned phrases) stop both the review request and the approval. Approval never publishes. An approved or in-review
  post and its design are locked; reopening withdraws the approval. Reopening or archiving the post in Content Studio withdraws the
  objective's approval at once. Only a review of the post itself changes the post (see "What a content approval covers" in
  [OBJECTIVE_WORKFLOWS.md](OBJECTIVE_WORKFLOWS.md)).
- **Publishing** – readiness checks, a text preview, copy and export (text, Markdown, carousel PDF, page images), planning a date on the
  internal calendar, and a manual publication record (URL and date; future dates are refused). The page says plainly that no LinkedIn
  publishing integration exists.
- **Measurement** – manual entries with post URL, publication date, observation date, impressions, reactions, comments, reposts, clicks,
  leads and a note. Every entry shows who entered it and is labelled "entered by hand"; nothing is fetched.

## Security

Authentication and RBAC on every route (content permissions, enforced in the service); organization scoping through the tenant guard and
on every lookup (another organization's objective, opportunity or source content is "not found"); strict request validation (unknown
fields rejected); per-member limits for AI and research work and a separate one for exports that render (text and Markdown exports are not
limited); one page export at a time per organization; audit events for opportunities, research, strategy, draft, AI edits, design, review,
export and publication, without post content; no storage paths, prompts or credentials in responses.

## Tests

`apps/api/test/linkedin-unit.test.ts` (workflow versions, platform checks, validators, JPEG reading, PDF and ZIP structure) and
`apps/api/test/linkedin.test.ts` (opportunities, repurposing, research, strategy, drafting, checks, AI proposals, design, export,
review and approval, publishing, measurement, isolation, RBAC, validation, rate limits), `apps/web/src/features/linkedin/linkedin.test.ts`
(surface registry) and the browser script `e2e/linkedin-review.mjs`.

## Limitations

- Nothing is published to or read from LinkedIn. Results are typed in by a person.
- Competitor information comes from stored website scans, not LinkedIn.
- Carousel pages are square 1080 px with three themes and four layouts; there is no free-form page editor and no image upload into pages.
- The page preview in the browser is a layout guide; text that is too long is only fitted loosely there, while the exported pages are rendered
  by Remotion.
- AI output in tests and the browser review comes from the labelled test provider.
