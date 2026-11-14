# Video production (M13)

`/content-studio/video` — research-led, SOP-governed short vertical videos rendered with
[Remotion](https://www.remotion.dev) in `apps/video`.

## SOPs

An SOP defines structure (ordered sections), duration range, format, caption length, banned visual
elements and rules. Each organization creates its own from a template:

- **Default** — generic structure, for any organization.
- **IVYHUTS** — applies only to an organization that creates it for the IVYHUTS brand.
  **Its content was not extracted from `IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf`** (the file was not
  available); it is a template of the stated v2.0 requirements and carries a source note saying
  so. Review it against the PDF and edit it before production use.

Projects keep a snapshot of the SOP at creation, so later SOP edits don't change existing plans.

## Flow

1. **Create project** (title, topic, objective, optional brief/strategy).
2. **Generate plan** — AI task `VIDEO_PLAN` (content agent) on the shared intelligence context:
   concept, product connection, research log, scenes (section, kind, timing, heading, caption,
   visual direction, narration), asset inventory, render instructions. Facts and figures must cite
   a context id; unsourced figures are removed before QA.
3. **SOP quality checks** (`video/sop.ts`, deterministic): structure, allowed sections, duration,
   format, caption length, banned elements, sourced figures, practical scene, product connection,
   early hook. **Blockers disable rendering.**
4. **Edit** captions, text and timings; checks run again on save.
5. **Render** — `video/renderer.ts` runs `apps/video/src/render.ts` in a separate process:
   bundle → `ensureBrowser` → `renderMedia` (H.264 MP4, SOP format) → inspection with mediabunny
   (duration, dimensions, fps, codec, size). The file goes to object storage.
6. **Review** — a person approves or requests changes. **Production package** downloads the plan,
   narration script, asset inventory and QA as JSON.

Voice-over is not generated: the narration script is for recording or editing.

## Configuration and limits

`VIDEO_RENDER_ENABLED=true` (off by default), `VIDEO_RENDERER_DIR` (defaults to `apps/video`),
`VIDEO_MONTHLY_RENDER_LIMIT` (20), 100 projects per month, 24 scenes, 5 plan/render requests per
member per minute. The render host needs Chrome Headless Shell (downloaded by `ensureBrowser`) and
enough CPU/RAM; renders take minutes. Permissions: plan needs `content:generate` + `ai:use` +
`media:generate`; render needs `media:generate`.

**Remotion license:** Remotion is free for individuals and small companies; larger companies need a
company license. Check https://www.remotion.dev/license before production use.

## API (`/api/v1/video`)

`GET|POST /sops` · `PATCH /sops/:id` · `GET|POST /projects` · `GET /projects/:id` ·
`POST /projects/:id/plan` (202) · `PATCH /projects/:id/plan` · `POST /projects/:id/render` (202) ·
`POST /projects/:id/review` · `GET /projects/:id/package` · `GET /projects/:id/renders/:index/file`.

## Verification

A real Remotion render was run on the development machine (1080×1920, 30 fps, H.264 verified by
inspection; `TEST_REAL_RENDER=true` gates that test). Plans were generated with the test provider
only — **no live AI-written video plan was verified**.
