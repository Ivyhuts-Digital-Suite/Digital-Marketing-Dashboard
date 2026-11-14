# Video production (M13)

`/content-studio/video` — research-led, SOP-governed short vertical videos rendered with
[Remotion](https://www.remotion.dev) in `apps/video`.

## SOPs

An SOP defines structure (ordered sections), duration range, format, caption length, banned visual elements
and rules, plus an optional **enforceable policy**. Each organization creates its own from a template:

- **Standard vertical explainer** — generic structure, no policy.
- **IVYHUTS video production SOP v2.0** — adopted only by an organization that chooses it. It is encoded from
  *IVYHUTS Video Production SOP, Version 2.0* (supersedes v1.0).

### IVYHUTS v2.0 policy (what is enforced)

| SOP requirement | Enforcement |
|---|---|
| Official tagline exactly "Housing to Hiring, we've got you covered." on the closing end card | **Blocker** (curly/straight apostrophes equal; paraphrases fail) |
| 9:16, 1080 × 1920, 30 FPS, MP4; usually 45–75 s; Instagram Reels default | Format enforced by the renderer; duration **blocker** |
| Hook → Story → Facts → Practical Explanation → Conclusion → Advertisement | Structure **blocker**, other sections warned |
| No mascot, pirate, cartoon guide, spokesperson, avatar, character substitute | Banned elements **blocker** across all scene text |
| Never invent testimonials, partnerships, customer counts, guarantees, discounts | Claim rules, **blockers** |
| Verification claims, "cheapest/safest/best area/close to campus", legal advice | Warnings (accepted when the scene cites a source) |
| Hypothetical/illustrative figures labelled; never presented as market data | **Blocker** if unsourced figures lack an "illustrative" label or hypothetical examples are undisclosed |
| Facts cite sources with dates; facts, estimates and hypotheticals separated | Claim records (status, publisher, URL, publication and access dates, qualification, planned use); verified status **cannot be upgraded** by the model |
| Approved logo only; text-only end card if missing | **Blocker** for a generated logo; missing official logo flagged |
| Hook within 5 s, no logo intro, one caption system, licences recorded | Warnings |
| Colors: #17345B #102746 #FFF1D2 #D8AF56 #E9C66D #B64B45 #172C49 | Applied to the video theme |
| Shot-by-shot storyboard (framing, camera, background, grade, graphic, sound, transition, claim, source) | Fields in every plan; no mascot-action field |
| 10-phase Claude Code + Remotion workflow | Shown per project, state derived from the project; voice-over/music and the final human check are **manual** |
| Final QA checklist (22 items) | **All items must be confirmed** before approval, and a rendered video must exist |
| Deliverables: MP4, source project, script, storyboard, research log, asset inventory, render instructions, limitations | Production package (JSON) + MP4 download |

### The source document

Attach the SOP PDF to the SOP (`POST /video/sops/:id/document`, raw `application/pdf`, up to 15 MB; PDFs with
scripts, launch actions or embedded files are refused). It is stored **unchanged** with its SHA-256 and can be
downloaded. A best-effort text probe compares it with the SOP (title and exact tagline) and reports
**Content matches** or **Content not confirmed** — a PDF with no extractable text is never reported as a match.
The structured policy is the enforceable form; the PDF is the record of what it was written from.

> `IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf` was not on disk where the application runs (its text was provided in
> conversation). It must be attached through the dashboard; until then the SOP shows "No source document attached".

Projects keep a snapshot of the SOP at creation/planning, so later SOP edits do not change existing plans.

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
