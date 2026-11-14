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
} from 'lucide-react';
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
    title: 'Overview',
    items: [
      {
        title: 'Dashboard',
        href: '/dashboard',
        icon: LayoutDashboard,
        status: 'available',
        description: 'Workspace overview, setup progress and recent activity.',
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
        title: 'Team Members',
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

/**
 * Sidebar organised around the marketing journey: Understand → Research → Analyse → Plan → Create
 * → Measure → Ask. Every existing route keeps its URL.
 */
export const NAVIGATION: NavSection[] = [
  { title: 'Home', items: pick('/command-center', '/dashboard') },
  { title: 'Understand', items: pick('/intelligence/brain', '/intelligence/audience') },
  { title: 'Research', items: pick('/intelligence/research', '/intelligence/competitors', '/intelligence/market-workbook', '/intelligence/trends') },
  { title: 'Analyse', items: pick('/marketing-analytics', '/marketing-analytics/alerts', '/campaigns', '/campaigns/google-ads', '/campaigns/meta-ads', '/campaigns/budget', '/intelligence/analytics', '/intelligence/advanced') },
  { title: 'Plan', items: pick('/intelligence/strategy', '/intelligence/recommendations', '/intelligence/optimization') },
  { title: 'Create', items: pick('/content-studio', '/content-studio/briefs', '/content-studio/library', '/content-studio/review', '/content-studio/calendar', '/content-studio/video', '/content-studio/settings') },
  { title: 'Measure', items: pick('/reports', '/reports/scheduled', '/crm', '/crm/leads', '/crm/lead-sources', '/crm/contacts', '/crm/companies', '/crm/deals', '/crm/pipeline', '/crm/activities', '/crm/reports', '/crm/settings') },
  { title: 'Ask', items: pick('/intelligence/chat', '/intelligence/activity') },
  { title: 'Workspace', items: pick('/workspace/organizations', '/workspace/team', '/workspace/integrations', '/workspace/service-settings', '/workspace/settings') },
];

const ALL_ITEMS = NAVIGATION.flatMap((section) => section.items.map((item) => ({ section: section.title, item })));

export function findNavItem(href: string): { section: string; item: NavItem } | undefined {
  return ALL_ITEMS.find(({ item }) => item.href === href);
}

/** Longest nav entry matching the pathname (so /campaigns/google-ads beats /campaigns). */
export function matchNavItem(pathname: string): { section: string; item: NavItem } | undefined {
  return ALL_ITEMS.filter(({ item }) => pathname === item.href || pathname.startsWith(`${item.href}/`)).sort(
    (a, b) => b.item.href.length - a.item.href.length,
  )[0];
}
