import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  DEMO_ORGANIZATION,
  SEED_ADMIN_USERNAME,
  seed,
} from '../src/database/seed/seed.js';
import { createTestPrisma, TEST_ADMIN_PIN } from './support/fixtures.js';

// AC 12: el seed es idempotente y no cambia el PIN del admin existente.
describe('Seed (e2e)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function snapshot() {
    const [
      organizations,
      branches,
      warehouses,
      roles,
      permissions,
      rolePermissions,
      users,
      employees,
      userRoles,
    ] = await Promise.all([
      prisma.organization.count(),
      prisma.branch.count(),
      prisma.warehouse.count(),
      prisma.role.count(),
      prisma.permission.count(),
      prisma.rolePermission.count(),
      prisma.user.count(),
      prisma.employee.count(),
      prisma.userRole.count(),
    ]);
    const admin = await prisma.user.findFirstOrThrow({
      where: {
        username: SEED_ADMIN_USERNAME,
        organization: { code: DEMO_ORGANIZATION.code },
      },
      select: { pinHash: true, mustChangePin: true, sessionVersion: true },
    });
    return {
      counts: {
        organizations,
        branches,
        warehouses,
        roles,
        permissions,
        rolePermissions,
        users,
        employees,
        userRoles,
      },
      admin,
    };
  }

  it('dos corridas dejan los mismos conteos y el mismo pin_hash del admin', async () => {
    await seed(prisma, { adminPin: TEST_ADMIN_PIN });
    const first = await snapshot();

    // Otro PIN en la segunda corrida: no debe tocar al admin que ya existe.
    const summary = await seed(prisma, { adminPin: '470258' });
    const second = await snapshot();

    expect(second).toEqual(first);
    expect(summary.permissions.created).toBe(0);
    expect(summary.organizations[0]).toMatchObject({
      code: DEMO_ORGANIZATION.code,
      created: [],
      updated: [],
    });
  });
});
