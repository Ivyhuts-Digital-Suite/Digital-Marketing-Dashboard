/**
 * Audit action catalog. Actions use `<resource>.<verb>` naming. Add new actions here so
 * the catalog stays the single source of truth for compliance reviews.
 */
export const AUDIT_ACTIONS = {
  AUTH_REGISTER: 'auth.register',
  AUTH_LOGIN: 'auth.login',
  AUTH_LOGIN_FAILED: 'auth.login_failed',
  AUTH_LOGOUT: 'auth.logout',
  AUTH_LOGOUT_ALL: 'auth.logout_all',
  AUTH_REFRESH_REUSE_DETECTED: 'auth.refresh_reuse_detected',
  USER_PROFILE_UPDATE: 'user.profile_update',
  USER_PASSWORD_CHANGE: 'user.password_change',
  ORGANIZATION_CREATE: 'organization.create',
  ORGANIZATION_UPDATE: 'organization.update',
  ORGANIZATION_ARCHIVE: 'organization.archive',
  ORGANIZATION_SUPPORT_ACCESS: 'organization.support_access',
  MEMBER_ROLE_UPDATE: 'member.role_update',
  MEMBER_REMOVE: 'member.remove',
  INVITATION_CREATE: 'invitation.create',
  INVITATION_REVOKE: 'invitation.revoke',
  INVITATION_ACCEPT: 'invitation.accept',
  INTEGRATION_CONNECT_STARTED: 'integration.connect_started',
  INTEGRATION_CONNECTED: 'integration.connected',
  INTEGRATION_CONNECT_FAILED: 'integration.connect_failed',
  INTEGRATION_ACCOUNTS_SELECTED: 'integration.accounts_selected',
  INTEGRATION_SYNC_REQUESTED: 'integration.sync_requested',
  INTEGRATION_REAUTH_REQUIRED: 'integration.reauth_required',
  INTEGRATION_CREDENTIALS_ROTATED: 'integration.credentials_rotated',
  INTEGRATION_DISCONNECT: 'integration.disconnect',
  PERFORMANCE_SYNC_REQUESTED: 'performance.sync_requested',
  PERFORMANCE_EXPORT: 'performance.export',
  ANALYTICS_SETTINGS_UPDATE: 'analytics.settings_update',
  ALERT_ACKNOWLEDGE: 'alert.acknowledge',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export const AUDIT_RESOURCE_TYPES = [
  'User',
  'Session',
  'Organization',
  'OrganizationMember',
  'Invitation',
  'Integration',
  'AdAccount',
  'Campaign',
  'AnalyticsSettings',
  'PerformanceAlert',
] as const;
export type AuditResourceType = (typeof AUDIT_RESOURCE_TYPES)[number];
