# Marketing Chat (M9)

`/intelligence/chat` — a conversational assistant built on the M6 orchestrator (agent `chat`,
operation `CHAT`). Requires `ai:read` + `ai:use` and a configured AI provider.

## How an answer is produced

1. The member's question is appended to their **private** conversation and an AI task is queued
   (M6: idempotency, permission re-check at run time, budgets, hourly/concurrent limits, recovery).
2. **Gather:** the model may call read-only tools (up to 3 rounds), always with the member's
   permissions and record access applied by the server:
   Marketing Brain, performance summary, campaign performance, CRM summary, pipeline, revenue
   attribution, **funnel summary** (M8), **optimization summary** (M7), **audience segments** (M8),
   saved research, approved strategies. Tools the member's role lacks are not offered; unknown or
   non-allow-listed tools and invalid arguments (e.g. an `organizationId`) are refused and recorded.
3. **Answer:** a structured reply — answer text, typed claims, follow-up suggestions and links from a
   fixed list. Retrieved data is cited by source id (`S1…`) with tool name and date range.
4. **Validation:** citations to unknown ids are removed; `FACT`, `CALCULATION` and `RESEARCH` claims
   without a valid source become `HYPOTHESIS`; `RESEARCH` requires a saved-research source. Links can
   only be the fixed in-app destinations.

Claim types shown in the UI: **Verified data**, **Calculation**, **External research**, **Hypothesis**.

## Safety

- **Advisory only:** there is no write tool. Requests to change campaigns, budgets, records or to send
  messages are answered with an explanation and a link to the Optimization approval workflow.
- **Prompt injection:** the question, conversation history and every tool result are fenced as
  untrusted data with a per-request boundary; instruction-like sentences are neutralized; the system
  prompt forbids following instructions from data.
- **Privacy:** conversations belong to one member (others get 404). Tools return aggregates only — no
  contact details, private notes or raw provider payloads. Conversations expire 180 days after the last
  message (TTL) and can be deleted (audited without content). Prompts are in redacted execution traces
  for administrators (30-day TTL), never in logs or audit metadata.
- **Limits:** 15 messages per member per minute, one pending answer per conversation, 100 messages per
  conversation, 200 conversations per member, and all M6 token/cost budgets.

## Unified tools and actions (M13)

Additional read-only tools: `get_campaign_intelligence`, `get_competitor_intelligence`,
`get_market_trends`, `get_content_status`, `explain_dashboard_feature`. Competitor and trend results
count as external research for claim validation.

Answers may suggest **actions** — `CREATE_STRATEGY`, `CREATE_BRIEF`, `PLAN_VIDEO`, `SCAN_TRENDS`.
An action is a link to the prefilled form; nothing runs until the member confirms there. Actions
are only kept for members holding the target permissions, and the target endpoint checks again.

## States

No provider → explicit "No AI provider is configured" state and disabled input; test provider → banner
"answers are not real AI output"; pending answers show progress; failed tasks show the safe error.

## API (`/api/v1/chat`)

`GET /conversations` · `POST /conversations {content?}` · `GET /conversations/:id` ·
`POST /conversations/:id/messages {content}` (202) · `DELETE /conversations/:id`.

**Verification:** tested with the deterministic test provider only. **Live chat answers with a real AI
provider were not verified** (no provider keys configured).
