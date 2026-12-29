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
import { DEMO_B_INVENTORY } from '../src/database/seed/inventory-seed.js';
import { DEMO_B_POS } from '../src/database/seed/pos-seed.js';
import {
  DEMO_ORGANIZATION,
  EXTRA_ORGANIZATION,
  seed,
} from '../src/database/seed/seed.js';
import { createTestApp } from './support/app.js';
import { loginNative, postLogin } from './support/auth.js';
import {
  createTestPrisma,
  TEST_ADMIN_PIN,
  uniqueSuffix,
} from './support/fixtures.js';
import { expectReconciled } from './support/inventory.js';

/** Los mismos valores que .env.example (QA_*_PIN). */
const PINS: QaPins = {
  seedAdmin: TEST_ADMIN_PIN,
  admin: '482916',
  cashier: '593027',
  manager: '715283',
  warehouse: '604138',
};

const PIN_OF = {
  'qa-admin': PINS.admin,
  'qa-cajero': PINS.cashier,
  'qa-gerente': PINS.manager,
  'qa-almacen': PINS.warehouse,
} as const;

// RF-33, N1 y RF-66: usuarios QA de demo-b (con qa-gerente), idempotentes y
// sin tocar demo.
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
      'qa-gerente',
    ]);
    expect(first.every((u) => !u.mustChangePin && u.status === 'active')).toBe(
      true,
    );

    const summary = await run();
    expect(summary.users.map((u) => u.outcome)).toEqual([
      'unchanged',
      'unchanged',
      'unchanged',
      'unchanged',
    ]);
    expect(summary.catalog.created).toBe(0);
    expect(summary.pos).toMatchObject({ created: [], updated: [] });
    expect(await qaRows()).toEqual(first);
    expect(await demoState()).toEqual(demoBefore);
  });

  it('los cuatro entran con su PIN y tienen el rol de su puesto', async () => {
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
      'qa-gerente': 'unchanged',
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

  /** Conteos y `max(updated_at)` del inventario de una organización. */
  const inventoryState = async (organizationId: string) => {
    const where = { organizationId };
    const [movements, adjustments, inventories, latest] = await Promise.all([
      prisma.inventoryMovement.count({ where }),
      prisma.stockAdjustment.count({ where }),
      prisma.inventory.count({ where }),
      prisma.inventory.aggregate({ where, _max: { updatedAt: true } }),
    ]);
    return {
      movements,
      adjustments,
      inventories,
      maxUpdatedAt: latest._max.updatedAt?.toISOString() ?? null,
    };
  };

  it('existencias de ejemplo: idempotentes en dos corridas, DEMOB-SEM-1K a 72.0000 y conciliación vacía (§12.2)', async () => {
    const code = `qa-${uniqueSuffix()}`;
    const first = await run(PINS, code);
    expect(first.inventory).toEqual({
      stocked: DEMO_B_INVENTORY.map((line) => line.sku),
      skipped: [],
    });
    const organizationId = first.organization.organizationId;
    const before = await inventoryState(organizationId);
    expect(before).toMatchObject({
      movements: DEMO_B_INVENTORY.length,
      adjustments: 1,
      inventories: DEMO_B_INVENTORY.length,
    });
    const seeds = await prisma.inventory.findFirstOrThrow({
      where: { organizationId, variant: { sku: 'DEMOB-SEM-1K' } },
    });
    expect([seeds.onHand.toFixed(0), seeds.averageCost?.toFixed(4)]).toEqual([
      '15',
      '72.0000',
    ]);

    const second = await run(PINS, code);
    expect(second.inventory).toEqual({
      stocked: [],
      skipped: DEMO_B_INVENTORY.map((line) => line.sku),
    });
    expect(await inventoryState(organizationId)).toEqual(before);
    await expectReconciled(prisma, organizationId);
  });

  it('ejemplo del POS en demo-b: negativos, caja-1, formas de pago y ticket; la segunda corrida no cambia nada (criterio 27)', async () => {
    await run();
    const org = await prisma.organization.findUniqueOrThrow({
      where: { code: EXTRA_ORGANIZATION.code },
    });
    expect(org).toMatchObject({
      allowNegativeStock: true,
      tradeName: DEMO_B_POS.tradeName,
      ticketFooter: DEMO_B_POS.ticketFooter,
      ticketUpdatedAt: null,
    });
    const where = { organizationId: org.id };
    const state = async () => ({
      organization: await prisma.organization.findUniqueOrThrow({
        where: { id: org.id },
      }),
      branches: await prisma.branch.findMany({ where, orderBy: { id: 'asc' } }),
      methods: await prisma.paymentMethod.findMany({
        where,
        orderBy: { sortOrder: 'asc' },
      }),
      registers: await prisma.cashRegister.findMany({
        where,
        orderBy: { id: 'asc' },
      }),
    });
    const before = await state();
    expect(before.methods.map((m) => [m.code, m.name, m.isActive])).toEqual([
      ['cash', 'Efectivo', true],
      ['card', 'Tarjeta', true],
      ['transfer', 'Transferencia', true],
    ]);
    const matriz = before.branches.find((b) => b.code === 'matriz')!;
    expect([matriz.address, matriz.phone]).toEqual([
      DEMO_B_POS.address,
      DEMO_B_POS.phone,
    ]);
    const principal = await prisma.warehouse.findUniqueOrThrow({
      where: {
        organizationId_code: { organizationId: org.id, code: 'principal' },
      },
    });
    expect(
      before.registers.map((r) => [r.code, r.name, r.branchId, r.warehouseId]),
    ).toEqual([['caja-1', 'Caja 1', matriz.id, principal.id]]);

    const summary = await run();
    expect(summary.pos).toEqual({
      created: [],
      existing: [
        'existencias negativas permitidas',
        'caja caja-1',
        'datos del ticket',
      ],
      updated: [],
    });
    expect(summary.organization.existing).toContain('formas de pago');
    expect(await state()).toEqual(before);
  });

  it('seed() con extraOrganization y después seedQaUsers sobre demo-b: un solo ajuste de existencia inicial', async () => {
    await seed(prisma, { adminPin: TEST_ADMIN_PIN, extraOrganization: true });
    const summary = await run();
    expect(summary.inventory.stocked).toEqual([]);
    const organizationId = summary.organization.organizationId;
    expect(
      await prisma.stockAdjustment.count({
        where: { organizationId, reason: 'initial_stock' },
      }),
    ).toBe(1);
    await expectReconciled(prisma, organizationId);
  });
});
