# Deals and pipelines

## Pipelines and stages

- An organization gets an editable **starter pipeline** ("Sales pipeline") the first time it uses
  deals: Qualification 10%, Discovery 25%, Proposal 50% (requires amount), Negotiation 75%
  (requires amount + expected close date), Won 100% (requires amount), Lost 0%. It is a
  template, not a fixed process — rename, reorder, add or archive stages, or add pipelines.
- Exactly one pipeline is the **default** (unique partial index). The default cannot be
  deactivated; inactive pipelines accept no new deals or moves into them.
- Each stage has a **category** (`OPEN`, `WON`, `LOST`), a probability (WON is 100, LOST 0) and
  optional **requirements**: amount, expected close date, primary contact. A pipeline needs at
  least one open, one won and one lost stage.
- **Stages are never deleted**, only archived. Archiving a stage that holds open deals requires a
  target stage; those deals move in the same transaction with a `STAGE_ARCHIVED` history entry.
- A stage that has ever held deals cannot change category (create a new stage instead).
- Changing a stage's probability updates open deals in it whose probability was not overridden.

## Deals

Title, amount (exact, see [SALES_FORECASTING.md](SALES_FORECASTING.md)), currency, pipeline,
stage, status (`OPEN`/`WON`/`LOST`), probability (from the stage unless overridden with
`deals:set_probability`), expected and actual close dates, company, primary contact and other
contacts, owner and sharing, source (`LEAD`, `MANUAL`, `EXISTING_CUSTOMER`, `REFERRAL`,
`PARTNER`, `OUTBOUND`, `OTHER`) with linked leads, lost reason, competitor, tags, custom fields.

### Stage transitions

`POST /deals/:id/transition {stageId, pipelineId?, actualCloseDate?, lostReason?, note?, version}`
is the **only** way to change stage or status. Rules (`evaluateTransition`, shared and
unit-tested):

| Move | Rule |
|---|---|
| Any | Target stage must be active and differ from the current one; the target's requirements must be met |
| → WON | `actualCloseDate` required, not in the future (organization time zone); probability 100 |
| → LOST | `actualCloseDate` and `lostReason` required; probability 0 |
| WON ↔ LOST | Refused — reopen first |
| closed → OPEN | Reopen: clears close date and lost reason, resets probability to the stage's, `reopenCount + 1` |
| Other pipeline | Allowed with `pipelineId`; the stage must belong to it |

Every transition appends to `stageHistory` (from/to stage names, statuses, kind
`CREATE|MOVE|WIN|LOSE|REOPEN|STAGE_ARCHIVED`, who, when, note, amount at the time), writes a
timeline activity and an audit entry (`deal.stage_change`, `deal.won`, `deal.lost`,
`deal.reopen`). Concurrent transitions from the same version: one succeeds, the other gets 409.

### Archiving

`POST /deals/:id/archive {version}` (`deals:delete`) hides a deal from the pipeline and reports.
**Won deals cannot be archived** — they are financial history. Deals are never hard-deleted.

## Pipeline board

`/crm/pipeline` shows one column per active stage with per-currency totals (amount and
weighted). Won/Lost columns show deals closed in the last 30 days. Columns show up to 100 deals
with a link to the full list.

- **Drag and drop** (HTML5) opens the same confirmation dialog as any stage change, which asks
  for the close date / lost reason when needed.
- **Accessible alternative**: every card has a labelled "Move to…" select, usable by keyboard
  and screen readers; the deal page has a stage bar of buttons.
