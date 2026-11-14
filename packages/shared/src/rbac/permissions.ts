/**
 * Permission catalog. Code checks permissions, never role names, so roles can be
 * reshaped (or made customizable per organization) without touching business logic.
 */
export const PERMISSIONS = {
  // Organization management
  ORGANIZATION_READ: 'organization:read',
  ORGANIZATION_UPDATE: 'organization:update',
  ORGANIZATION_ARCHIVE: 'organization:archive',

  // User / membership management
  MEMBERS_READ: 'members:read',
  MEMBERS_INVITE: 'members:invite',
  MEMBERS_UPDATE_ROLE: 'members:update_role',
  MEMBERS_REMOVE: 'members:remove',

  // Advertising integrations
  INTEGRATIONS_READ: 'integrations:read',
  INTEGRATIONS_MANAGE: 'integrations:manage',

  // Campaigns
  CAMPAIGNS_READ: 'campaigns:read',
  CAMPAIGNS_UPDATE: 'campaigns:update',
  CAMPAIGNS_BUDGET_UPDATE: 'campaigns:budget_update',
  CAMPAIGNS_PAUSE_RESUME: 'campaigns:pause_resume',
  /** Reserved for a future milestone. Not granted to any role; no endpoint exists. */
  CAMPAIGNS_CREATE: 'campaigns:create',

  // Leads & CRM
  LEADS_READ: 'leads:read',
  /** Manual lead entry and API imports. */
  LEADS_CREATE: 'leads:create',
  /** Edit contact details, status, owner and notes. */
  LEADS_UPDATE: 'leads:update',
  /** Duplicate resolution, attribution overrides, raw provider payload access, ingestion retries. */
  LEADS_MANAGE: 'leads:manage',
  LEADS_EXPORT: 'leads:export',
  /** Erasure of a lead's personal data (data-subject requests). */
  LEADS_DELETE: 'leads:delete',
  /** Configure lead sources: website forms, Google lead form webhooks, Meta Lead Ads pages. */
  LEAD_SOURCES_MANAGE: 'lead_sources:manage',

  // CRM (M5). Record-level visibility: without CRM_ACCESS_ALL a member sees only CRM records
  // (leads, contacts, companies, deals, tasks, meetings) they own, are assigned or that were
  // shared with them.
  CONTACTS_READ: 'contacts:read',
  CONTACTS_CREATE: 'contacts:create',
  CONTACTS_UPDATE: 'contacts:update',
  /** Erasure / anonymization of a contact's personal data. */
  CONTACTS_DELETE: 'contacts:delete',
  COMPANIES_READ: 'companies:read',
  COMPANIES_CREATE: 'companies:create',
  COMPANIES_UPDATE: 'companies:update',
  /** Archive a company (companies are never hard-deleted). */
  COMPANIES_DELETE: 'companies:delete',
  DEALS_READ: 'deals:read',
  DEALS_CREATE: 'deals:create',
  DEALS_UPDATE: 'deals:update',
  /** Archive an open or lost deal (won deals are financial history and stay). */
  DEALS_DELETE: 'deals:delete',
  /** Override the stage's default win probability on a deal. */
  DEALS_SET_PROBABILITY: 'deals:set_probability',
  PIPELINES_MANAGE: 'pipelines:manage',
  TASKS_READ: 'tasks:read',
  TASKS_CREATE: 'tasks:create',
  TASKS_UPDATE: 'tasks:update',
  MEETINGS_READ: 'meetings:read',
  MEETINGS_CREATE: 'meetings:create',
  MEETINGS_UPDATE: 'meetings:update',
  NOTES_CREATE: 'notes:create',
  CRM_REPORTS_READ: 'crm_reports:read',
  CRM_EXPORT: 'crm:export',
  /** Organization-wide visibility of CRM records (otherwise: owned / assigned / shared only). */
  CRM_ACCESS_ALL: 'crm:access_all',
  /** Change record owners and sharing. */
  CRM_ASSIGN: 'crm:assign',
  /** Retention policy and runs. */
  CRM_RETENTION_MANAGE: 'crm:retention_manage',

  // AI
  /** View Marketing Brain, research, strategies, analyses and recommendations (within record access). */
  AI_READ: 'ai:read',
  /** Run AI analyses and Marketing Brain refreshes. */
  AI_USE: 'ai:use',
  /** Edit and verify Marketing Brain facts. */
  AI_MANAGE: 'ai:manage',
  /** Create, save and archive research. */
  AI_RESEARCH_MANAGE: 'ai:research_manage',
  /** Generate, revise and archive strategies. */
  AI_STRATEGY_MANAGE: 'ai:strategy_manage',
  /** Accept / reject recommendations and strategy proposals (approval only, never execution). */
  AI_RECOMMENDATIONS_REVIEW: 'ai:recommendations_review',
  /** AI execution history, usage and cost. */
  AI_USAGE_READ: 'ai:usage_read',
  /** Budgets, agent configuration and redacted execution inspection. */
  AI_SETTINGS_MANAGE: 'ai:settings_manage',

  // Optimization & approved execution (M7)
  /** View optimization opportunities, proposed actions and execution history. */
  OPTIMIZATION_READ: 'optimization:read',
  /** Run optimization analyses and propose campaign actions (proposals never execute on their own). */
  OPTIMIZATION_PROPOSE: 'optimization:propose',
  /**
   * Approve or reject proposed actions. Approval triggers execution, so the approver also needs the
   * campaign permission for the action (campaigns:budget_update or campaigns:pause_resume).
   */
  OPTIMIZATION_APPROVE: 'optimization:approve',
  /** Enable execution and configure safety limits. */
  OPTIMIZATION_SETTINGS_MANAGE: 'optimization:settings_manage',

  // Advanced analytics & audience intelligence (M8)
  /** Funnel, channel, trend and anomaly analysis across advertising and CRM data (within record access). */
  INSIGHTS_READ: 'insights:read',
  /** Audience segments over CRM leads and platform audience breakdowns (aggregates only). */
  AUDIENCES_READ: 'audiences:read',
  /** Create, edit and delete saved segment definitions. */
  AUDIENCES_MANAGE: 'audiences:manage',

  // Content Studio (M11). Content is visible to every member with content:read; editing someone
  // else's content needs content:manage. Approval never publishes anything.
  CONTENT_READ: 'content:read',
  CONTENT_CREATE: 'content:create',
  CONTENT_UPDATE: 'content:update',
  /** Archive (soft-delete) and restore content. */
  CONTENT_DELETE: 'content:delete',
  CONTENT_APPROVE: 'content:approve',
  /** Place approved content on the internal calendar (never on an external platform). */
  CONTENT_SCHEDULE: 'content:schedule',
  /** Edit, archive or reassign content owned by other members. */
  CONTENT_MANAGE: 'content:manage',
  /** Use AI generation (also needs ai:use; budgets and provider availability apply). */
  CONTENT_GENERATE: 'content:generate',
  CONTENT_ASSETS_MANAGE: 'content:assets_manage',
  CONTENT_SETTINGS_MANAGE: 'content:settings_manage',
  CONTENT_PERFORMANCE_READ: 'content:performance_read',

  // Marketing intelligence (M13): competitor profiles and snapshots, market trends, campaign
  // intelligence and the Command Center. Scans also need ai:use.
  INTELLIGENCE_READ: 'intelligence:read',
  INTELLIGENCE_MANAGE: 'intelligence:manage',
  /** Generate images and render videos (media cost limits apply). */
  MEDIA_GENERATE: 'media:generate',

  /** Manage dashboard-stored credentials and the active AI provider (administrators). */
  SETTINGS_SERVICES_MANAGE: 'settings:services_manage',

  // Analytics configuration: conversion definitions, alert thresholds, alert acknowledgement
  ANALYTICS_MANAGE: 'analytics:manage',

  // Reports
  REPORTS_READ: 'reports:read',
  REPORTS_MANAGE: 'reports:manage',

  // Audit
  AUDIT_READ: 'audit:read',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS = Object.values(PERMISSIONS) as Permission[];

/** Permissions that exist in the catalog but are intentionally not grantable yet. */
export const RESERVED_PERMISSIONS: readonly Permission[] = [PERMISSIONS.CAMPAIGNS_CREATE];

export const GRANTABLE_PERMISSIONS = ALL_PERMISSIONS.filter((p) => !RESERVED_PERMISSIONS.includes(p));
