import { describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { OrganizationMemberModel } from '../src/modules/members/member.model';
import { addMember, buildApp, createOrganization, registerUser, useTestDatabase } from './helpers';

useTestDatabase();
const app = buildApp();

/**
 * Two owners demote each other at the same moment. Without the transactional organization
 * lock, both requests read "2 owners" and both succeed, leaving the organization ownerless.
 */
describe('last-owner protection under concurrency', () => {
  it('never lets concurrent demotions remove every owner', async () => {
    for (let round = 0; round < 5; round += 1) {
      const a = await registerUser(app, 'Owner A');
      const b = await registerUser(app, 'Owner B');
      const org = await createOrganization(a, `Race Org ${round}`);
      const bId = await addMember(a, org.id, b, 'ORGANIZATION_OWNER');
      const aMembership = await OrganizationMemberModel.findOne({ organizationId: org.id, userId: a.user.id }).lean();

      const [first, second] = await Promise.all([
        a.agent.patch(`/api/v1/organization-members/${bId}`).set(ORGANIZATION_HEADER, org.id).send({ role: 'ADMIN' }),
        b.agent
          .patch(`/api/v1/organization-members/${aMembership!._id}`)
          .set(ORGANIZATION_HEADER, org.id)
          .send({ role: 'ADMIN' }),
      ]);

      const statuses = [first.status, second.status].sort();
      // One demotion wins; the other is either rejected as the last owner, or (if it ran
      // second) rejected because its actor is no longer an owner of a higher rank.
      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      const owners = await OrganizationMemberModel.countDocuments({
        organizationId: org.id,
        role: 'ORGANIZATION_OWNER',
        status: 'ACTIVE',
      });
      expect(owners).toBe(1);
    }
  });

  it('never lets concurrent removals remove every owner', async () => {
    const a = await registerUser(app);
    const b = await registerUser(app);
    const c = await registerUser(app);
    const org = await createOrganization(a, 'Removal Race');
    const bId = await addMember(a, org.id, b, 'ORGANIZATION_OWNER');
    const cId = await addMember(a, org.id, c, 'ORGANIZATION_OWNER');

    // a removes b while b removes c and c removes a — at least one owner must survive.
    const aMembership = await OrganizationMemberModel.findOne({ organizationId: org.id, userId: a.user.id }).lean();
    await Promise.all([
      a.agent.delete(`/api/v1/organization-members/${bId}`).set(ORGANIZATION_HEADER, org.id),
      b.agent.delete(`/api/v1/organization-members/${cId}`).set(ORGANIZATION_HEADER, org.id),
      c.agent.delete(`/api/v1/organization-members/${aMembership!._id}`).set(ORGANIZATION_HEADER, org.id),
    ]);

    const owners = await OrganizationMemberModel.countDocuments({
      organizationId: org.id,
      role: 'ORGANIZATION_OWNER',
      status: 'ACTIVE',
    });
    expect(owners).toBeGreaterThanOrEqual(1);
  });
});
