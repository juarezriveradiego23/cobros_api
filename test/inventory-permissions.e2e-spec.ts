import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import type {
  AdjustmentDetail,
  OperationResult,
  TransferDetail,
} from '../src/modules/inventory/inventory.types.js';
import { createTestApp } from './support/app.js';
import { WEB_ORIGIN } from './support/auth.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';
import {
  createVariantFor,
  createWarehouse,
  expectReconciled,
  newKey,
  stockIn,
} from './support/inventory.js';

type Method = 'get' | 'post' | 'patch' | 'put';

const ID = '0190d0c0-0000-7000-8000-000000000001';
const OTHER_ID = '0190d0c0-0000-7000-8000-000000000002';

/** Lecturas del inventario (design §9.2). */
const READ_ROUTES: [Method, string][] = [
  ['get', '/warehouses'],
  ['get', `/warehouses/${ID}`],
  ['get', '/inventory/stock'],
  ['get', `/inventory/variants/${ID}/stock`],
  ['get', `/inventory/products/${ID}/stock`],
  ['get', `/inventory/warehouses/${ID}/variants`],
  ['get', `/inventory/variants/${ID}/warehouses/${OTHER_ID}/kardex`],
  ['get', '/inventory/adjustments'],
  ['get', `/inventory/adjustments/${ID}`],
  ['get', '/inventory/transfers'],
  ['get', `/inventory/transfers/${ID}`],
];

/** Escrituras de almacenes (`warehouses.manage`). */
const WAREHOUSE_WRITES: [Method, string][] = [
  ['post', '/warehouses'],
  ['patch', `/warehouses/${ID}`],
  ['post', `/warehouses/${ID}/deactivate`],
  ['post', `/warehouses/${ID}/reactivate`],
];

/** Escrituras de existencias, ajustes y transferencias. */
const STOCK_WRITES: [Method, string][] = [
  ['put', `/inventory/variants/${ID}/warehouses/${OTHER_ID}/minimum`],
  ['post', '/inventory/adjustments'],
  ['put', `/inventory/adjustments/${ID}`],
  ['post', `/inventory/adjustments/${ID}/apply`],
  ['post', `/inventory/adjustments/${ID}/cancel`],
  ['post', '/inventory/transfers'],
  ['put', `/inventory/transfers/${ID}`],
  ['post', `/inventory/transfers/${ID}/send`],
  ['post', `/inventory/transfers/${ID}/receive`],
  ['post', `/inventory/transfers/${ID}/cancel`],
];

const ALL_ROUTES = [...READ_ROUTES, ...WAREHOUSE_WRITES, ...STOCK_WRITES];

/** Claves † (design §9.4, §9.7). */
const COST_KEYS = new Set([
  'averageCost',
  'stockValue',
  'unitCost',
  'appliedUnitCost',
  'averageCostAfter',
  'sentUnitCost',
  'shortageValue',
  'shortageValueTotal',
]);

/** Claves de costo presentes en cualquier nivel del cuerpo. */
function costKeysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => costKeysIn(item, found));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (COST_KEYS.has(key)) found.add(key);
      costKeysIn(child, found);
    }
  }
  return found;
}

// AC 1, 2, 3 y 5; preflight CORS con Idempotency-Key (design §9.8, §10).
describe('Inventario: permisos (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let cashierToken: string;
  let keeperToken: string;
  let managerToken: string;
  let keeper: TestUser;
  let pza: string;
  let principal: string;
  let second: string;
  let variantId: string;
  let productId: string;
  let adjustmentId: string;
  let transferId: string;

  const call = (method: Method, path: string, token?: string) => {
    const req = request(server)[method](`/api/v1${path}`);
    return token ? req.set(bearer(token)) : req;
  };

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const [admin, cashier, manager] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['cashier'] }),
      createUser(prisma, { organization: org, roles: ['manager'] }),
    ]);
    keeper = await createUser(prisma, {
      organization: org,
      roles: ['warehouse_keeper'],
    });
    adminToken = await tokenFor(server, org, admin);
    cashierToken = await tokenFor(server, org, cashier);
    keeperToken = await tokenFor(server, org, keeper);
    managerToken = await tokenFor(server, org, manager);
    pza = await unitId(prisma, org.id, 'pza');
    principal = (
      await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: { organizationId: org.id, code: 'principal' },
        },
        select: { id: true },
      })
    ).id;
    second = (
      await createWarehouse(server, adminToken, org.branchId, 'segundo')
    ).id;

    // Datos con costos para que las lecturas tengan algo que ocultar.
    const v = await createVariantFor(server, adminToken, pza);
    variantId = v.id;
    productId = v.productId;
    const stocked = await stockIn(server, adminToken, principal, [
      { variantId, quantity: '10', unitCost: '10.5714' },
    ]);
    adjustmentId = stocked.document.id;
    const transfer = await call('post', '/inventory/transfers', adminToken)
      .send({
        sourceWarehouseId: principal,
        destinationWarehouseId: second,
        items: [{ variantId, quantity: '4' }],
      })
      .expect(201);
    transferId = transfer.body.id;
    const sent = await call(
      'post',
      `/inventory/transfers/${transferId}/send`,
      adminToken,
    )
      .set('Idempotency-Key', newKey())
      .expect(200);
    await call('post', `/inventory/transfers/${transferId}/receive`, adminToken)
      .set('Idempotency-Key', newKey())
      .send({
        items: [
          {
            itemId: (sent.body as OperationResult<TransferDetail>).document
              .items[0].id,
            receivedQuantity: '3',
          },
        ],
      })
      .expect(200);
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  /** Lecturas con datos reales (ids del `beforeAll`). */
  const realReads = (): string[] => [
    '/warehouses',
    `/warehouses/${principal}`,
    '/inventory/stock',
    `/inventory/variants/${variantId}/stock`,
    `/inventory/products/${productId}/stock`,
    `/inventory/warehouses/${principal}/variants`,
    `/inventory/variants/${variantId}/warehouses/${principal}/kardex`,
    '/inventory/adjustments',
    `/inventory/adjustments/${adjustmentId}`,
    '/inventory/transfers',
    `/inventory/transfers/${transferId}`,
  ];

  it('AC 1: 401 sin token en todas las rutas nuevas', async () => {
    expect(ALL_ROUTES).toHaveLength(25);
    for (const [method, path] of ALL_ROUTES) {
      const res = await call(method, path);
      expect([method, path, res.status]).toEqual([method, path, 401]);
    }
  });

  it('AC 2: el cajero lee sin claves de costo y recibe 403 en cada escritura', async () => {
    expect(realReads()).toHaveLength(READ_ROUTES.length);
    for (const path of realReads()) {
      const res = await call('get', path, cashierToken);
      expect([path, res.status]).toEqual([path, 200]);
      expect([path, [...costKeysIn(res.body)]]).toEqual([path, []]);
      // El administrador sí las ve (almacenes y resúmenes no llevan costos).
      if (
        !path.startsWith('/warehouses') &&
        !['/inventory/adjustments', '/inventory/transfers'].includes(path)
      ) {
        const admin = await call('get', path, adminToken);
        expect([path, costKeysIn(admin.body).size > 0]).toEqual([path, true]);
      }
    }
    for (const [method, path] of [...WAREHOUSE_WRITES, ...STOCK_WRITES]) {
      const res = await call(method, path, cashierToken)
        .set('Idempotency-Key', newKey())
        .send({});
      expect([method, path, res.status, res.body.errorCode]).toEqual([
        method,
        path,
        403,
        'permission_denied',
      ]);
    }
  });

  it('almacenista: 2xx en ajustes, transferencias, mínimos y costos; 403 en almacenes', async () => {
    const v = await createVariantFor(server, adminToken, pza);
    const applied = await stockIn(server, keeperToken, principal, [
      { variantId: v.id, quantity: '6', unitCost: '12.0000' },
    ]);
    expect(applied.movements[0]).toMatchObject({
      unitCost: '12.0000',
      averageCostAfter: '12.0000',
    });

    const transfer = await call('post', '/inventory/transfers', keeperToken)
      .send({
        sourceWarehouseId: principal,
        destinationWarehouseId: second,
        items: [{ variantId: v.id, quantity: '2' }],
      })
      .expect(201);
    const sent = await call(
      'post',
      `/inventory/transfers/${transfer.body.id}/send`,
      keeperToken,
    )
      .set('Idempotency-Key', newKey())
      .expect(200);
    const received = await call(
      'post',
      `/inventory/transfers/${transfer.body.id}/receive`,
      keeperToken,
    )
      .set('Idempotency-Key', newKey())
      .send({
        items: [
          { itemId: sent.body.document.items[0].id, receivedQuantity: '2' },
        ],
      })
      .expect(200);
    expect(received.body.document.items[0].sentUnitCost).toBe('12.0000');

    await call(
      'put',
      `/inventory/variants/${v.id}/warehouses/${principal}/minimum`,
      keeperToken,
    )
      .send({ minimumQuantity: '1' })
      .expect(200);
    const stock = await call(
      'get',
      `/inventory/variants/${v.id}/stock`,
      keeperToken,
    ).expect(200);
    expect(stock.body.warehouses[0]).toMatchObject({
      averageCost: '12.0000',
      stockValue: '48.00',
    });
    await call('get', '/warehouses', keeperToken).expect(200);

    const writes: [Method, string, object][] = [
      [
        'post',
        '/warehouses',
        { code: `k-${uniqueSuffix()}`, name: 'X', branchId: org.branchId },
      ],
      ['patch', `/warehouses/${second}`, { name: 'Otro nombre' }],
      ['post', `/warehouses/${second}/deactivate`, {}],
      ['post', `/warehouses/${second}/reactivate`, {}],
    ];
    for (const [method, path, body] of writes) {
      const res = await call(method, path, keeperToken).send(body);
      expect([method, path, res.status, res.body.errorCode]).toEqual([
        method,
        path,
        403,
        'permission_denied',
      ]);
    }
  });

  it('AC 3: inventory.adjust sin inventory.read_costs que manda unitCost → 403 y nada guardado', async () => {
    const role = await prisma.role.create({
      data: {
        organizationId: org.id,
        code: 'ajuste_sin_costo',
        name: 'Ajustes sin costo',
      },
    });
    const permissions = await prisma.permission.findMany({
      where: { code: { in: ['inventory.read', 'inventory.adjust'] } },
      select: { id: true },
    });
    await prisma.rolePermission.createMany({
      data: permissions.map((p) => ({
        organizationId: org.id,
        roleId: role.id,
        permissionId: p.id,
      })),
    });
    const user = await createUser(prisma, { organization: org, roles: [] });
    await prisma.userRole.create({
      data: { organizationId: org.id, userId: user.id, roleId: role.id },
    });
    const token = await tokenFor(server, org, user);
    const v = await createVariantFor(server, adminToken, pza);
    const count = () =>
      Promise.all([
        prisma.stockAdjustment.count({ where: { organizationId: org.id } }),
        prisma.stockAdjustmentItem.count({ where: { organizationId: org.id } }),
        prisma.inventoryMovement.count({ where: { organizationId: org.id } }),
      ]);
    const before = await count();

    const created = await call('post', '/inventory/adjustments', token)
      .send({
        warehouseId: principal,
        reason: 'initial_stock',
        items: [{ variantId: v.id, quantity: '1', unitCost: '3.0000' }],
      })
      .expect(403);
    expect(created.body.errorCode).toBe('permission_denied');
    // Un borrador sin costo sí se guarda, pero editarlo con costo da 403.
    const draft = await call('post', '/inventory/adjustments', token)
      .send({
        warehouseId: principal,
        reason: 'damage',
        items: [{ variantId, quantity: '1' }],
      })
      .expect(201);
    expect(costKeysIn(draft.body).size).toBe(0);
    const edited = await call(
      'put',
      `/inventory/adjustments/${draft.body.id}`,
      token,
    )
      .send({
        warehouseId: principal,
        reason: 'correction',
        items: [
          {
            variantId,
            quantity: '1',
            direction: 'inbound',
            unitCost: '3.0000',
          },
        ],
      })
      .expect(403);
    expect(edited.body.errorCode).toBe('permission_denied');
    const after = await count();
    expect(after).toEqual([before[0] + 1, before[1] + 1, before[2]]);
    const stored = await prisma.stockAdjustment.findUniqueOrThrow({
      where: { id: draft.body.id },
      include: { items: true },
    });
    expect(stored.reason).toBe('damage');
    expect(stored.items[0].unitCost).toBeNull();
    await call(
      'post',
      `/inventory/adjustments/${draft.body.id}/cancel`,
      token,
    ).expect(200);
  });

  it('NIT-1: un rol sin inventory.read_costs edita borradores con costo ajeno y el costo se conserva', async () => {
    const role = await prisma.role.create({
      data: {
        organizationId: org.id,
        code: 'conteo_sin_costo',
        name: 'Conteos sin costo',
      },
    });
    const permissions = await prisma.permission.findMany({
      where: { code: { in: ['inventory.read', 'inventory.adjust'] } },
      select: { id: true },
    });
    await prisma.rolePermission.createMany({
      data: permissions.map((p) => ({
        organizationId: org.id,
        roleId: role.id,
        permissionId: p.id,
      })),
    });
    const user = await createUser(prisma, { organization: org, roles: [] });
    await prisma.userRole.create({
      data: { organizationId: org.id, userId: user.id, roleId: role.id },
    });
    const token = await tokenFor(server, org, user);
    const [v1, v2] = await Promise.all([
      createVariantFor(server, adminToken, pza),
      createVariantFor(server, adminToken, pza),
    ]);
    const storedItems = (id: string) =>
      prisma.stockAdjustmentItem.findMany({
        where: { adjustmentId: id },
        orderBy: { lineNumber: 'asc' },
      });
    const cost = (value: Prisma.Decimal | null) => value?.toFixed(4) ?? null;

    // Conteo con costo capturado por el admin; el rol a la medida cambia la cantidad.
    const count = await call('post', '/inventory/adjustments', adminToken)
      .send({
        warehouseId: principal,
        reason: 'physical_count',
        items: [
          { variantId: v1.id, countedQuantity: '5', unitCost: '7.2500' },
          { variantId: v2.id, countedQuantity: '2', unitCost: '4.0000' },
        ],
      })
      .expect(201);
    const edited = await call(
      'put',
      `/inventory/adjustments/${count.body.id}`,
      token,
    )
      .send({
        warehouseId: principal,
        reason: 'physical_count',
        // Partidas en otro orden y una variante en mayúsculas.
        items: [
          { variantId: v2.id.toUpperCase(), countedQuantity: '3' },
          { variantId: v1.id, countedQuantity: '6' },
        ],
      })
      .expect(200);
    expect(costKeysIn(edited.body).size).toBe(0);
    const counted = await storedItems(count.body.id);
    expect(
      counted.map((item) => [
        item.variantId,
        item.countedQuantity?.toFixed(3),
        cost(item.unitCost),
      ]),
    ).toEqual([
      [v2.id, '3.000', '4.0000'],
      [v1.id, '6.000', '7.2500'],
    ]);
    // Al aplicar, la entrada usa el costo conservado.
    const applied = await call(
      'post',
      `/inventory/adjustments/${count.body.id}/apply`,
      adminToken,
    )
      .set('Idempotency-Key', newKey())
      .expect(200);
    const movements = (applied.body as OperationResult<AdjustmentDetail>)
      .movements;
    expect(
      movements.map((m) => [m.variantId, m.quantity, m.unitCost]),
    ).toEqual([
      [v2.id, '3', '4.0000'],
      [v1.id, '6', '7.2500'],
    ]);

    // Existencia inicial: antes respondía 400 (exige costo) al guardar sin él.
    const initial = await call('post', '/inventory/adjustments', adminToken)
      .send({
        warehouseId: principal,
        reason: 'initial_stock',
        items: [{ variantId: v1.id, quantity: '1', unitCost: '8.0000' }],
      })
      .expect(201);
    await call('put', `/inventory/adjustments/${initial.body.id}`, token)
      .send({
        warehouseId: principal,
        reason: 'initial_stock',
        items: [{ variantId: v1.id, quantity: '2' }],
      })
      .expect(200);
    expect(
      (await storedItems(initial.body.id)).map((item) => [
        item.quantity?.toFixed(3),
        cost(item.unitCost),
      ]),
    ).toEqual([['2.000', '8.0000']]);
    // Una variante nueva sin costo sigue sin poder guardarse como existencia inicial.
    const missing = await call(
      'put',
      `/inventory/adjustments/${initial.body.id}`,
      token,
    )
      .send({
        warehouseId: principal,
        reason: 'initial_stock',
        items: [{ variantId: v2.id, quantity: '2' }],
      })
      .expect(400);
    expect(missing.body.errorCode).toBe('validation_failed');
    // Un motivo que no admite costo lo descarta en lugar de responder 400.
    await call('put', `/inventory/adjustments/${initial.body.id}`, token)
      .send({
        warehouseId: principal,
        reason: 'damage',
        items: [{ variantId: v1.id, quantity: '1' }],
      })
      .expect(200);
    expect(
      (await storedItems(initial.body.id)).map((item) => cost(item.unitCost)),
    ).toEqual([null]);
    await call(
      'post',
      `/inventory/adjustments/${initial.body.id}/cancel`,
      token,
    ).expect(200);
  });

  it('AC 5: un Gerente edita a un Almacenista', async () => {
    const res = await call('patch', `/users/${keeper.id}`, managerToken).send({
      firstName: 'Almacén editado',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const employee = await prisma.employee.findFirstOrThrow({
      where: { userId: keeper.id },
    });
    expect(employee.firstName).toBe('Almacén editado');
  });

  it('preflight CORS: Idempotency-Key permitido e Idempotent-Replayed expuesto', async () => {
    const preflight = await request(server)
      .options(`/api/v1/inventory/adjustments/${ID}/apply`)
      .set('Origin', WEB_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'authorization,content-type,idempotency-key',
      );
    expect(preflight.status).toBeLessThan(300);
    expect(preflight.headers['access-control-allow-origin']).toBe(WEB_ORIGIN);
    expect(
      preflight.headers['access-control-allow-headers']
        .split(',')
        .map((h: string) => h.trim().toLowerCase()),
    ).toContain('idempotency-key');

    const draft = await call('post', '/inventory/adjustments', adminToken)
      .send({
        warehouseId: principal,
        reason: 'correction',
        items: [{ variantId, quantity: '1', direction: 'inbound' }],
      })
      .expect(201);
    const key = newKey();
    const apply = () =>
      call('post', `/inventory/adjustments/${draft.body.id}/apply`, adminToken)
        .set('Origin', WEB_ORIGIN)
        .set('Idempotency-Key', key);
    const first = await apply().expect(200);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const replay = await apply().expect(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(
      replay.headers['access-control-expose-headers']
        .split(',')
        .map((h: string) => h.trim().toLowerCase()),
    ).toContain('idempotent-replayed');
    expect((replay.body as OperationResult<AdjustmentDetail>).document.id).toBe(
      draft.body.id,
    );
  });
});
