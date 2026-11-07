import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import '../src/models';
import { TenantGuardError } from '../src/lib/mongoose/tenant-guard.plugin';
import { useTestDatabase } from './helpers';

/**
 * M10 audit: every collection that holds organization data must refuse queries and updates that
 * are not scoped to an organization. New models that forget the tenant guard fail this test.
 */
useTestDatabase();

/** Collections whose organizationId is not a tenant boundary (global or nullable by design). */
const EXEMPT = new Set(['AuditLog', 'OAuthState']);

describe('tenant guard coverage', () => {
  const tenantModels = mongoose.modelNames().filter((name) => mongoose.model(name).schema.path('organizationId') && !EXEMPT.has(name));

  it('covers every organization-scoped model', () => {
    expect(tenantModels.length).toBeGreaterThanOrEqual(40);
  });

  it.each(tenantModels)('%s refuses unscoped reads and writes', async (name) => {
    const model = mongoose.model(name);
    await expect(model.find({}).limit(1).exec()).rejects.toBeInstanceOf(TenantGuardError);
    await expect(model.updateMany({}, { $set: { __probe: 1 } }).exec()).rejects.toThrow();
    await expect(model.countDocuments({}).exec()).rejects.toBeInstanceOf(TenantGuardError);
  });
});
