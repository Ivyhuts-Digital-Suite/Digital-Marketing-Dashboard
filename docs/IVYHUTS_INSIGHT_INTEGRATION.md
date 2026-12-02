# Ivyhuts Insight integration

Pulse Grow copies business-level market data from the private, read-only **Ivyhuts Insight Pulse Grow API (v1)** and
uses it in opportunity discovery, research and strategy. The provider's own contract is documented in the Insight
repository (`docs/PULSE_GROW_INTEGRATION.md`).

This is separate from **Ivyhuts website data** (service `ivyhutsInsight`), the older public website connector for
countries, cities, universities and listings, which is unchanged apart from its label.

## 1. Architecture

```
Browser ──▶ Pulse Grow API (/api/v1/ivyhuts-insight/*) ──▶ MongoDB (copied data)
                      │                                         ▲
                      └─▶ BullMQ queue ─▶ worker ──HTTPS + Bearer──▶ Ivyhuts Insight
```

The browser never calls Insight. There is no database connection to Insight and nothing is written there.

| Part | Location (`apps/api/src/modules/ivyhuts-insight/`) |
| --- | --- |
| Allowed addresses (SSRF rules) | `address.ts` |
| Pinned HTTPS transport | `transport.ts` |
| Typed provider client, pagination, error mapping | `client.ts` |
| Settings, connection test, discovery, status | `connection.service.ts` |
| Synchronization, retries, schedule, recovery | `sync.service.ts` |
| Filtered reads, market view, facts with provenance | `query.service.ts` |
| Opportunity evidence | `evidence.ts` |
| Routes | `insight.routes.ts` |
| Models | `models.ts` |

Web: `apps/web/src/features/insight/` (settings card on Integration & AI settings; market panel on the Discover stage).

## 2. Setup

Server requirements:

- `TOKEN_ENCRYPTION_KEY` is set (secrets cannot be stored without it).
- For background and scheduled synchronization: `REDIS_URL`, and the worker running (`npm run dev:worker` locally).
  Without Redis the API process runs manual synchronizations itself, with no retries, and nothing runs on a schedule.

No new environment variable is needed, and no Insight value belongs in any environment file or `NEXT_PUBLIC_` variable.

### Connecting

1. On Insight: `PULSE_GROW_API_ENABLED=true` and `PULSE_GROW_API_SECRET` (32 characters or more) are set, and the
   deployment includes the Pulse Grow API.
2. In Pulse Grow, as an administrator: **Workspace → Integration & AI settings → Research → Ivyhuts Insight**.
3. **API base URL**: `https://YOUR_INSIGHT_DOMAIN/api/integrations/pulse-grow` (the site address alone also works).
4. **API secret**: paste it into the password field. **Save**.
5. **Test connection**. Expect *Connected* and “7 of 8 datasets are available”.
6. Tick **Enable integration**.
7. **Synchronize now**. Watch the progress and the dataset table.
8. Optionally tick **Synchronize automatically** and adjust each dataset's frequency.

## 3. Credential handling

- The address and secret are stored per organization in the existing encrypted service configuration
  (`ServiceConfig`, service `insightApi`): AES-256-GCM, bound to organization, service and field.
- There is no server-wide default: an organization can only use a secret it saved itself.
- The secret is write-only. Responses carry a masked indicator (last four characters). It is not in job payloads,
  run records, logs, audit entries or error messages.
- Changing the host without entering a new secret deletes the saved secret. Data copied from the previous address is
  removed at the next synchronization.
- Replacing the credentials while a synchronization runs stops it before it swaps any dataset.

## 4. Security

- HTTPS is required. Outside production only the machine itself (`localhost`) may use plain http.
- Private, link-local, metadata and other non-public addresses are refused, as are single-label and `.internal`-style
  names and addresses with credentials, queries or other paths.
- At connection time the host is resolved, every address is checked, and the connection is made to the checked
  address (no DNS rebinding window).
- Redirects are never followed, so the bearer token cannot reach another host.
- Requests are `GET` only, time limited (20 s) and size limited.
- Configuration, tests and synchronization need `settings:services_manage`; copied data needs `intelligence:read`.
  Every query is organization scoped. Test and sync endpoints are rate limited per member.
- Errors shown and stored use fixed wording; provider response bodies are never repeated.

## 5. Pulse Grow endpoints (`/api/v1/ivyhuts-insight`)

| Method and path | Purpose | Permission |
| --- | --- | --- |
| `GET /status` | Connection, counts, datasets, active run, errors | read |
| `PUT /config` | `baseUrl`, `apiSecret` (replace), `enabled`, `autoSync`, `intervals` | manage |
| `DELETE /config` | Remove credentials and switch off (copied data stays, unused) | manage |
| `POST /test` | Calls `/health` and `/datasets` | manage |
| `POST /datasets/discover` | Reads the dataset list again | manage |
| `POST /sync` | Queue a synchronization (`{ datasets? }`), returns `202` with the run | manage |
| `POST /datasets/:dataset/sync` | Queue one dataset | manage |
| `GET /runs`, `GET /runs/:runId` | History (`failedOnly=true` for problems) | manage |
| `GET /datasets` | Dataset states | read |
| `GET /datasets/:dataset/summary` | Counts, countries, date range | read |
| `GET /datasets/:dataset/records` | `country`, `city`, `postcode`, `available`, `page`, `limit` | read |
| `GET /market` | Market view for the Discover stage (`country`, `city`) | read |

Non-administrators do not receive the address, the secret indicator or error details.

## 6. Datasets and storage

| Dataset | Insight endpoint | Record key | Kept |
| --- | --- | --- | --- |
| Overview | `/overview` | `overview` | latest copy |
| Countries | `/countries` | country | latest copy |
| Inventory | `/inventory` | property id, country, city | latest copy |
| Market insights | `/market-insights` | country, city, currency | latest copy |
| Postcode insights | `/postcode-insights` | country, city, postcode | latest copy |
| Sold-out trend | `/sold-out-trend` | site or country, date | all days (history) |
| Intake dates | `/intake-dates` | country, intake name | latest copy |
| Student intake statistics | none | | **not available** |

Collections: `InsightConnection` (switches, frequencies, connection state), `InsightDatasetState` (one per dataset),
`InsightRecord` (rows as received, unique on organization, dataset, generation, key), `InsightSyncRun` (history, kept
90 days).

- Rows are stored as the provider sent them. `null` stays `null` (unknown, never zero); unknown extra fields are kept.
- A new snapshot is written beside the current copy and replaces it only after every page was stored. A failed
  synchronization leaves the earlier copy in use.
- An unchanged snapshot that is already stored completely is not read again.
- Trend history is upserted by day (site, and up to 40 countries); later runs read from the last stored day.
- If a new snapshot arrives while paging, paging starts again. A too-large page is requested in smaller pieces.
- Properties are stored once, in `InsightRecord`; no other collection copies them.

## 7. Synchronization and workers

- Queue `ivyhuts-insight-sync` (worker concurrency 2). Job payload: organization id, run id, dispatch number.
- One active run per organization (unique index). A further request adds its datasets to that run.
- A run's lease stops two workers processing it. Temporary failures (outage, timeout) retry up to 4 attempts with
  exponential backoff from 30 s; finished datasets are not repeated. A rate limit delays the job by `Retry-After`.
  A rejected secret or a switched-off provider fails at once.
- Requests are paced about one per 1.1 s to stay under the provider's 60 per minute.
- Scheduler job `insight-scheduler` runs every 5 minutes: starts due datasets for organizations with automatic
  synchronization, and re-dispatches interrupted runs. After a rejected secret it waits 6 hours.
- The worker closes with the other workers on shutdown; an interrupted run is recovered after its lease expires.

Default frequencies (configurable: 30 minutes to 7 days): inventory every 30 minutes; all others every 24 hours.

## 8. Freshness

| Term | Meaning |
| --- | --- |
| Source captured | `meta.lastUpdatedAt` (for trend rows, `capturedAt`) |
| Synchronized | When Pulse Grow copied it |
| Stale | Capture older than `meta.freshness.staleAfterHours` (default 26 h), or the provider said so |

`meta.generatedAt` is never used as a data date. The synchronization frequency does not make source data newer:
Insight saves about one snapshot a day, so copying inventory every 30 minutes usually finds nothing new. The capture
time is also not when each property was read from Amber; values can be older (see the Insight documentation).

## 9. Use in workflows

Only while the integration is enabled, only synchronized datasets, only aggregates relevant to the place concerned.
Individual property records are never sent to AI prompts.

| Where | What happens |
| --- | --- |
| Discover stage | Market panel: totals, trend, cities, postcodes, ideas split into *Observed* and *Suggestion* |
| Blog, LinkedIn, Remotion, UGC, Meta, Google Ads opportunity discovery | “Ivyhuts Insight” evidence for the place the idea is about (or all listings), with provenance |
| Research (all objectives) | Capability `insight_market`: sources and metric findings that flow into strategies and drafts as evidence |
| Strategise | Evidence ids `I1…` for places the strategy names (otherwise all listings), with a rule to keep observation and recommendation apart |

Provenance recorded with each figure: provider, dataset, source capture time, snapshot date, synchronization time,
country, city, postcode, record key and whether it was stale when used. It is stored on opportunity evidence,
research sources and strategy evidence. Stale figures lower finding confidence and are labelled.

Rules: listed inventory and asking prices are not student demand or intake; prices have no captured billing period and
are never compared across currencies; nothing creates or launches campaigns, changes budgets, publishes content or
skips an approval.

## 10. Troubleshooting

| Symptom | Likely cause and action |
| --- | --- |
| Authentication failed | Secret differs from `PULSE_GROW_API_SECRET`; re-enter it. After rotating on Vercel, redeploy first |
| Integration disabled | `PULSE_GROW_API_ENABLED` is not exactly `true` on Insight, or Insight was not redeployed |
| Provider unavailable | Wrong domain, deployment without the API, or Insight's store is down |
| Invalid response | The address does not serve the v1 API (for example an HTML page), or the contract changed |
| Dataset discovery failed | `/health` works but `/datasets` does not |
| Connected, but data requests fail | Health reports the database as unavailable on Insight |
| Datasets synchronized but empty, “no completed data snapshot” | Insight has no successful daily snapshot yet |
| Everything stale | Insight's daily crawl or digest has not completed for over 26 hours |
| Jobs stay “Waiting” | The worker is not running, or Redis is down |
| “The address must resolve to a public host” | The domain resolves to a private address |

## 11. Known limitations

- Insight's intake dates are typical months, currently all marked `placeholder`: no years, dates or deadlines.
- Insight serves no student intake statistics; source countries come from UNESCO (section 12).
- University ideas use country-level figures: Insight has no university data.
- Prices: billing period unknown; a city shows only the first currency seen.
- Inventory may be incomplete when `meta.completeness.complete` is false (shown on the dataset).
- Confirm that the Amber partner agreement permits passing catalogue data to a second application.
- Automated tests use a synthetic provider. Live connection must be verified with the real address and secret.

## 12. Recommendations

**Recommended now** appears on the dashboard, the Discover stage and every objective's discovery page.

1. Intake months come from Insight's `/intake-dates`; inventory from `countries` and `market-insights`.
2. Only destinations with available listings are considered. The intake starting soonest within 6 months comes
   first, then ones with applications typically open.
3. Source countries come from the **UNESCO Institute for Statistics** (internationally mobile students by origin) and
   income per person from the **World Bank** (GNI per capita, Atlas method). Among the 15 largest senders, the two
   with the highest income are recommended. Countries without an income figure are never ranked.
4. **Detailed report** lists every source country with students, income, year and rank; up to five can be picked.
5. **Use this configuration** (or the objective links) fills the two-location form: run in the chosen countries,
   about the destination and its city with most available listings, with the intake and a note of the basis.

Only country codes are sent to UNESCO and the World Bank; no key is needed. Figures are cached 30 days in
`PublicStudentFlow` and `PublicIncome` (public data, shared by all organizations) and refreshed after intake
synchronization or when the recommendations are opened. If a service is unreachable, the cached figures are used or
the panel says none are available.

Elsewhere: opportunity discovery treats Insight intake months as estimates (a recorded official date wins) and adds
“Student source markets” evidence; Meta and Google audience recommendations repeat that basis; research adds typical
intakes and largest source countries.

Limits: UNESCO counts enrolled students in a past year, not next intake's demand; national income is not a family's
income; ranking by income favours smaller, richer senders over the largest ones.

## 13. Tests

`apps/api/test/ivyhuts-insight.test.ts` (synthetic provider in `test/fakes/fake-insight.ts`) and
`market-recommendations.test.ts`, `ivyhuts-insight-queue-redis.test.ts` (real BullMQ; needs `TEST_REDIS_URL`, use a separate logical database).
