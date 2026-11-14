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
| Organic content performance, publishing to social/blog | **Not implemented** | Publication is recorded manually |
| Voice-over, stock footage | **Not implemented** | |

## Data flow

```
 Ad platforms ──sync──► Performance (M3) ─┐
 Forms / lead ads ────► Leads + CRM (M4/5)┼─► Campaign intelligence ─┐
 Marketing Brain (M6) ────────────────────┤                          │
 Research agent ─► saved research ────────┤                          ├─► intelligence context ─► Strategy ─► Content plan ─► Briefs ─► Content / images / video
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

| Feature | Needs |
|---|---|
| All AI features | One AI provider key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GOOGLE_GEMINI_API_KEY`) and `AI_PRICING` for cost tracking |
| Competitor and trend scans, research | `RESEARCH_SEARCH_PROVIDER` + `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY` |
| Meta Ad Library | `META_AD_LIBRARY_ACCESS_TOKEN` from a Meta developer account with identity verification |
| Image generation | `IMAGE_PROVIDER=openai` + `OPENAI_API_KEY` with image access (organization verification may be required for `gpt-image-1`) |
| Production file storage | `STORAGE_PROVIDER=s3` + bucket and keys (or an S3-compatible endpoint) |
| Video rendering | `VIDEO_RENDER_ENABLED=true`, Chrome Headless Shell on the render host, Remotion company license if applicable |
| IVYHUTS SOP | The real `IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf` to check the template against |

All values go in the server `.env` only; none are exposed to the web bundle.
