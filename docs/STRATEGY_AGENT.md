# Strategy Agent

Generates advisory marketing strategies. A strategy never creates or modifies campaigns.

## Inputs

Title, business objective, optional target audience, channels, horizon (1–24 months), budget
note and up to 5 research reports. Untrusted text is fenced in the prompt.

## Evidence

Before generation the agent assembles numbered evidence:

- `E1…` from the actor's context (advertising per currency, CRM leads, pipeline, won and
  attributed revenue — within record access);
- `R1…` from sourced or internal-data findings of the selected research.

The model may gather more through read-only tools (two rounds). It must cite evidence ids; on
save, citations are filtered to ids that exist and the stored evidence values come from the
data — never from the model. KPI targets are always marked as estimates and expected outcomes
must be labeled estimate or hypothesis.

## Content

Executive summary, business objective, current situation, evidence, target audience,
positioning, channel strategy (with evidence ids), campaign objectives, themes, budget
allocation (shares — never cross-currency sums), KPI targets (estimates, with basis),
timeline, risks, assumptions, measurement plan, expected outcomes.

## Lifecycle

| Action | Permission | Transition |
|---|---|---|
| Generate / revise | `ai:use` + `ai:strategy_manage` | new `DRAFT` (revision keeps the original; same `rootId`, `revision + 1`) |
| Submit | `ai:strategy_manage` | `DRAFT → PENDING_REVIEW` |
| Accept / reject | `ai:recommendations_review` | `PENDING_REVIEW → ACCEPTED / REJECTED` |
| Reopen | `ai:strategy_manage` | `REJECTED → PENDING_REVIEW` |
| Archive | `ai:strategy_manage` | any → `ARCHIVED` |

Decisions are versioned, keep a review history (who, when, note) and are audited. Accepting
approves the proposal only. History of revisions is listed on the strategy page; any two
revisions can be opened. Export: Markdown (`GET /ai/strategies/:id/export`), headed by the
advisory notice and generation metadata (audited).

Visibility follows the CRM data it used: strategies built from organization-wide CRM data are
visible only to members with org-wide CRM access; a Sales Representative's strategies only to
them (see [AI_SECURITY_AND_GOVERNANCE.md](AI_SECURITY_AND_GOVERNANCE.md)).

## Unified intelligence extensions (M13)

The strategy is built on the shared evidence foundation ([INTELLIGENCE.md](INTELLIGENCE.md)) with
evidence ids `F` (facts), `K` (knowledge), `T` (trends) and `A` (audiences); evidence is computed
last, after the model output is validated. Optional sections were added (all default to empty, so
older strategies stay valid): historical performance, competitor analysis, industry opportunities,
paid campaign plans, organic plan, content pillars, video recommendations, social recommendations,
SEO strategy and reasoning.

- **Potentially outdated:** when performance, Brain, research, competitor or trend data changes after
  a strategy was created, it is flagged with the reasons. The text is never rewritten; a person
  regenerates or clears the flag.
- **Plan content:** an accepted strategy creates content briefs from its pillars, recommendations and
  themes (`POST /content-studio/plans`); duplicates are skipped, and a strategy without any of these
  is refused with an explanation.

Verified with the test provider only; no live model output was evaluated.
