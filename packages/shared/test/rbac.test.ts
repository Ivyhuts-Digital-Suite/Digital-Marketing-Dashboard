import { describe, expect, it } from 'vitest';
import {
  GRANTABLE_PERMISSIONS,
  ORGANIZATION_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  canAssignRole,
  canManageMember,
  hasPermission,
  resolvePermissions,
} from '../src';

describe('role → permission matrix', () => {
  it('grants owners every grantable permission', () => {
    expect([...ROLE_PERMISSIONS.ORGANIZATION_OWNER].sort()).toEqual([...GRANTABLE_PERMISSIONS].sort());
  });

  it('never grants the reserved campaign-creation permission', () => {
    for (const role of ORGANIZATION_ROLES) {
      expect(ROLE_PERMISSIONS[role]).not.toContain(PERMISSIONS.CAMPAIGNS_CREATE);
    }
    expect(resolvePermissions(null, 'SUPER_ADMIN')).not.toContain(PERMISSIONS.CAMPAIGNS_CREATE);
  });

  it('gives every role organization read access and no duplicate entries', () => {
    for (const role of ORGANIZATION_ROLES) {
      expect(ROLE_PERMISSIONS[role]).toContain(PERMISSIONS.ORGANIZATION_READ);
      expect(new Set(ROLE_PERMISSIONS[role]).size).toBe(ROLE_PERMISSIONS[role].length);
    }
  });

  it.each([
    ['ADMIN', PERMISSIONS.ORGANIZATION_ARCHIVE, false],
    ['ADMIN', PERMISSIONS.MEMBERS_INVITE, true],
    ['MARKETING_MANAGER', PERMISSIONS.CAMPAIGNS_BUDGET_UPDATE, true],
    ['MARKETING_MANAGER', PERMISSIONS.DEALS_UPDATE, false],
    ['MARKETING_MANAGER', PERMISSIONS.DEALS_READ, true],
    ['MARKETING_MANAGER', PERMISSIONS.CRM_ACCESS_ALL, true],
    ['MARKETING_ANALYST', PERMISSIONS.CAMPAIGNS_UPDATE, false],
    ['MARKETING_ANALYST', PERMISSIONS.AI_USE, true],
    ['MARKETING_ANALYST', PERMISSIONS.AI_STRATEGY_MANAGE, false],
    ['VIEWER', PERMISSIONS.AI_READ, true],
    ['VIEWER', PERMISSIONS.AI_USE, false],
    ['MARKETING_MANAGER', PERMISSIONS.AI_SETTINGS_MANAGE, false],
    ['ADMIN', PERMISSIONS.AI_SETTINGS_MANAGE, true],
    ['SALES_MANAGER', PERMISSIONS.PIPELINES_MANAGE, true],
    ['SALES_MANAGER', PERMISSIONS.CRM_ACCESS_ALL, true],
    ['SALES_MANAGER', PERMISSIONS.CRM_ASSIGN, true],
    ['SALES_MANAGER', PERMISSIONS.CONTACTS_DELETE, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.DEALS_UPDATE, true],
    ['SALES_REPRESENTATIVE', PERMISSIONS.CRM_ACCESS_ALL, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.CRM_ASSIGN, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.CRM_EXPORT, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.PIPELINES_MANAGE, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.DEALS_SET_PROBABILITY, false],
    ['VIEWER', PERMISSIONS.DEALS_READ, true],
    ['VIEWER', PERMISSIONS.DEALS_CREATE, false],
    ['ADMIN', PERMISSIONS.CRM_RETENTION_MANAGE, true],
    ['SALES_MANAGER', PERMISSIONS.INTEGRATIONS_MANAGE, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.LEADS_MANAGE, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.LEADS_UPDATE, true],
    ['SALES_REPRESENTATIVE', PERMISSIONS.LEADS_EXPORT, false],
    ['MARKETING_ANALYST', PERMISSIONS.LEADS_EXPORT, true],
    ['MARKETING_ANALYST', PERMISSIONS.LEADS_CREATE, false],
    ['MARKETING_MANAGER', PERMISSIONS.LEAD_SOURCES_MANAGE, true],
    ['SALES_MANAGER', PERMISSIONS.LEAD_SOURCES_MANAGE, false],
    ['VIEWER', PERMISSIONS.LEADS_CREATE, false],
    ['ADMIN', PERMISSIONS.LEADS_DELETE, true],
    ['MARKETING_MANAGER', PERMISSIONS.LEADS_DELETE, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.AI_RECOMMENDATIONS_REVIEW, false],
    ['SALES_REPRESENTATIVE', PERMISSIONS.AI_USE, true],
    ['VIEWER', PERMISSIONS.CAMPAIGNS_READ, true],
    ['VIEWER', PERMISSIONS.MEMBERS_INVITE, false],
    ['VIEWER', PERMISSIONS.AUDIT_READ, false],
  ] as const)('%s has %s: %s', (role, permission, expected) => {
    expect(hasPermission(ROLE_PERMISSIONS[role], permission)).toBe(expected);
  });

  it('resolves no permissions without a role', () => {
    expect(resolvePermissions(null)).toEqual([]);
  });
});

describe('role assignment rules', () => {
  it('owners may assign any role, including co-owners', () => {
    for (const role of ORGANIZATION_ROLES) expect(canAssignRole('ORGANIZATION_OWNER', role)).toBe(true);
  });

  it('others may only assign strictly lower roles', () => {
    expect(canAssignRole('ADMIN', 'ORGANIZATION_OWNER')).toBe(false);
    expect(canAssignRole('ADMIN', 'ADMIN')).toBe(false);
    expect(canAssignRole('ADMIN', 'SALES_MANAGER')).toBe(true);
    expect(canAssignRole('MARKETING_MANAGER', 'SALES_MANAGER')).toBe(false);
    expect(canAssignRole('MARKETING_MANAGER', 'MARKETING_ANALYST')).toBe(true);
  });

  it('members can only manage lower-ranked members', () => {
    expect(canManageMember('ADMIN', 'ORGANIZATION_OWNER')).toBe(false);
    expect(canManageMember('ADMIN', 'VIEWER')).toBe(true);
    expect(canManageMember('ORGANIZATION_OWNER', 'ORGANIZATION_OWNER')).toBe(true);
  });
});
