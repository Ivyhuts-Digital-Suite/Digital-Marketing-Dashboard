import {
  Activity,
  Clapperboard,
  Compass,
  Radar,
  TrendingUp,
  BellRing,
  Bot,
  Brain,
  Cpu,
  FlaskConical,
  Lightbulb,
  LineChart,
  Target,
  BookUser,
  Building,
  Building2,
  CalendarClock,
  CalendarDays,
  ClipboardList,
  ClipboardCheck,
  Library,
  Palette,
  PenSquare,
  ChartColumn,
  FileChartColumn,
  Gauge,
  Handshake,
  LayoutDashboard,
  Megaphone,
  Plug,
  Route,
  Search,
  Settings,
  Share2,
  SquareKanban,
  UserPlus,
  Users,
  UsersRound,
  Wallet,
  Webhook,
  type LucideIcon,
  KeyRound,
  FileSpreadsheet,
  GitBranch,
  ShieldCheck,
  Sparkles,
  Briefcase,
  Wrench,
  BarChart3,
  Eye,
  GraduationCap,
} from 'lucide-react';
import { STAGE_BY_ID, stageForPath } from './workflow';
import { OBJECTIVES, objectiveForPath, objectiveHref } from './objectives';
import { PERMISSIONS, type Permission } from '@mp/shared';

export interface NavItem {
  title: string;
  href: string;
  icon: LucideIcon;
  description: string;
  /** `available` modules are functional now; `planned` modules render an honest placeholder. */
  status: 'available' | 'planned';
  /** Milestone in which a planned module is scheduled. */
  milestone?: string;
  /** Planned capabilities, shown on the placeholder page. */
  capabilities?: string[];
  /** Hide the entry from members who lack this permission. */
  permission?: Permission;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

/** Catalog of every module (grouped by original area); the sidebar is built from it by journey stage. */
const MODULES: NavSection[] = [
  {
    title: 'Objectives',
    items: OBJECTIVES.map((o) => ({ title: o.title, href: objectiveHref(o.slug), icon: o.icon, status: 'available' as const, permission: o.permission, description: o.outcome })),
  },
  {
    title: 'Marketing',
    items: [
      { title: 'Marketing Workflow', href: '/workflow', icon: GitBranch, status: 'available', description: 'The nine-stage marketing lifecycle, from understanding the business to measuring results.' },
      { title: 'Approvals', href: '/approvals', icon: ShieldCheck, status: 'available', description: 'Every pending decision in one place: strategies, recommendations, content, videos and budget changes.' },
      { title: 'Budget Approvals & History', href: '/intelligence/optimization/actions', icon: ShieldCheck, permission: PERMISSIONS.OPTIMIZATION_READ, status: 'available', description: 'Proposed, approved and executed campaign changes with their full history.' },
      { title: 'Marketing Assistant', href: '/assistant', icon: Sparkles, permission: PERMISSIONS.AI_USE, status: 'available', description: 'Ask about your marketing; answers cite their sources.' },
    ],
  },
  {
    title: 'Workspace',
    items: [
      { title: 'Business & Brand', href: '/workspace/business', icon: Briefcase, status: 'available', description: 'Business profile, goals, audience, brand guidelines and market workbook: the context every stage uses.' },
      { title: 'All tools', href: '/tools', icon: Wrench, status: 'available', description: 'Every detailed tool, grouped by the workflow stage it serves.' },
    ],
  },
  {
    title: 'Home',
    items: [
      {
        title: 'Objective Center',
        href: '/dashboard',
        icon: LayoutDashboard,
        status: 'available',
        description: 'Choose a marketing objective; see work in progress, opportunities and results.',
      },
      {
        title: 'Marketing Analytics',
        href: '/marketing-analytics',
        icon: ChartColumn,
        status: 'available',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Cross-channel performance across Google Ads and Meta Ads.',
      },
      {
        title: 'Performance Alerts',
        href: '/marketing-analytics/alerts',
        icon: BellRing,
        status: 'available',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Rule-based alerts on spend, delivery, conversions and data freshness.',
      },
    ],
  },
  {
    title: 'Campaigns',
    items: [
      {
        title: 'All Campaigns',
        href: '/campaigns',
        icon: Megaphone,
        status: 'available',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Every synced campaign across connected ad accounts.',
      },
      {
        title: 'Google Ads',
        href: '/campaigns/google-ads',
        icon: Search,
        status: 'available',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Google Ads analytics: campaign types, keywords, search terms, devices and locations.',
      },
      {
        title: 'Meta Ads',
        href: '/campaigns/meta-ads',
        icon: Share2,
        status: 'available',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Meta Ads analytics: Facebook vs Instagram, ad sets, creatives, placements and audiences.',
      },
      {
        title: 'Budget Management',
        href: '/campaigns/budget',
        icon: Wallet,
        status: 'available',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Platform budgets vs. actual spend and utilization (monitoring only).',
      },
    ],
  },
  {
    title: 'CRM',
    items: [
      {
        title: 'CRM Overview',
        href: '/crm',
        icon: LayoutDashboard,
        status: 'available',
        permission: PERMISSIONS.DEALS_READ,
        description: 'Your tasks, meetings, open pipeline and recent sales activity.',
      },
      {
        title: 'Leads',
        href: '/crm/leads',
        icon: UserPlus,
        status: 'available',
        permission: PERMISSIONS.LEADS_READ,
        description: 'Individual leads from lead forms, website forms and manual entry, with attribution.',
      },
      {
        title: 'Lead Sources',
        href: '/crm/lead-sources',
        icon: Webhook,
        status: 'available',
        permission: PERMISSIONS.LEADS_READ,
        description: 'Website forms, Google Ads lead forms and Meta lead ads, with ingestion monitoring.',
      },
      {
        title: 'Contacts',
        href: '/crm/contacts',
        icon: BookUser,
        status: 'available',
        permission: PERMISSIONS.CONTACTS_READ,
        description: 'People you do business with, linked to their leads, companies and deals.',
      },
      {
        title: 'Companies',
        href: '/crm/companies',
        icon: Building2,
        status: 'available',
        permission: PERMISSIONS.COMPANIES_READ,
        description: 'Accounts with their contacts and deals.',
      },
      {
        title: 'Deals',
        href: '/crm/deals',
        icon: Handshake,
        status: 'available',
        permission: PERMISSIONS.DEALS_READ,
        description: 'Opportunities with amounts, stages, close dates and attribution.',
      },
      {
        title: 'Pipeline',
        href: '/crm/pipeline',
        icon: SquareKanban,
        status: 'available',
        permission: PERMISSIONS.DEALS_READ,
        description: 'Deals by stage, with per-currency totals.',
      },
      {
        title: 'Tasks & Meetings',
        href: '/crm/activities',
        icon: Activity,
        status: 'available',
        permission: PERMISSIONS.TASKS_READ,
        description: 'Follow-ups, reminders and meetings.',
      },
      {
        title: 'Sales Reports',
        href: '/crm/reports',
        icon: FileChartColumn,
        status: 'available',
        permission: PERMISSIONS.CRM_REPORTS_READ,
        description: 'Pipeline, forecast, rep performance and revenue attribution.',
      },
      {
        title: 'CRM Settings',
        href: '/crm/settings',
        icon: Settings,
        status: 'available',
        permission: PERMISSIONS.PIPELINES_MANAGE,
        description: 'Pipelines, stages and contact retention.',
      },
    ],
  },
  {
    title: 'Intelligence',
    items: [
      {
        title: 'Marketing Brain',
        href: '/intelligence/brain',
        icon: Brain,
        status: 'available',
        permission: PERMISSIONS.AI_READ,
        description: 'Business profile, audience, brand and performance intelligence with provenance.',
      },
      {
        title: 'Research',
        href: '/intelligence/research',
        icon: FlaskConical,
        status: 'available',
        permission: PERMISSIONS.AI_READ,
        description: 'Source-aware market, competitor and audience research.',
      },
      {
        title: 'Strategy',
        href: '/intelligence/strategy',
        icon: Target,
        status: 'available',
        permission: PERMISSIONS.AI_READ,
        description: 'Evidence-based marketing strategies for review.',
      },
      {
        title: 'Analytics Intelligence',
        href: '/intelligence/analytics',
        icon: LineChart,
        status: 'available',
        permission: PERMISSIONS.AI_READ,
        description: 'Findings from your marketing and sales data, explained.',
      },
      {
        title: 'Recommendations',
        href: '/intelligence/recommendations',
        icon: Lightbulb,
        status: 'available',
        permission: PERMISSIONS.AI_READ,
        description: 'AI proposals with evidence, for human review.',
      },
      {
        title: 'AI Activity',
        href: '/intelligence/activity',
        icon: Cpu,
        status: 'available',
        permission: PERMISSIONS.AI_USAGE_READ,
        description: 'Agent runs, usage, cost and AI settings.',
      },
      {
        title: 'Marketing Chat',
        href: '/intelligence/chat',
        icon: Bot,
        status: 'available',
        permission: PERMISSIONS.AI_USE,
        description: 'Ask questions about your marketing and sales data; answers cite their sources.',
      },
      {
        title: 'Optimization',
        href: '/intelligence/optimization',
        icon: Gauge,
        status: 'available',
        permission: PERMISSIONS.OPTIMIZATION_READ,
        description: 'Evidence-backed budget and pause/resume proposals, approval and execution history.',
      },
      {
        title: 'Audience Intelligence',
        href: '/intelligence/audience',
        icon: UsersRound,
        status: 'available',
        permission: PERMISSIONS.AUDIENCES_READ,
        description: 'Lead segments, their quality and outcomes, and platform audience breakdowns.',
      },
      {
        title: 'Advanced Analytics',
        href: '/intelligence/advanced',
        icon: Route,
        status: 'available',
        permission: PERMISSIONS.INSIGHTS_READ,
        description: 'Spend connected to CRM leads, deals and revenue; trends and anomalies.',
      },
    ],
  },
  {
    title: 'Content Studio',
    items: [
      {
        title: 'Content Studio',
        href: '/content-studio',
        icon: PenSquare,
        status: 'available',
        permission: PERMISSIONS.CONTENT_READ,
        description: 'Content production overview, generation status and next steps.',
      },
      {
        title: 'Briefs',
        href: '/content-studio/briefs',
        icon: ClipboardList,
        status: 'available',
        permission: PERMISSIONS.CONTENT_READ,
        description: 'Objective, audience, messaging and supporting evidence for content.',
      },
      {
        title: 'Content Library',
        href: '/content-studio/library',
        icon: Library,
        status: 'available',
        permission: PERMISSIONS.CONTENT_READ,
        description: 'Search, filter and group all content in collections.',
      },
      {
        title: 'Review Queue',
        href: '/content-studio/review',
        icon: ClipboardCheck,
        status: 'available',
        permission: PERMISSIONS.CONTENT_READ,
        description: 'Content waiting for review and approval.',
      },
      {
        title: 'Content Calendar',
        href: '/content-studio/calendar',
        icon: CalendarDays,
        status: 'available',
        permission: PERMISSIONS.CONTENT_READ,
        description: 'Internal planning calendar for approved and planned content.',
      },
      {
        title: 'Brand Guidelines',
        href: '/content-studio/settings',
        icon: Palette,
        status: 'available',
        permission: PERMISSIONS.CONTENT_READ,
        description: 'Voice, messaging rules, banned phrases and defaults used for all content.',
      },
    ],
  },
  {
    title: 'Reports',
    items: [
      {
        title: 'Reports',
        href: '/reports',
        icon: FileChartColumn,
        status: 'available',
        permission: PERMISSIONS.REPORTS_READ,
        description: 'Build, preview and download PDF / CSV reports.',
      },
      {
        title: 'Scheduled Reports',
        href: '/reports/scheduled',
        icon: CalendarClock,
        status: 'available',
        permission: PERMISSIONS.REPORTS_READ,
        description: 'Reports delivered on a schedule to authorized members, with delivery history.',
      },
    ],
  },
  {
    title: 'New',
    items: [
      {
        title: 'Command Center',
        href: '/command-center',
        icon: Compass,
        status: 'available',
        description: 'Marketing performance, competitors, trends, strategy, content and what needs attention — with evidence.',
      },
      {
        title: 'Research Hub',
        href: '/research',
        icon: FlaskConical,
        status: 'available',
        permission: PERMISSIONS.INTELLIGENCE_READ,
        description: 'Shared research with its sources, freshness and history. Objectives reuse it.',
      },
      {
        title: 'Competitors',
        href: '/intelligence/competitors',
        icon: Radar,
        status: 'available',
        permission: PERMISSIONS.INTELLIGENCE_READ,
        description: 'Competitor profiles, public-source scans and Ad Library history.',
      },
      {
        title: 'Market Workbook',
        href: '/intelligence/market-workbook',
        icon: FileSpreadsheet,
        status: 'available',
        permission: PERMISSIONS.INTELLIGENCE_READ,
        description: 'The Brands to Ads workbook: brands, ads and creative patterns with their source rows.',
      },
      {
        title: 'Market Trends',
        href: '/intelligence/trends',
        icon: TrendingUp,
        status: 'available',
        permission: PERMISSIONS.INTELLIGENCE_READ,
        description: 'Industry and customer trends with dated evidence, tracked over time.',
      },
      {
        title: 'Video Production',
        href: '/content-studio/video',
        icon: Clapperboard,
        status: 'available',
        permission: PERMISSIONS.CONTENT_READ,
        description: 'SOP-governed vertical videos: plan, QA, Remotion render and review.',
      },
    ],
  },
  {
    title: 'Workspace',
    items: [
      {
        title: 'Organizations',
        href: '/workspace/organizations',
        icon: Building,
        status: 'available',
        description: 'Organizations you belong to.',
      },
      {
        title: 'Team & Organization',
        href: '/workspace/team',
        icon: Users,
        status: 'available',
        permission: PERMISSIONS.MEMBERS_READ,
        description: 'Members, roles and invitations.',
      },
      {
        title: 'Integrations',
        href: '/workspace/integrations',
        icon: Plug,
        status: 'available',
        permission: PERMISSIONS.INTEGRATIONS_READ,
        description: 'Advertising platform connections.',
      },
      {
        title: 'Integration & AI Settings',
        href: '/workspace/service-settings',
        icon: KeyRound,
        status: 'available',
        permission: PERMISSIONS.SETTINGS_SERVICES_MANAGE,
        description: 'The active AI provider and credentials for research, media and advertising services.',
      },
      {
        title: 'System Activity',
        href: '/workspace/activity',
        icon: Activity,
        status: 'available',
        permission: PERMISSIONS.AI_READ,
        description: 'Autopilot cycles, automatic tasks, intelligence changes and workspace audit events.',
      },
      {
        title: 'Settings',
        href: '/workspace/settings',
        icon: Settings,
        status: 'available',
        description: 'Organization, profile, security and audit log.',
      },
    ],
  },
];


const BY_HREF = new Map(MODULES.flatMap((s) => s.items).map((i) => [i.href, i]));
const pick = (...hrefs: string[]) => hrefs.map((h) => BY_HREF.get(h)).filter((i): i is NavItem => Boolean(i));

/** Look up any module (tool) by its route. */
export const findModule = (href: string) => BY_HREF.get(href);

const entry = (title: string, href: string, icon: LucideIcon, description: string, permission?: Permission): NavItem => ({ title, href, icon, description, status: 'available', ...(permission && { permission }) });

/**
 * Primary navigation: the objective you want to achieve, the intelligence behind it, and the
 * management of the workspace. "Home" keeps the cross-cutting entries (Objective Center, workflow,
 * approvals, assistant). Every other route stays reachable through its workflow stage, its
 * contextual panels, and the "All tools" index; no URL changed.
 */
export const NAVIGATION: NavSection[] = [
  { title: 'Home', items: pick('/dashboard', '/workflow', '/approvals', '/assistant') },
  { title: 'Objectives', items: OBJECTIVES.map((o) => BY_HREF.get(objectiveHref(o.slug))!) },
  {
    title: 'Marketing Intelligence',
    items: [
      entry('Analyse', '/workflow/analyse', LineChart, 'What is happening and why, across ads, campaigns, leads and pipeline.'),
      entry('Discover', '/workflow/discover', Eye, 'The external market: competitors, trends and audience needs, each with its source and date.'),
      entry('Competitor Intelligence', '/intelligence/competitors', Radar, 'Competitor profiles, public-source scans and Ad Library history.', PERMISSIONS.INTELLIGENCE_READ),
      entry('Strategise', '/workflow/strategise', Target, 'Evidence-based marketing direction you can review and approve.'),
      entry('CRM', '/crm', Handshake, 'Leads, contacts, deals and pipeline with attribution.', PERMISSIONS.DEALS_READ),
      entry('Measure', '/workflow/measure', BarChart3, 'Compare outcomes with objectives.'),
      entry('Learn', '/intelligence/brain', GraduationCap, 'The Marketing Brain: what the business is, and what has been verified to work.', PERMISSIONS.AI_READ),
      entry('Optimize', '/intelligence/optimization', Gauge, 'Evidence-backed budget and pause/resume proposals, with approval and history.', PERMISSIONS.OPTIMIZATION_READ),
    ],
  },
  { title: 'Management', items: [...pick('/content-studio/library'), ...pick('/workspace/integrations'), ...pick('/workspace/settings')] },
];

/** Routes that share a primary-navigation entry with another route. */
const NAV_ALIASES: Array<[string, string]> = [
  ['/workspace/team', '/workspace/settings'],
  ['/workspace/organizations', '/workspace/settings'],
  ['/workspace/service-settings', '/workspace/integrations'],
  ['/workspace/business', '/workflow'],
  ['/intelligence/chat', '/assistant'],
  ['/command-center', '/dashboard'],
  // Existing tools that are the home of an objective or an intelligence entry.
  ['/content-studio/video', '/objectives/remotion-videos'],
  ['/campaigns/meta-ads', '/objectives/meta-campaigns'],
  ['/campaigns/google-ads', '/objectives/google-ads'],
  ['/crm/reports', '/workflow/measure'],
  ['/crm', '/crm'],
  ['/intelligence/competitors', '/intelligence/competitors'],
  ['/intelligence/optimization', '/intelligence/optimization'],
  ['/intelligence/brain', '/intelligence/brain'],
  ['/content-studio/library', '/content-studio/library'],
];

const ALL_ITEMS = MODULES.flatMap((section) => section.items.map((item) => ({ section: section.title, item })));

export function findNavItem(href: string): { section: string; item: NavItem } | undefined {
  return ALL_ITEMS.find(({ item }) => item.href === href);
}

/** Longest module matching the pathname (so /campaigns/google-ads beats /campaigns). Used for titles and breadcrumbs. */
export function matchNavItem(pathname: string): { section: string; item: NavItem } | undefined {
  const hit = ALL_ITEMS.filter(({ item }) => pathname === item.href || pathname.startsWith(`${item.href}/`)).sort((a, b) => b.item.href.length - a.item.href.length)[0];
  if (!hit) return undefined;
  const stage = stageForPath(pathname);
  return { section: stage ? STAGE_BY_ID[stage].title : hit.section, item: hit.item };
}

/** The href of the primary-navigation entry that should look "current" for a pathname. */
export function activeNavHref(pathname: string): string | null {
  const under = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  if (pathname === '/dashboard') return '/dashboard';
  const objective = objectiveForPath(pathname);
  if (objective) return objectiveHref(objective);
  // Longest alias prefix wins, so /crm/reports (Measure) beats /crm.
  const alias = NAV_ALIASES.filter(([from]) => under(from)).sort((x, y) => y[0].length - x[0].length)[0];
  if (alias) return alias[1];
  for (const href of ['/approvals', '/assistant', '/workspace/integrations', '/workspace/settings']) if (under(href)) return href;
  // The four lifecycle stages with their own entry; every other lifecycle route lives under the workflow map.
  const stage = stageForPath(pathname);
  if (stage === 'analyse' || stage === 'discover' || stage === 'strategise' || stage === 'measure') return `/workflow/${stage}`;
  if (under('/content-studio')) return '/content-studio/library';
  if (under('/workflow') || stage) return '/workflow';
  return null;
}
