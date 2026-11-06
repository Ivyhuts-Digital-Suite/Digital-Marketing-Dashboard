# Research Agent

Research types: industry, market trends, competitors, positioning comparison, audience,
customer pain points, marketing channels, campaign opportunities. Input: type, topic,
optional objective, competitors and region.

## Source architecture

`SearchProvider` interface (`modules/ai/search`) with Tavily and Brave adapters, selected by
`RESEARCH_SEARCH_PROVIDER`. Queries are built deterministically from the request (up to three:
topic + type hint + region, plus one per named competitor). Up to 10 de-duplicated http(s)
results are kept; the API key is sent in a header, never in the URL.

### Modes

| Mode | When | What it means |
|---|---|---|
| `LIVE_SEARCH` | At least one source was retrieved | Findings may cite sources `S1…Sn` |
| `MODEL_KNOWLEDGE` | No search provider, or no results | No live research happened. A prominent warning says so; findings cannot be `SOURCED`. |

An AI model's built-in knowledge is never presented as current web research.

## Claims

Each finding has a kind: **Sourced** (supported by a retrieved source, cited by id),
**Your data** (from the Marketing Brain), **Interpretation**, or **Hypothesis**; plus
confidence and optional detail. After generation:

- citations to ids that were not retrieved are removed — URLs cannot be invented;
- a “sourced” claim left without a valid source becomes a hypothesis;
- hypotheses cannot be HIGH confidence.

Stored per source: title, URL, domain, publication date (when the provider reports it),
retrieval time, an excerpt, and whether it was flagged.

## Untrusted content

Retrieved pages are stripped of markup and invisible characters, length-limited, scanned for
instruction-like text (which is replaced with a marker and the source flagged), and fenced in
a per-request boundary the content cannot close. The system prompt instructs the model never
to follow instructions in fenced blocks. Research has no tools, so injected text has nothing
to call; output is schema-validated data. See
[AI_SECURITY_AND_GOVERNANCE.md](AI_SECURITY_AND_GOVERNANCE.md).

## Storage, versions, Brain

Reports are stored with sources, limitations, generation metadata and `crmScope: NONE`
(research uses no CRM records, so it is visible to every member with `ai:read`). Repeated
research on the same type + topic forms a thread (v1, v2, …) with `previousVersionId`; the UI
compares versions side by side. Findings can be added to the Marketing Brain as unverified
research facts with their source. Reports can be archived (`ai:research_manage`).
