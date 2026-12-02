# Platform audit: feature inventory and data flow (M13)

## Feature inventory

| Area | Status | Notes |
|---|---|---|
| Google Ads / Meta Ads connections, sync, analytics (M2–M3) | Implemented | Live accounts pending verification (no credentials here) |
| Leads, attribution, CRM, forecasting (M4–M5) | Implemented | |
| AI orchestrator, Marketing Brain, Research, Strategy, Analytics agents (M6) | Implemented, reused | No new agents were added; competitor/trend scans run on the research agent, video plans on the content agent |
| Optimization, advanced analytics, audiences (M7–M8) | Implemented | |
| Reporting, Marketing Chat (M9) | Implemented, extended | Chat gained intelligence/content tools and confirmable actions |
| Content Studio (M11–M12) | Implemented, extended | Content plans from strategy, image generation, approval |
| Unified intelligence: campaign intelligence, competitors, trends, change events (M13) | New | [INTELLIGENCE.md](INTELLIGENCE.md) |
| Strategy engine: 20 sections, outdated flag (M13) | Extended | [STRATEGY_AGENT.md](STRATEGY_AGENT.md) |
| Command Center + "Why am I seeing this?" (M13) | New | [COMMAND_CENTER.md](COMMAND_CENTER.md) |
| Video production (M13) | New | [VIDEO_PRODUCTION.md](VIDEO_PRODUCTION.md) |
| Object storage (local / S3) (M13) | New | SigV4 without SDK |
| Dashboard-managed credentials, one active AI provider, per-organization Google/Meta apps (M14) | New | [SERVICE_SETTINGS.md](SERVICE_SETTINGS.md) |
| Brands to Ads workbook ingestion (M14) | New | [MARKET_WORKBOOK.md](MARKET_WORKBOOK.md) |
| IVYHUTS SOP v2.0 enforcement + source document (M14) | Extended | [VIDEO_PRODUCTION.md](VIDEO_PRODUCTION.md) |
| Organic content performance, publishing to social/blog | **Not implemented** | Publication is recorded manually |
| Voice-over, stock footage | **Not implemented** | |

## Data flow

```
 Ad platforms ──sync──► Performance (M3) ─┐
 Forms / lead ads ────► Leads + CRM (M4/5)┼─► Campaign intelligence ─┐
 Marketing Brain (M6) ────────────────────┤                          │
 Research agent ─► saved research ────────┤                          ├─► intelligence context ─► Strategy ─► Content plan ─► Briefs ─► Content / images / video
 Brands to Ads workbook ─► records (W) ──┤
 Search + Ad Library ─► competitor snaps ─┤                          │                    │
 Search ─► trends (≥2 dated sources) ─────┘                          │                    └─► Marketing Chat (read-only tools, actions → forms)
                                                                     └─► Command Center
 Every source change ─► intelligence event ─► "potentially outdated" flags (no AI call, no rewrite)
```

AI work only starts from a person's action (generate, scan, plan) or the existing scheduled Brain
refresh. Events never trigger AI tasks, so there are no AI call chains.

Chat actions (`CREATE_STRATEGY`, `CREATE_BRIEF`, `PLAN_VIDEO`, `SCAN_TRENDS`) are links that open the
prefilled form; the person confirms there. They are only offered to members with the target
permissions, and the target endpoint checks them again.

## Credentials and approvals still needed

Credentials are entered in **Workspace → Integration & AI settings** (no `.env` edit), except infrastructure secrets.

| Feature | Needs |
|---|---|
| All AI features | One AI provider key and model, selected as the active provider; `AI_PRICING` (server) for cost tracking |
| Competitor and trend scans, research | A Tavily or Brave key |
| Meta Ad Library | An access token from a Meta developer account with identity verification |
| Image generation | An OpenAI key with image access (organization verification may be required for `gpt-image-1`) |
| Production file storage | S3-compatible bucket, region, keys (or the local directory on a single server) |
| Google Ads / Meta | Your OAuth client (with Google Ads API access on its Cloud project) / Meta app, with the redirect URIs and webhook URL shown on the page registered |
| Video rendering | `VIDEO_RENDER_ENABLED=true`, Chrome Headless Shell on the render host, Remotion company license if applicable |
| IVYHUTS SOP | Attach `IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf` to the SOP; supply the approved logo, fonts, footage and voice-over |
| Market workbook | Upload the real `Brands to Ads.xlsx` and review the per-sheet import report |
