# Objective workflows (Phase 2)

Reusable infrastructure for creating, working on, pausing, reviewing and finishing many instances of
the six marketing objectives (Remotion Videos, UGC Videos, Blogs, Meta Campaigns, LinkedIn Content,
Google Ads / SEM). It holds **no objective-specific production logic**: each later phase supplies the
content of its own steps. See [ARCHITECTURE.md](ARCHITECTURE.md) for the wider system.

## Model

| Collection | Holds | Notes |
| --- | --- | --- |
| `ObjectiveInstance` | One objective: title, description, type, status, workflow `{key, version}`, **steps** (embedded), objective-level evidence, deliverable pointers, progress, version | A step change and the status change are one atomic, version-checked write. Tenant-guarded. |
| `ObjectiveActivity` | Append-only history | Summaries only. Never step contents, notes or credentials. |
| `ObjectiveReview` | Approval requests and decisions for an objective, a step or a deliverable | One row per request; the revision number is the count of earlier requests for the same subject. |

Content, research, strategies, videos and competitors are **referenced by id** (`ObjectiveRef`), never
copied. A reference is checked to exist in the same organization when it is attached, and shows
`exists: false` later if the record is deleted (the label is kept so history stays readable).
`NOTE` and `URL` references carry no record.

## Workflow definitions

Definitions are data in `packages/shared/src/objectives` (`WORKFLOW_DEFINITIONS`), one per type today:
`key`, `type`, `version`, and ordered steps (`id`, `label`, `description`, `required`, `dependsOn`,
`criteria`, optional `surface`). `validateWorkflowDefinition` checks ids and dependency order.

* **Versioning.** An instance copies (snapshots) its definition's steps when created and records
  `workflow.version`. Publishing version 2 of a workflow changes only new instances; old ones keep
  working and the UI shows that a newer version exists.
* **Adding or changing an objective's workflow** = add a definition (or a new version). The engine,
  API and UI do not change.
* `criteria` lists output keys that must be non-empty before a step can be completed. None of the
  illustrative definitions use it yet; it is exercised by tests.
* `surface` names the kind of specialised UI a later phase attaches (`editor`, `preview`, `builder`...).
  The engine never reads it.

## Engine (`apps/api/src/modules/objectives/engine.ts`)

Pure functions over the instance, no I/O. The service loads, applies one, then writes with a
`version` check (a concurrent change is a `409`, never an overwrite).

**Instance status** (`DRAFT, IN_PROGRESS, WAITING_REVIEW, APPROVED, EXECUTING, COMPLETED, PAUSED,
FAILED, CANCELLED, ARCHIVED`) follows `OBJECTIVE_TRANSITIONS`; anything else is rejected.
Person-driven moves: `start, pause, resume, complete, cancel, archive, restore`. Review moves are
system-driven. `EXECUTING` and `FAILED` are reserved for later phases' automation (`failStep` exists
in the service; no route exposes it).

**Steps** (`PENDING, IN_PROGRESS, COMPLETED, SKIPPED, NEEDS_REVIEW, FAILED`):

* Any step can hold saved notes/config/output at any time; **completing** needs its dependencies done
  and its criteria met. It is a map, not a locked wizard.
* Saving keeps the last 5 revisions of config and output on the step.
* **Safe invalidation.** Reopening a completed step, or materially changing one, marks every step
  that depends on it (transitively) `NEEDS_REVIEW` with `staleBecause`, and withdraws an approval that
  rested on it. Nothing is deleted. A person confirms ("still correct") or reopens. `material: false`
  opts a small edit out. The objective cannot be completed while anything is flagged.
* Changing finished or approved work reopens the objective automatically. Parked (paused, cancelled,
  archived), under-review and executing objectives are not editable until resumed or decided.

## Approvals

Request a review of the objective, a step or a deliverable. Another person with the type's approve
permission decides (approve, or send back with a required comment). The requester cannot decide their
own request unless they also hold the manage permission. Withdrawal by the requester or a manager.
Deciding is claimed atomically, so two reviewers cannot both decide. **Approval records a decision and
nothing else: it never publishes, launches, spends or calls an external service.**

### What a content approval covers (Blog, LinkedIn, Remotion, UGC)

The approval covers one artifact: the article, the post or the rendered video (`artifact-approval.ts`). Reviews of a
strategy, script, brief, step or the objective record their own decision and change nothing on the artifact.

- **Binding.** The review must be for the deliverable that points at the objective's current article, post or video, and
  the artifact must not have been submitted again after that request. Changing a submitted artifact requires leaving review
  and submitting again, so a decision never covers a later revision. A video must also have been rendered after the latest
  script, footage or composition change, and only that render can be published.
- **Completion.** On version 2 workflows the review and publishing steps can be completed, and a publication recorded from
  the objective, only while the approval holds: the artifact is approved, its deliverable is approved, the latest decision
  on it is an approval, and nothing was submitted since. `approval` and `publication` step values cannot be written by a
  person.
- **Invalidation.** Reopening or archiving in Content Studio, reopening a video, removing the approved deliverable, or
  changing a step the artifact rests on withdraws the approval at once: the deliverable returns to "not approved", the
  review step reopens, later steps are flagged, and an `APPROVAL_INVALIDATED` entry is added. Review records and step
  history are kept. Opening an objective also corrects an approval that no longer holds (recorded as a system change).
- A strategy, script or brief deliverable loses its approval when that text changes.
- Images of an objective's content cannot be added, regenerated or removed while it is in review or approved.
- An approval given only in Content Studio or Video production approves the content there, not for the objective.
- Version 1 objectives have no completion rules of this kind.

### What "approved" means

An objective reads as approved only while every approval it requires holds (`OBJECTIVE_APPROVAL_REQUIREMENTS`):

| Objective | Required | Status label |
| --- | --- | --- |
| Blog, LinkedIn, Remotion, UGC | the article, post or video | Content approved |
| Meta campaign, Google Ads | the campaign and, separately, the budget | Campaign and budget approved |

Approving a strategy, script, brief, step or the objective itself records that decision and leaves the status in progress.
The API returns `readiness` (each requirement as approved, not approved, waiting, sent back or outdated), computed from the
artifact and review records or the campaign approval ledger. Marking an approved step done returns the status to in
progress while `readiness` still shows what holds. No approval authorizes publishing, launching or spending. Version 1
workflows keep their earlier behaviour and report no requirements.

### Three approval scopes

| Scope | Given in | Covers |
| --- | --- | --- |
| Studio approval | Content Studio, Video production | the record in its studio |
| Objective approval | the objective's review | that article, post or video, for the objective that made it |
| Campaign and budget approval | the campaign objective | a campaign plan (including the content it links) and its money; never the content itself |

Content made inside a content objective can be scheduled or recorded as published in Content Studio, offered as a Meta
creative or Google landing-page content, and counted as ready, only while **both** its studio approval and its objective's
approval hold (`content-eligibility.ts`). Content made in a studio on its own needs only its studio approval. Each campaign
that reuses content keeps its own approvals; withdrawing the content's approval outdates every campaign approval that
covers it, and a campaign objective corrects itself when opened. Cancelling the source objective makes its content
ineligible; archiving it does not.

### Background generation and attached opportunities

- A strategy generation writes its "pending" marker before the job is queued, and the job writes the step last. A failed
  deliverable registration or step write fails the task; running it again completes the work without duplicates
  (`strategy-task.ts`). The same holds for the first generated video script and creator brief.
- Attaching an opportunity adds to the opportunity step's notes and settings. On version 1 objectives it is also shown as a note
  in the step's evidence (`attach-opportunity.ts`).

## API (`/api/v1/objectives`)

`GET /definitions`, `GET /summary`, `GET /` (type, status, lane, q, page), `POST /`, `GET /:id`,
`PATCH /:id` (title, description, `version`), `POST /:id/actions`, `PUT /:id/current-step`,
`GET /:id/activity`; steps: `POST /:id/steps/:stepId/{start,complete,skip,reopen,confirm}`,
`PATCH /:id/steps/:stepId`; evidence: `POST|DELETE /:id/steps/:stepId/evidence[/:evidenceId]` and
`/:id/evidence`; deliverables: `POST /:id/deliverables`, `DELETE /:id/deliverables/:deliverableId`;
reviews: `POST /:id/reviews`, `POST /:id/reviews/:reviewId/{decision,withdraw}`.
Bodies are strict Zod schemas (`packages/validators/src/objectives.ts`); step output is limited to
32 KB and config to 16 KB; keys starting with `$` are refused.

## Security

* Authentication and an active organization are required; every query includes `organizationId` and
  the models use the tenant guard (the guard-coverage test enforces it for all three collections).
  Another organization's id is a `404`; a foreign organization header is a `403`.
* **No new permissions.** Authorization uses the existing permissions of the objective's type
  (`OBJECTIVE_TYPE_DEFS`): content objectives use `content:read/create/approve/manage`, ad objectives
  `campaigns:read/update/budget_update`. Reading needs `read`; creating and editing need `create`
  plus (having started it, or `manage`); approving needs `approve`.
* Roles that cannot read a type never see its instances, counts or summary.
* Audit log: `objective.create`, `objective.update`, `objective.transition`, `objective.review`.

## UI

* **Objective Center:** each card shows what is in progress, offers one-click **New**, and links to
  the latest instance to **Resume**; a "Pick up where you left off" panel lists recent work.
* `/objectives/<slug>`: the objective's instances (In progress / Completed / Archived).
* `/objectives/<slug>/<id>`: the instance workspace: header with status and segmented progress, the
  workflow rail (vertical on wide screens, a row on narrow ones), the step panel, and Evidence,
  Deliverables, Review and History.
* **Specialised workspaces** (blog editor, video preview, scene editor, UGC upload/composition,
  campaign builders, keyword planner) register a render function in
  `features/objectives/instances/step-surfaces.tsx` (by step kind, or `TYPE:stepId`). They replace the
  notes area inside the same frame and save through the provided `saveOutput` / `saveConfig`, so
  concurrency, history, invalidation, evidence, reviews and activity keep working unchanged.

## Not in this phase

Objective-specific steps and editors; picking existing research/content records from the UI (the API
accepts them; the UI offers links and notes); background jobs and executing approved work;
notifications to reviewers; a cross-objective review inbox (Approvals still covers the existing
approval flows).

## Verification

`apps/api/test/objectives-engine.test.ts` (engine, definitions), `apps/api/test/objectives.test.ts`
(HTTP: creation, multiple instances, progression, reopening and invalidation, invalid moves,
persistence/resume, archive/cancel, evidence, deliverables, approvals, activity, RBAC, tenant
isolation, concurrency), `apps/web/src/features/objectives/instances/instances.test.ts`, and the
browser reviews `e2e/objectives-review.mjs` and `e2e/<name>-review.mjs` on a throwaway database (see
[DEVELOPMENT.md](DEVELOPMENT.md) for the isolated-review setup).

## Objective SOP

Blog, Remotion video, UGC video and LinkedIn objectives accept an uploaded procedure (`/objectives/:id/sop`: .docx, text PDF,
.txt or .md; 5 MB; at most 30,000 characters, never truncated). Every AI task working for the objective (strategy, drafts,
scripts, scenes, briefs, edits, research summaries) receives it in its instructions, below the safety rules. It does not
change deterministic steps (opportunity discovery, script-to-scene conversion), fixed output structures such as the
organization video SOP's sections, or automatic checks, and it does not rewrite existing work.

## Opportunity discovery: two locations

Blog, Remotion Video, UGC Video, LinkedIn Content, Meta Campaigns and Google Ads take the same two inputs
(`runLocations`, `aboutLocations`, plus the optional intake and context):

- **Where the output runs** (required): countries or cities where its audience is. It guides audience research,
  strategy and, for ads, the proposed location targeting.
- **What the output is about** (optional): countries, cities or universities. Each is recognised from the Ivyhuts
  location data first. It drives topics, titles, keywords, evidence and research on the destination.
- **Nothing named for the second** means all Ivyhuts listings. Ideas then cite coverage from the Ivyhuts location
  data, match no single intake, skip research that needs one place, and leave out single-university topics.

Opportunities saved before this change keep working: they only name what they are about.
