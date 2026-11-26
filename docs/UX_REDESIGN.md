# Pulse Grow UX/UI transformation: what was done, and what was not

**Read this first.** This is a foundation-led redesign, not a rewrite of every page. The shared design system was changed everywhere (so all 82 routes inherit it), and the highest-traffic experiences were redesigned on top of it. Many secondary pages (CRM, campaigns, reports, integrations, settings, approvals, the content editor and video tools) received the new look through shared components but **were not redesigned individually**. Section 6 lists exactly which. **No browser was available, so nothing was viewed or interacted with visually.** Verification is unit/render tests, lint, typecheck, build, and numeric contrast checks (section 5).

## 1. Audit findings

Found by reading the real routes and components (82 pages, about 22,000 lines of feature UI):

- **Already good, kept:** a deliberately small primary navigation (Marketing and Workspace groups), a persistent lifecycle bar, a nine-stage workflow map, a next-best-step card, a shared metric tile with sparkline and tooltip, a Kanban pipeline in the CRM, and a month-grid content calendar. The redesign builds on these rather than replacing them.
- **Generic palette:** violet/indigo primary, the "default dashboard" look the brief asks to avoid.
- **Low contrast text:** the "subtle" text token measured 3.6:1 on white (below the 4.5:1 minimum) and was used for small captions across the app.
- **Inconsistent shape and depth:** cards, tiles and panels mixed radii and used no shared elevation.
- **Duplicated UI:** Analyse had its own metric tile beside the shared one; collapsible detail was hand-built in several styles.
- **Text-heavy pages:** Analyse showed nine metrics per currency at once and long finding blocks; Content Studio's home was six identical count tiles plus lists; Strategise detail was a long document.
- **Weak empty and error states:** a grey icon box with a title; errors showed the raw server message and request id.
- **Metrics without meaning:** numbers were shown with terse definitions, not what they mean for the business.
- **The assistant was disconnected:** a generic "Ask the assistant" link with no context.

## 2. Design direction

An intelligent marketing workspace: calm, clear and a little warm. One restrained teal ("pulse") for action, a warm coral accent used sparingly for highlights, cool neutrals, large soft cards, and a pulse-line brand mark. Visual first (rings, funnels, timelines, proportional bars, sparklines), detail on demand (one disclosure pattern), and plain language for every number.

## 3. Design system (in code)

- **Tokens** (`apps/web/src/app/globals.css`): new light and dark palettes, accent colour, radii, two elevation levels, a hero gradient, one easing curve, plus `pg-hero`, `pg-rise`, `pg-lift`, `pg-draw` utilities. All motion is disabled under `prefers-reduced-motion`.
- **Contrast** was computed (OKLCH to sRGB luminance) rather than eyeballed: every text pair is at least 4.5:1 in both themes after raising the light "subtle" tone; success, warning and danger text on their soft backgrounds are 4.8 to 6.7:1; the platform blue/orange chart pair is unchanged.
- **Shared components** (`apps/web/src/components/ui/`): `ProgressRing`, `Funnel`, `InsightCard` (what happened, why it matters, next step, evidence on demand, with a text label and icon so colour is never alone), `Timeline`, `Disclosure`, `PulseMark` brand mark; upgraded `Card`, `MetricCard`, `EmptyState` (with a "what is the system doing" hint), `ErrorState` (plain-language `friendlyError`, no raw messages, a sign-in or retry action as appropriate).
- **Plain-language metrics** (`features/analytics/plain-language.ts`): `describeMetric` and `describeChange` turn values into sentences ("2.8% of the people who saw your ad clicked it."). They return nothing for a missing value, never invent a currency, keep platform numbers separate from CRM numbers, and claim no cause or profit.
- Existing token names (`bg-surface`, `text-muted`, ...) were kept, so existing pages pick up the new palette automatically.

## 4. Pages and components changed

- **Overview:** a hero that shows lifecycle progress as a ring, marketing health, the single next best step with its action, and what is waiting; a "Marketing pulse" strip (spend, leads, cost per lead with trends and plain meaning); the stage map restyled by state.
- **Shell and navigation:** brand mark, softer active states, lifecycle bar with a progress hairline, stage cards that show their state at a glance. The navigation structure and routes are unchanged.
- **Analyse:** the shared metric tile with trends and on-demand meaning; four headline metrics per currency with reach, clicks and rates one click away; a real funnel; findings as compact insight cards.
- **Strategise:** hero status band, lift-on-hover cards with confidence meters, and a real roadmap timeline on the strategy detail page.
- **Content Studio home:** a proportional production-pipeline bar, a 14-day schedule strip, insight-style opportunity cards, and the "what the studio knows" detail behind a disclosure.
- **Stage pages:** "Ask about this stage" opens the assistant with a stage-specific question pre-filled (`?ask=`). It only fills the box; the person chooses to send.
- **Everywhere:** cards, metric tiles, panels, empty states and error states.

## 5. Testing

| Check | Result |
|---|---|
| Web tests | 45 passed (13 new: plain-language wording and its safety rules, funnel maths, friendly errors, server-render smoke tests with accessibility assertions for every new component) |
| ESLint `--max-warnings=0`, typecheck, `npm run build` | clean |
| Contrast | computed numerically, both themes, all text pairs at least 4.5:1 |
| API | untouched in this phase |

**Not done:** no browser or visual testing, no responsive check at real widths, no keyboard or screen-reader walkthrough, no check of the dark theme by eye, no performance measurement. Responsive behaviour relies on existing patterns (the mobile drawer, scrolling lifecycle bar, horizontally scrolling tables) and on layouts built to wrap, but it was not observed. Data on every redesigned page is real and comes from existing APIs; no mock data was added.

## 6. What was preserved, and what was not redesigned

Preserved: all routes and navigation structure, every API contract, tenant isolation and permissions, all data-accuracy rules (separate currencies, no double-counting, no invented attribution), approval controls, and every existing action. No execution behaviour changed.

**Not individually redesigned** (they inherit the new tokens, cards, badges and states, and nothing more): CRM leads, contacts, companies, deals and reports (the Kanban board exists but was not changed); campaigns and the marketing-analytics pages; reports and scheduled reports; integrations and settings; the Approvals page; the content creation form, item editor, briefs, library, calendar and video tools; Discover's research, audience, trends and workbook pages; optimization; the command center page; onboarding and authentication.

## 7. Known limitations and remaining work

- Everything in section 6, in rough priority: Approvals, Discover pages, CRM list and lead detail, content editor, Execute and Optimize, reports.
- A visual review in a browser at phone, tablet and desktop widths, in light and dark, with keyboard and screen-reader passes. Expect small spacing and wrap fixes.
- Charts still use the existing line and bar components; a geographic map, heatmap and creative preview were not added because no existing data feeds them.
- A tiered contextual onboarding and a notification centre were not built.
- The assistant gets stage-aware prompts only; it cannot yet act on the current page's data beyond what its existing tools support.
- No new dependencies were added (the existing icon and chart libraries were enough).


---

# Milestone 2: new page compositions (second pass)

The first pass was mostly tokens and shared components. This pass changes how specific pages are composed, using real data only. **It is still not the whole product, and it was still never viewed in a browser** (none is available in this environment, and the dev stack lacks Redis), so the mandatory visual review has **not** happened.

## New interactive visuals (`apps/web/src/components/ui/`, `features/workflow/loop.tsx`)

- **Donut** (`donut.tsx`): share of a total. Ring segments and legend rows are buttons that report a selection, so a page can filter by it. Names, amounts and percentages are always in the legend (colour is never the only signal). It renders nothing for empty or all-zero data.
- **WorkflowLoop** (`loop.tsx`): the nine lifecycle stages as a loop of linked nodes coloured by their real state, with pending-decision badges, the next stage ringed, and a progress arc. A text list repeats it for screen readers.
- **StatusFlow** (`status-flow.tsx`): work moving through states with real counts (an unknown count shows a dash, never zero), each linking to where those items live.
- **PriorityBoard** (`priority-board.tsx`): initiatives by priority (rows) and phase (columns). Both are real initiative fields; there is no invented impact or effort score.

## Pages with new compositions

| Page | Before | Now |
|---|---|---|
| **Overview** | hero, four figures, a grid of nine stage cards, four list panels | hero, then one interactive **Marketing pulse** (three KPI tiles act as the chart selector over a 30-day trend split by platform) beside the **lifecycle loop**; the stage-card grid is removed because the loop replaces it; issue rows are compact (detail on demand) |
| **Analyse** | two stacked trend charts, bar list of channels, table | spend-by-channel **donut that filters the campaign table** (click Google or Meta), one trend chart with a spend/results toggle, a funnel, insight rails |
| **Strategise** (detail) | long initiative list | **priority-by-phase board** and roadmap timeline; initiative details behind a disclosure |
| **Understand** | list of "known / review" rows | completeness ring plus an **icon tile grid**; unknown items are dashed tiles |
| **Execute** | six identical number cards (one duplicated another) | a **status flow** from approved to scheduled to confirmed to published, plus "needs attention"; the duplicate was removed |
| **Measure** | four number cards | a **funnel** from enquiry to sale and a published-content tile |
| **Content Studio home** (pass 1) | six tiles and lists | proportional pipeline bar, 14-day schedule strip, opportunity cards |
| **Strategise workspace** (pass 1) | cards | status band, confidence meters |

## Tests

Web: 54 passed (9 new render and behaviour tests for the donut selection and arc placement, status flow, priority board and workflow loop). ESLint `--max-warnings=0`, typecheck and `npm run build` are clean. These are server-render and logic tests: they prove the markup, accessibility attributes and logic, **not** how the pages look or feel.

## Still not redesigned (they inherit tokens and shared components only)

Discover and Competitor Intelligence pages (research, audience, trends, workbook, the competitor ad gallery), the Create form, content editor, briefs, library, calendar and video tools, Plan, Review/Approvals, CRM (leads list and detail, contacts, companies, deals; the Kanban board is unchanged), campaigns and marketing analytics, Optimize and Learn, reports and scheduled reports, integrations and settings, the assistant layout, onboarding and sign-in. Not built: geographic maps (no data source exposes geography to the UI), a competitor positioning map (no positioning scores exist), a notification centre.

## Required before this can be called a redesign

A browser pass at phone, tablet and desktop widths in light and dark, with keyboard and screen-reader checks, fixing whatever it reveals; then the pages above.
