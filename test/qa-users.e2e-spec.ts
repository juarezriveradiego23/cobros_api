import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PinHasher } from '../src/modules/auth/pin/pin-hasher.js';
import { ROLE_MATRIX } from '../src/modules/authz/permissions.js';
import {
  type QaPins,
  QA_USERS,
  seedQaUsers,
} from '../src/database/seed/qa-users.js';
import {
  DEMO_ORGANIZATION,
  EXTRA_ORGANIZATION,
} from '../src/database/seed/seed.js';
import { createTestApp } from './support/app.js';
import { loginNative, postLogin } from './support/auth.js';
import { createTestPrisma, TEST_ADMIN_PIN } from './support/fixtures.js';

/** Los mismos valores que .env.example (QA_*_PIN). */
const PINS: QaPins = {
  seedAdmin: TEST_ADMIN_PIN,
  admin: '482916',
  cashier: '593027',
  warehouse: '604138',
};

const PIN_OF = {
  'qa-admin': PINS.admin,
  'qa-cajero': PINS.cashier,
  'qa-almacen': PINS.warehouse,
} as const;

// RF-33 y N1: usuarios QA de demo-b, idempotentes y sin tocar demo.
describe('Usuarios QA de demo-b (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const run = (pins: QaPins = PINS, code?: string) =>
    prisma.$transaction((tx) => seedQaUsers(tx, pins, code), {
      timeout: 30_000,
    });

  const qaRows = () =>
    prisma.user.findMany({
      where: {
        organization: { code: EXTRA_ORGANIZATION.code },
        username: { in: QA_USERS.map((u) => u.username) },
      },
      orderBy: { username: 'asc' },
      select: {
        username: true,
        pinHash: true,
        sessionVersion: true,
        mustChangePin: true,
        status: true,
        updatedAt: true,
      },
    });

  /** Todo lo de la organización demo que el seed de QA podría tocar. */
  const demoState = async () => {
    const where = { organization: { code: DEMO_ORGANIZATION.code } };
    return {
      users: await prisma.user.findMany({ where, orderBy: { id: 'asc' } }),
      roles: await prisma.role.findMany({ where, orderBy: { id: 'asc' } }),
      rolePermissions: await prisma.rolePermission.count({
        where: { role: where },
      }),
      products: await prisma.product.findMany({
        where,
        orderBy: { id: 'asc' },
      }),
      units: await prisma.unit.findMany({ where, orderBy: { id: 'asc' } }),
      organization: await prisma.organization.findUniqueOrThrow({
        where: { code: DEMO_ORGANIZATION.code },
      }),
    };
  };

  it('dos corridas: la segunda no cambia pinHash ni sessionVersion y demo queda igual', async () => {
    const demoBefore = await demoState();
    await run();
    const first = await qaRows();
    expect(first.map((u) => u.username)).toEqual([
      'qa-admin',
      'qa-almacen',
      'qa-cajero',
    ]);
    expect(first.every((u) => !u.mustChangePin && u.status === 'active')).toBe(
      true,
    );

    const summary = await run();
    expect(summary.users.map((u) => u.outcome)).toEqual([
      'unchanged',
      'unchanged',
      'unchanged',
    ]);
    expect(summary.catalog.created).toBe(0);
    expect(await qaRows()).toEqual(first);
    expect(await demoState()).toEqual(demoBefore);
  });

  it('los tres entran con su PIN y tienen el rol de su puesto', async () => {
    await run();
    for (const spec of QA_USERS) {
      const session = await loginNative(server, {
        organizationCode: EXTRA_ORGANIZATION.code,
        username: spec.username,
        pin: PIN_OF[spec.username as keyof typeof PIN_OF],
      });
      expect(session.user).toMatchObject({
        username: spec.username,
        mustChangePin: false,
        organization: { code: EXTRA_ORGANIZATION.code },
        roles: [{ code: spec.role }],
        permissions: [...ROLE_MATRIX[spec.role]].sort(),
      });
    }
  });

  it('restablece al bloqueado sin cambiar su PIN y al de PIN distinto con sessionVersion + 1', async () => {
    await run();
    const hasher = new PinHasher();
    const org = await prisma.organization.findUniqueOrThrow({
      where: { code: EXTRA_ORGANIZATION.code },
    });
    const key = (username: string) => ({
      organizationId_username: { organizationId: org.id, username },
    });
    const cashierBefore = await prisma.user.update({
      where: key('qa-cajero'),
      data: {
        failedPinAttempts: 5,
        lastFailedPinAt: new Date(),
        lockedUntil: new Date(Date.now() + 15 * 60_000),
        mustChangePin: true,
      },
    });
    const warehouseBefore = await prisma.user.update({
      where: key('qa-almacen'),
      data: { pinHash: await hasher.hash('135790') },
    });

    const summary = await run();
    expect(
      Object.fromEntries(summary.users.map((u) => [u.username, u.outcome])),
    ).toEqual({
      'qa-admin': 'unchanged',
      'qa-cajero': 'reset',
      'qa-almacen': 'reset',
    });
    const cashier = await prisma.user.findUniqueOrThrow({
      where: key('qa-cajero'),
    });
    expect(cashier).toMatchObject({
      pinHash: cashierBefore.pinHash,
      sessionVersion: cashierBefore.sessionVersion,
      failedPinAttempts: 0,
      lastFailedPinAt: null,
      lockedUntil: null,
      mustChangePin: false,
      status: 'active',
    });
    const warehouse = await prisma.user.findUniqueOrThrow({
      where: key('qa-almacen'),
    });
    expect(warehouse.pinHash).not.toBe(warehouseBefore.pinHash);
    expect(warehouse.sessionVersion).toBe(warehouseBefore.sessionVersion + 1);
    await postLogin(server, {
      organizationCode: EXTRA_ORGANIZATION.code,
      username: 'qa-almacen',
      pin: PINS.warehouse,
    }).expect(200);
  });

  it("N1: seedQaUsers(tx, pins, 'demo') lanza y no deja nada", async () => {
    const before = await demoState();
    await expect(run(PINS, DEMO_ORGANIZATION.code)).rejects.toThrow(
      'seedQaUsers nunca toca la organización demo',
    );
    expect(await demoState()).toEqual(before);
  });
});
