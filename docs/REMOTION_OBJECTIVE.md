# Remotion video objective (Phase 5)

An organic marketing video goes from opportunity to measurement inside the Phase 2 workflow engine
(REMOTION_VIDEO definition version 2; version 1 is kept). It reuses, and does not duplicate, the Video Production module.

- **One video = one `VideoProject`** (the existing record: SOP snapshot, plan/scenes, QA, renders, review), linked to the objective by
  `objectiveLink`, plus **one Content Library entry** (a reel-script `ContentItem`, `project.libraryItemId`) kept in sync.
- **Rendering** is the existing pipeline (`video/renderer.ts`: isolated process, one render at a time, monthly limit, inspected MP4). The
  objective only adds input validation, scene images (from the project's own assets, passed as data URIs), and an `onSettled` callback.
- **AI** runs through the existing orchestrator and content agent (`VIDEO_STRATEGY`, `VIDEO_SCRIPT`, `VIDEO_SCRIPT_EDIT`, `VIDEO_SCENE`).
- **The SOP** is the organization's own (for IVYHUTS: SOP v2.0 with its exact tagline, 9:16 1080×1920 30 FPS, structure, claim rules and QA checklist).

| Step | Completion needs | What it does |
| --- | --- | --- |
| Opportunity discovery | `opportunity` | deterministic topics from intake, Ivyhuts data, stored competitor video ads, library and video projects; no demand, trend or ad performance is inferred |
| Research | `researchSessionIds` | country/city/university, competitor-ads and audience research through the shared research service |
| Strategy | `strategy` | generated from research or written by hand; facts are FACT only with a valid evidence id, otherwise INFERENCE |
| Script | `script` | per SOP section: voice-over, on-screen text, timing, evidence ids; versions, compare, restore; AI edits are proposals |
| Scene planning | `scenePlan` | deterministic script → scenes; add/remove/reorder/retime/edit; images; fit to target; AI scene regeneration as a proposal |
| Production | `render` | validation, real Remotion render, progress, history, retry, playback |
| Review | `approval` | Phase 2 review bridged to the project; approval needs the SOP QA checklist and a successful render (an approval guard) |
| Publishing | `publication` | preparation, exports, manual publication record. No integration exists |
| Measurement (optional) | none | manual figures labelled "entered by hand"; analytics are shown as unavailable |

The approval covers the rendered video only: strategy and script reviews never approve it, a video whose script changed
after its render cannot be submitted or approved, and publication records the reviewed render (see "What a content approval
covers" in [OBJECTIVE_WORKFLOWS.md](OBJECTIVE_WORKFLOWS.md)).

Script checks compare figures with the text of the cited research and apply the SOP claim rules; they do not verify the research itself.
Changing a completed step goes through the engine, so later steps are flagged and nothing is discarded.

API: `/api/v1/remotion` (opportunities, research, strategy, project, script, suggestions, scenes, assets, production, review, publishing, export,
measurement). Authentication, organization and content permissions on every route; per-member limiters for AI/research and for renders; audit
without script text.

Browser review: `e2e/remotion-review.mjs` (throwaway local database, fake Ivyhuts, test AI provider, **real Remotion render**).
