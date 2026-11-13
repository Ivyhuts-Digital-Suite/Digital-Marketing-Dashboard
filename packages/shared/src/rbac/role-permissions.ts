import { PERMISSIONS as P, GRANTABLE_PERMISSIONS, type Permission } from './permissions';
import { ROLE_RANK, type OrganizationRole, type PlatformRole } from './roles';

const BASE_MEMBER: Permission[] = [P.ORGANIZATION_READ, P.MEMBERS_READ];

/** Read-only, organization-wide CRM visibility (marketing roles and viewers). */
const CRM_READ_ONLY: Permission[] = [P.CONTACTS_READ, P.COMPANIES_READ, P.DEALS_READ, P.TASKS_READ, P.MEETINGS_READ, P.CRM_REPORTS_READ, P.CRM_ACCESS_ALL];

/** Day-to-day sales work on records the member can see. */
const CRM_SALES_WORK: Permission[] = [
  P.CONTACTS_READ,
  P.CONTACTS_CREATE,
  P.CONTACTS_UPDATE,
  P.COMPANIES_READ,
  P.COMPANIES_CREATE,
  P.COMPANIES_UPDATE,
  P.DEALS_READ,
  P.DEALS_CREATE,
  P.DEALS_UPDATE,
  P.TASKS_READ,
  P.TASKS_CREATE,
  P.TASKS_UPDATE,
  P.MEETINGS_READ,
  P.MEETINGS_CREATE,
  P.MEETINGS_UPDATE,
  P.NOTES_CREATE,
  P.CRM_REPORTS_READ,
];

export const ROLE_PERMISSIONS: Record<OrganizationRole, readonly Permission[]> = {
  ORGANIZATION_OWNER: GRANTABLE_PERMISSIONS,
  ADMIN: GRANTABLE_PERMISSIONS.filter((p) => p !== P.ORGANIZATION_ARCHIVE),
  MARKETING_MANAGER: [
    ...BASE_MEMBER,
    P.INTEGRATIONS_READ,
    P.INTEGRATIONS_MANAGE,
    P.CAMPAIGNS_READ,
    P.CAMPAIGNS_UPDATE,
    P.CAMPAIGNS_BUDGET_UPDATE,
    P.CAMPAIGNS_PAUSE_RESUME,
    P.LEADS_READ,
    P.LEADS_CREATE,
    P.LEADS_UPDATE,
    P.LEADS_MANAGE,
    P.LEADS_EXPORT,
    P.LEAD_SOURCES_MANAGE,
    ...CRM_READ_ONLY,
    P.AI_READ,
    P.AI_USE,
    P.AI_MANAGE,
    P.AI_RESEARCH_MANAGE,
    P.AI_STRATEGY_MANAGE,
    P.AI_RECOMMENDATIONS_REVIEW,
    P.AI_USAGE_READ,
    P.OPTIMIZATION_READ,
    P.OPTIMIZATION_PROPOSE,
    P.OPTIMIZATION_APPROVE,
    P.INSIGHTS_READ,
    P.AUDIENCES_READ,
    P.AUDIENCES_MANAGE,
    P.CONTENT_READ,
    P.CONTENT_CREATE,
    P.CONTENT_UPDATE,
    P.CONTENT_DELETE,
    P.CONTENT_APPROVE,
    P.CONTENT_SCHEDULE,
    P.CONTENT_MANAGE,
    P.CONTENT_GENERATE,
    P.CONTENT_ASSETS_MANAGE,
    P.CONTENT_SETTINGS_MANAGE,
    P.CONTENT_PERFORMANCE_READ,
    P.INTELLIGENCE_READ,
    P.INTELLIGENCE_MANAGE,
    P.MEDIA_GENERATE,
    P.ANALYTICS_MANAGE,
    P.REPORTS_READ,
    P.REPORTS_MANAGE,
  ],
  MARKETING_ANALYST: [
    ...BASE_MEMBER,
    P.INTEGRATIONS_READ,
    P.CAMPAIGNS_READ,
    P.LEADS_READ,
    P.LEADS_EXPORT,
    ...CRM_READ_ONLY,
    P.AI_READ,
    P.AI_USE,
    P.AI_RESEARCH_MANAGE,
    P.AI_USAGE_READ,
    P.OPTIMIZATION_READ,
    P.OPTIMIZATION_PROPOSE,
    P.INSIGHTS_READ,
    P.AUDIENCES_READ,
    P.AUDIENCES_MANAGE,
    P.CONTENT_READ,
    P.CONTENT_CREATE,
    P.CONTENT_UPDATE,
    P.CONTENT_GENERATE,
    P.CONTENT_ASSETS_MANAGE,
    P.CONTENT_PERFORMANCE_READ,
    P.INTELLIGENCE_READ,
    P.INTELLIGENCE_MANAGE,
    P.MEDIA_GENERATE,
    P.REPORTS_READ,
    P.REPORTS_MANAGE,
  ],
  SALES_MANAGER: [
    ...BASE_MEMBER,
    P.CAMPAIGNS_READ,
    P.LEADS_READ,
    P.LEADS_CREATE,
    P.LEADS_UPDATE,
    P.LEADS_MANAGE,
    P.LEADS_EXPORT,
    ...CRM_SALES_WORK,
    P.CRM_ACCESS_ALL,
    P.CRM_ASSIGN,
    P.CRM_EXPORT,
    P.DEALS_SET_PROBABILITY,
    P.DEALS_DELETE,
    P.COMPANIES_DELETE,
    P.PIPELINES_MANAGE,
    P.AI_READ,
    P.AI_USE,
    P.AI_RECOMMENDATIONS_REVIEW,
    P.OPTIMIZATION_READ,
    P.INSIGHTS_READ,
    P.AUDIENCES_READ,
    P.CONTENT_READ,
    P.CONTENT_PERFORMANCE_READ,
    P.INTELLIGENCE_READ,
    P.REPORTS_READ,
    P.REPORTS_MANAGE,
  ],
  // Record-level access: no CRM_ACCESS_ALL, so representatives see their own / shared records.
  SALES_REPRESENTATIVE: [...BASE_MEMBER, P.LEADS_READ, P.LEADS_CREATE, P.LEADS_UPDATE, ...CRM_SALES_WORK, P.AI_READ, P.AI_USE, P.INSIGHTS_READ, P.AUDIENCES_READ, P.REPORTS_READ],
  VIEWER: [...BASE_MEMBER, P.INTEGRATIONS_READ, P.CAMPAIGNS_READ, P.LEADS_READ, ...CRM_READ_ONLY, P.AI_READ, P.OPTIMIZATION_READ, P.INSIGHTS_READ, P.AUDIENCES_READ, P.CONTENT_READ, P.CONTENT_PERFORMANCE_READ, P.INTELLIGENCE_READ, P.REPORTS_READ],
};

export function permissionsForRole(role: OrganizationRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

/**
 * Effective permissions inside an organization. A platform SUPER_ADMIN receives every
 * grantable permission (their cross-tenant access is audited by the API).
 */
export function resolvePermissions(
  role: OrganizationRole | null,
  platformRole: PlatformRole = 'USER',
): readonly Permission[] {
  if (platformRole === 'SUPER_ADMIN') return GRANTABLE_PERMISSIONS;
  return role ? ROLE_PERMISSIONS[role] : [];
}

export function hasPermission(granted: readonly Permission[], required: Permission): boolean {
  return granted.includes(required);
}

export function hasAllPermissions(granted: readonly Permission[], required: readonly Permission[]): boolean {
  return required.every((permission) => granted.includes(permission));
}

/**
 * Role-assignment rule: an actor may assign a role only if it ranks strictly below
 * their own, except owners, who may appoint co-owners.
 */
export function canAssignRole(actorRole: OrganizationRole, targetRole: OrganizationRole): boolean {
  if (actorRole === 'ORGANIZATION_OWNER') return true;
  return ROLE_RANK[targetRole] < ROLE_RANK[actorRole];
}

/** An actor may modify or remove a member only if the member ranks strictly below them (owners excepted). */
export function canManageMember(actorRole: OrganizationRole, memberRole: OrganizationRole): boolean {
  if (actorRole === 'ORGANIZATION_OWNER') return true;
  return ROLE_RANK[memberRole] < ROLE_RANK[actorRole];
}
