import {
  Activity,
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
  ChartColumn,
  FileChartColumn,
  Gauge,
  Handshake,
  Images,
  LayoutDashboard,
  Megaphone,
  Plug,
  Route,
  Search,
  Settings,
  Share2,
  Sparkles,
  SquareKanban,
  UserPlus,
  Users,
  UsersRound,
  Wallet,
  WandSparkles,
  Webhook,
  type LucideIcon,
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

export const NAVIGATION: NavSection[] = [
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
      {
        title: 'AI Insights',
        href: '/ai-insights',
        icon: Sparkles,
        status: 'planned',
        milestone: 'Advanced AI',
        permission: PERMISSIONS.AI_READ,
        description: 'Automatically surfaced anomalies, opportunities and risks.',
        capabilities: ['Anomaly detection on spend and conversions', 'Prioritized opportunities', 'Explanations grounded in your data'],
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
        title: 'Creatives',
        href: '/campaigns/creatives',
        icon: Images,
        status: 'planned',
        milestone: 'Campaign Management',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Ad creatives and their performance.',
        capabilities: ['Creative library across platforms', 'Performance by creative', 'Fatigue indicators'],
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
        title: 'AI Analyst',
        href: '/intelligence/ai-analyst',
        icon: Bot,
        status: 'planned',
        milestone: 'Advanced AI',
        permission: PERMISSIONS.AI_READ,
        description: 'Ask questions about your marketing and sales data.',
        capabilities: ['Natural-language analysis', 'Answers with cited data', 'Saved analyses'],
      },
      {
        title: 'Optimization',
        href: '/intelligence/optimization',
        icon: Gauge,
        status: 'planned',
        milestone: 'Advanced AI',
        permission: PERMISSIONS.AI_READ,
        description: 'Recommendations for budgets, bids and targeting.',
        capabilities: ['Prioritized recommendations', 'Human approval before execution', 'Every executed change audited'],
      },
      {
        title: 'Audience Intelligence',
        href: '/intelligence/audience',
        icon: UsersRound,
        status: 'planned',
        milestone: 'Advanced AI',
        permission: PERMISSIONS.AI_READ,
        description: 'Which audiences convert, and why.',
        capabilities: ['Segment performance', 'Lookalike suggestions', 'Audience overlap'],
      },
      {
        title: 'Creative Intelligence',
        href: '/intelligence/creative',
        icon: WandSparkles,
        status: 'planned',
        milestone: 'Advanced AI',
        permission: PERMISSIONS.AI_READ,
        description: 'What makes creatives perform.',
        capabilities: ['Creative element analysis', 'Fatigue prediction', 'Variant suggestions'],
      },
      {
        title: 'Attribution',
        href: '/intelligence/attribution',
        icon: Route,
        status: 'planned',
        milestone: 'Analytics',
        permission: PERMISSIONS.CAMPAIGNS_READ,
        description: 'Connect ad spend to pipeline and revenue.',
        capabilities: ['Multi-touch attribution models', 'Campaign-to-deal revenue', 'Channel contribution'],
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
        status: 'planned',
        milestone: 'Reporting',
        permission: PERMISSIONS.REPORTS_READ,
        description: 'Build and share performance reports.',
        capabilities: ['Report builder', 'Client-ready exports', 'Shareable links'],
      },
      {
        title: 'Scheduled Reports',
        href: '/reports/scheduled',
        icon: CalendarClock,
        status: 'planned',
        milestone: 'Reporting',
        permission: PERMISSIONS.REPORTS_READ,
        description: 'Reports delivered on a schedule.',
        capabilities: ['Daily, weekly and monthly schedules', 'Email delivery', 'Per-recipient permissions'],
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
        title: 'Settings',
        href: '/workspace/settings',
        icon: Settings,
        status: 'available',
        description: 'Organization, profile, security and audit log.',
      },
    ],
  },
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
