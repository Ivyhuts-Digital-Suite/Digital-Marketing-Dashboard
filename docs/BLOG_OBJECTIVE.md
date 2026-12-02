# Blog objective (Phase 4)

The Blog objective runs an article from topic to measurement inside the Phase 2 workflow engine. A blog is a
Content Studio `ContentItem` (one record, shared with the Content Library), linked to the objective by
`objectiveLink`. Nothing here publishes anything.

## Workflow (BLOG definition version 2; version 1 is kept for existing objectives)

| Step | Completion needs | Surface |
| --- | --- | --- |
| Opportunity discovery | `opportunity` | selected opportunity, target market, library overlap |
| Research | `researchSessionIds` | blog research panel + shared research add-on |
| Strategy | `strategy` | generated or hand-written, editable, evidence and missing information |
| Blog creation | `contentId` | the existing Content Studio editor, embedded, plus AI help |
| SEO optimization | `seoReviewed` | measured checks, real link and source candidates |
| Review | `approval` | Content Studio status bridged to the Phase 2 review |
| Publishing | `publication` | readiness checks, exports, manual publication record |
| Measurement (optional) | none | manual notes; analytics clearly unavailable |

## Data rules

- Opportunities are deterministic: topic templates combined with intake records, Ivyhuts data, stored
  competitor scans, the content library and research sessions. No AI is called. "Support" means how much real
  data was found, never predicted performance. Keyword volume, difficulty and trends are always reported as unavailable.
- Strategy and AI edits run through the existing AI orchestrator (content agent, task kinds `BLOG_STRATEGY`,
  `BLOG_EDIT`). Evidence ids are validated against the objective's own research; edits are proposals applied only by a person;
  figures not found in the text or research are flagged.
- SEO checks measure the saved article. Internal links come only from published articles with a recorded address and
  Ivyhuts `/property/<slug>` pages built from listing data (`slug` field, not verified against the live site).
- Review: requesting a review submits the article and asks for the Phase 2 review of the same deliverable. A decision syncs the article
  status. Approval never publishes. Reopening an approved article withdraws the approval.
- An article can be approved only if it is written, not being generated, still waiting for review or approved, and has not been
  submitted again since this request: any edit requires leaving review, so the decision covers the text that was submitted.
- The review step can be completed only while an objective approval covers the article as it is now. Reopening or archiving the
  article in Content Studio withdraws the approval from the objective at once (see "What a content approval covers" in
  [OBJECTIVE_WORKFLOWS.md](OBJECTIVE_WORKFLOWS.md)). Reviews of other deliverables do not change the article. Version 1
  objectives are unaffected.
- If registering the article stops part way, creating the draft again completes it without a second article.
- Publishing: export (HTML, Markdown, text, JSON), copy, optional calendar date, and a manual publication record. No integration exists.

## API (`/api/v1/blogs`)

Opportunities: `POST /opportunities/generate`, `GET /opportunities`, `PATCH /opportunities/:id`,
`POST /opportunities/:id/objective`, `POST /opportunities/:id/attach`, `GET /library-overlap`.
Per objective: `POST /:id/research`, `POST /:id/strategy/generate`, `GET /:id/strategy/status`, `POST /:id/draft`,
`GET /:id/content`, `POST /:id/ai-edit`, `GET /:id/suggestions`, `PATCH /:id/suggestions/:sid`, `GET /:id/seo`,
`POST /:id/review/request`, `POST /:id/review/reopen`, `GET /:id/publishing`, `GET /:id/export`, `POST /:id/publication`,
`GET /:id/measurement`, `POST /:id/measurement/entries`.

Authentication, organization and content permissions apply to every route; AI/research starters share a per-member limiter
(`blogAiPerMinute`, 12 per minute). Writes are audited without article content.

## Review tooling

`e2e/blog-review.mjs` drives the whole flow in a browser against a throwaway local database
(`e2e/seed-ai-fixture.mts`, `e2e/fake-ivyhuts-site.mjs`, the labeled AI test provider).
