# Google Ads / SEM objective (Phase 9)

The Google Ads objective takes a search campaign from an idea to a prepared, approved draft: find an opportunity, research it, plan the
search strategy, keywords, ad groups and negatives, targeting, budget, landing pages and responsive search ads, assemble the campaign,
have it reviewed, have the **budget approved separately**, prepare it for launch, and look at its results. It is the **GOOGLE_ADS**
definition version 2; version 1 objectives keep the generic workspace. A saved opportunity can still be attached to a version 1
objective: it fills the goal step and adds a note as evidence, keeping what was already written there.

**Nothing here creates, changes or launches anything in Google Ads, and no approval spends money.** A person creates the campaign in
Google Ads. The module has no code path to the Google Ads client's write operations.

## Architecture audit (what was reused)

| Existing | Used for |
| --- | --- |
| Objective engine, workflow versions, reviews, deliverables, completion guards | The 14-step workflow, review and gates |
| Phase 3 research service and evidence pack | Research, AI context, claim checks |
| AI orchestrator and content agent | `GOOGLE_STRATEGY` and `GOOGLE_PROPOSAL` tasks |
| Google Ads sync (accounts, campaigns, ad groups, daily metrics incl. keyword and search-term rows) and analytics service | Opportunity evidence, past terms, forecasts, measurement |
| Competitor website scans, Ivyhuts data, intake records, leads, strategies, content and video records | Opportunity evidence and linked content |
| Phase 8 approval ledger | Now shared (`modules/approvals`) |
| URL safety rules, audit, role permissions, rate limiting | Security |

There was no keyword-planning feature, keyword data provider or campaign builder for Google to reuse. The integration registry lists a
keyword data provider as *planned*.

## The shared approval gate

Phase 8's ledger and rules moved to `modules/approvals`: `ledger.ts` (the model, still stored in the `metaapprovals` collection, so
earlier decisions stay valid) and `gate.ts` (`CampaignApprovalGate`, configured by a small adapter per objective). Meta and Google use
the same code; the Meta behaviour and tests are unchanged.

## What each part does

- **Opportunities** – deterministic search templates matched to a place and recorded data: synchronized results, past search terms
  mentioning the place, leads (only for roles that may read them), intake, Ivyhuts listings, competitor website scans, research,
  strategies, earlier objectives, and existing blogs, LinkedIn content and videos. Filter, sort, dismiss, restore, create or attach.
- **Research** – place, search phrasing, search intent, competitor and intake research through the existing service. Every run states
  that keyword volume, cost per click and competition are unavailable.
- **Strategy** – generated or hand-written, versioned, restorable, one part regenerated at a time, research attached. AI never writes
  the landing page address.
- **Keyword research** – manual entry, search-intent templates, AI ideas from context, from pages the server actually checked or from
  stored competitor scans, CSV import (metric columns ignored and reported), account history (labelled as past performance) and CSV
  export. **No volume, cost, competition or trend is stored or shown.**
- **Groups and negatives** – ad groups, match types, campaign and ad-group negatives, AI proposals applied item by item, conflict
  detection (negative exact, phrase and broad against grouped keywords; close variants are not checked), export.
- **Audience and geography** – locations (incl. radius and exclusions), presence option, languages, audience references (observation or
  targeting), demographic exclusions and retargeting. Everything is *proposed*; "I saw it in Google Ads" records a person's statement.
- **Budget and forecast** – average daily or campaign total budget, planned split, scenarios, rationale, risks. Clicks, impressions and
  conversions come from the account's own history in the same currency (at least 7 days and 50 clicks / 1,000 impressions / 15
  conversions) or a labelled assumption; otherwise they cannot be calculated.
- **Landing pages** – planned pages with alignment notes, requirements, a mobile checklist a person fills in, and linked content.
  "Check this page" requests a saved page once and records status, title, headings, description, viewport tag, form, size and one
  request time. Scripts are not run, and nothing is a speed score.
- **Ads** – responsive search ads with live character counts, pinning, display paths, AI alternatives applied explicitly, versions.
- **Builder** – campaign settings and per-ad-group settings; keywords, negatives and ads come from their own steps, so there is one
  source of truth. Shown as Campaign → Ad groups → Keywords → Ads, labelled a draft.
- **Launch preparation** – readiness list; JSON configuration, keyword, negative, ad, budget, landing page and keyword research CSVs and
  a Markdown brief, each marked as a draft; a manual preparation record tied to approved versions.
- **Measurement** – shown only after a person marks the campaign as created (Launch preparation, once preparation is
  recorded). Synchronized campaigns with the same name (ignoring case and spacing) are found by themselves; others can be
  linked by hand. For each: spend, impressions, clicks, CTR, CPC, conversions, conversion value, CPA, ROAS,
  comparison, ad groups, keywords, search terms, source and sync time; labelled manual notes.

## Budget approval

1. Requires an approved campaign review and a built campaign.
2. Requested by a member with campaign update permission; approved by a **different** member with `campaigns:budget:update` who first
   acknowledges that version's risks, through the Reviews panel.
3. Bound to a fingerprint of the amount, type, currency, dates, split, rationale, assumptions and risks **and** the settings that decide
   spending: bidding, bid limits, networks, locations and presence. Changing any of these makes it stale; scenarios and forecast
   assumptions do not. Changing copy or keywords makes only the campaign review stale.
4. The campaign review also covers linked content: an edit, new render or withdrawn approval makes it stale.
5. Closing an objective (for example pausing it) withdraws its pending reviews and the matching approval requests.

## Platform limits and policy rules

Encoded in `packages/shared/src/google-campaigns`. The codebase did not define them; they were checked on 26 November 2026 against
Google's help and API documentation:

- Responsive search ads: 3–15 headlines of 30 characters, 2–4 descriptions of 90, two paths of 15; double-width characters count twice
  ([help](https://support.google.com/google-ads/answer/7684791),
  [API](https://developers.google.com/google-ads/api/docs/responsive-search-ads/overview)).
- Keywords: 80 characters, 10 words; several symbols refused; asterisks only in negatives
  ([API](https://developers.google.com/google-ads/api/docs/targeting/criteria)).
- Average daily budget: up to 2× on a day and 30.4× in a month
  ([help](https://support.google.com/google-ads/answer/10486637)).
- Housing, employment and consumer finance: no age, gender, parental or marital status or postcode targeting in the United States and
  Canada ([policy](https://support.google.com/adspolicy/answer/143465)).

Pin positions, the three-ads-per-group bound and the editorial punctuation warning are this product's understanding and were not
re-checked. Confirm current rules in Google Ads.

## API

All under `/api/v1/google-campaigns`, authenticated, organization-scoped, `Cache-Control: no-store`, with a 400 KB body limit.

- Opportunities: `POST /opportunities/generate`, `GET /opportunities`, `PATCH /opportunities/:id`,
  `POST /opportunities/:id/objective`, `POST /opportunities/:id/attach`; list badges: `GET /status?ids=`
- Plan: `GET /:id/plan`; `POST /:id/research`; strategy `PUT`, `/generate`, `/status`, `/evidence`; keywords `PUT`, `/import`, `/ideas`;
  `GET /:id/account-terms`; `PUT /:id/grouping`; `POST /:id/negatives/ideas`; `GET /:id/proposals`,
  `POST /:id/proposals/:proposalId`; `PUT /:id/audience`, `/budget`, `/landing`, `/ads`, `/configuration`;
  `GET /:id/content`; `POST /:id/landing/check`, `/ads/ideas`, `/restore`
- Gates: `POST /:id/review/request`, `/budget-approval/request`, `/budget-approval/acknowledge`
- Launch and results: `GET /:id/launch`, `POST /:id/launch/preparation`, `GET /:id/export`, `GET /:id/measurement`,
  `PUT /:id/measurement/campaigns`, `POST /:id/measurement/notes`

Permissions: read `campaigns:read`; plan and request `campaigns:update`; approve `campaigns:budget:update`; AI also needs AI use.
Generation, research, ideas and page checks share a per-member limit; approval actions have their own.

## Page check safety

Only pages saved in the plan are requested (`page-check.ts`, `page-transport.ts`).

- http or https only (https in production), ports 80 and 443 only, no credentials in the address.
- Only public addresses. Loopback, private, link-local, cloud metadata and other reserved IPv4 and IPv6 ranges are refused in every
  environment. The address is checked inside the connection's own name lookup, so the checked address is the one connected to
  (a name that changes between check and request gains nothing); one private answer refuses the whole name.
- At most three redirects, each validated again. One time limit for the whole check, at most 600,000 bytes read, HTML only.
- Failures are reported in general terms and do not reveal internal network details.

Tests and the local browser review pass an explicit exception into the transport in code; there is no configuration setting that
allows private addresses. An outbound network policy is still advisable as a second layer.

## Verification

- `apps/api/test/google-campaigns-unit.test.ts`, `google-campaigns.test.ts` – isolated database, synthetic data.
- `apps/api/test/page-check.test.ts` – address ranges, rebinding, redirects, limits; a local server confirms that refused requests
  never connect. A real https connection is not exercised.
- `apps/web/src/features/google-campaigns/google-campaigns.test.ts`.
- `e2e/google-review.mjs` with `e2e/seed-google-fixture.mts` – throwaway local stack; synthetic account, metrics, content and landing
  page; AI output from the test provider.

## Limitations

- Not verified against a real Google Ads account. No Keyword Planner, audience, forecast or mutation API is used.
- Only Search campaigns are planned. No ad assets (sitelinks, callouts), ad scheduling grid or shared negative lists.
- Forecasts are straight-line, account-wide projections.
- Locations are matched to the restricted-category rule by country name only; the sensitive-term check is a keyword list.
- Linked campaigns for measurement are chosen by a person. Keyword and search-term tables show the top 30 by clicks.
- Budget approval needs two people. A manager may still approve a campaign review they requested (Phase 2 rule).
