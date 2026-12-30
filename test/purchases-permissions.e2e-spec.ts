import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import { expectReconciled, newKey } from './support/inventory.js';
import {
  createAuthorizedOrder,
  createDraft,
  createSupplier,
  orderBody,
  principalWarehouse,
  purchaseCounts,
  receiveDirect,
  receiveOrder,
} from './support/purchases.js';
import { createSellable } from './support/sales.js';

type Method = 'get' | 'post' | 'put';
const ID = '0190d0c0-0000-7000-8000-000000000001';

/** Las 15 rutas nuevas (design de compras §5). */
const ROUTES: [Method, string][] = [
  ['get', '/suppliers'],
  ['get', `/suppliers/${ID}`],
  ['post', '/suppliers'],
  ['put', `/suppliers/${ID}`],
  ['post', `/suppliers/${ID}/deactivate`],
  ['post', `/suppliers/${ID}/reactivate`],
  ['get', '/purchase-orders'],
  ['get', `/purchase-orders/${ID}`],
  ['post', '/purchase-orders'],
  ['put', `/purchase-orders/${ID}`],
  ['post', `/purchase-orders/${ID}/authorize`],
  ['post', `/purchase-orders/${ID}/close`],
  ['post', `/purchase-orders/${ID}/cancel`],
  ['post', `/purchase-orders/${ID}/receipts`],
  ['post', '/purchase-orders/direct'],
];

/** Claves † de compras e inventario (design de compras §5.2). */
const COST_KEYS = new Set([
  'total',
  'totals',
  'unitCost',
  'discount',
  'grossAmount',
  'discountAmount',
  'netAmount',
  'taxAmount',
  'totalAmount',
  'inventoryUnitCost',
  'averageCost',
  'averageCostAfter',
]);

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

// Criterios 1, 2 y 4 (requirements §6.1; el 3 lo cubre src/modules/authz/can-manage.spec.ts); design §4.
describe('Compras: permisos (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let managerToken: string;
  let cashierToken: string;
  let keeperToken: string;
  let principal: string;
  let pza: string;
  let supplierId: string;

  const call = (method: Method, path: string, token?: string) => {
    const req = request(server)[method](`/api/v1${path}`);
    return token ? req.set(bearer(token)) : req;
  };

  const line = async (quantity = '5') => ({
    variantId: (await createSellable(server, adminToken, pza)).id,
    quantity,
    unitCost: '4.0000',
  });

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const [admin, manager, cashier, keeper] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['manager'] }),
      createUser(prisma, { organization: org, roles: ['cashier'] }),
      createUser(prisma, { organization: org, roles: ['warehouse_keeper'] }),
    ]);
    adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    cashierToken = await tokenFor(server, org, cashier);
    keeperToken = await tokenFor(server, org, keeper);
    principal = await principalWarehouse(prisma, org.id);
    pza = await unitId(prisma, org.id, 'pza');
    supplierId = (await createSupplier(server, managerToken)).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('criterio 1 (AC-001): 401 sin Authorization en las 15 rutas nuevas', async () => {
    expect(ROUTES).toHaveLength(15);
    for (const [method, path] of ROUTES) {
      const res = await call(method, path).set('Idempotency-Key', newKey());
      expect([method, path, res.status]).toEqual([method, path, 401]);
    }
  });

  it('criterio 2 (AC-002): el Cajero recibe 403 permission_denied en todas, también con ids reales', async () => {
    const order = await createAuthorizedOrder(
      server,
      managerToken,
      orderBody(supplierId, principal, [await line()]),
    );
    const real: [Method, string][] = ROUTES.map(([method, path]) => [
      method,
      path
        .replace(`/suppliers/${ID}`, `/suppliers/${supplierId}`)
        .replace(`/purchase-orders/${ID}`, `/purchase-orders/${order.id}`),
    ]);
    for (const [method, path] of [...ROUTES, ...real]) {
      const res = await call(method, path, cashierToken)
        .set('Idempotency-Key', newKey())
        .send({});
      expect([method, path, res.status, res.body.errorCode]).toEqual([
        method,
        path,
        403,
        'permission_denied',
      ]);
      expect([...costKeysIn(res.body)]).toEqual([]);
    }
  });

  describe('criterio 2: el Almacenista', () => {
    it('recibe 403 al autorizar, cerrar, cancelar y al crear, editar, desactivar o reactivar proveedores', async () => {
      const draft = await createDraft(
        server,
        managerToken,
        orderBody(supplierId, principal, [await line()]),
      );
      const denied: [Method, string, Record<string, unknown>][] = [
        ['post', `/purchase-orders/${draft.id}/authorize`, { version: 1 }],
        ['post', `/purchase-orders/${draft.id}/close`, { reason: 'X' }],
        ['post', `/purchase-orders/${draft.id}/cancel`, { reason: 'X' }],
        ['post', '/suppliers', { legalName: 'Nuevo' }],
        ['put', `/suppliers/${supplierId}`, { legalName: 'Editado' }],
        ['post', `/suppliers/${supplierId}/deactivate`, {}],
        ['post', `/suppliers/${supplierId}/reactivate`, {}],
      ];
      for (const [method, path, body] of denied) {
        const res = await call(method, path, keeperToken)
          .set('Idempotency-Key', newKey())
          .send(body);
        expect([method, path, res.status, res.body.errorCode]).toEqual([
          method,
          path,
          403,
          'permission_denied',
        ]);
      }
      const detail = await call('get', `/purchase-orders/${draft.id}`, managerToken).expect(200);
      expect(detail.body).toMatchObject({ status: 'draft', version: 1 });
    });

    it('200/201 al leer, crear y editar borradores, recibir y recibir directo', async () => {
      await call('get', '/suppliers', keeperToken).expect(200);
      await call('get', `/suppliers/${supplierId}`, keeperToken).expect(200);
      await call('get', '/purchase-orders', keeperToken).expect(200);
      const draft = await call('post', '/purchase-orders', keeperToken)
        .send(orderBody(supplierId, principal, [await line()]))
        .expect(201);
      expect(draft.body.total).toBeDefined();
      await call('put', `/purchase-orders/${draft.body.id}`, keeperToken)
        .send(orderBody(supplierId, principal, [await line('6')]))
        .expect(200);
      await call('get', `/purchase-orders/${draft.body.id}`, keeperToken).expect(200);
      const authorized = await createAuthorizedOrder(
        server,
        managerToken,
        orderBody(supplierId, principal, [await line()]),
      );
      await receiveOrder(server, keeperToken, authorized.id, [
        [authorized.items[0].id, '2'],
      ]).expect(200);
      await receiveDirect(
        server,
        keeperToken,
        orderBody(supplierId, principal, [await line()]),
      ).expect(201);
    });
  });

  describe('criterio 4: compras sin inventory.read_costs (rol de prueba)', () => {
    let blindToken: string;

    beforeAll(async () => {
      const role = await prisma.role.create({
        data: {
          organizationId: org.id,
          code: 'compras_sin_costo',
          name: 'Compras sin costo',
        },
      });
      const permissions = await prisma.permission.findMany({
        where: {
          code: {
            in: [
              'purchases.read',
              'purchases.receive',
              'purchases.create',
              'purchases.receive_direct',
              'suppliers.read',
              'inventory.read',
            ],
          },
        },
        select: { id: true },
      });
      expect(permissions).toHaveLength(6);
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
      blindToken = await tokenFor(server, org, user);
    });

    it('403 permission_denied en POST /purchase-orders y POST /purchase-orders/direct, sin guardar nada', async () => {
      const body = orderBody(supplierId, principal, [await line()]);
      const before = await purchaseCounts(prisma, org.id);
      const created = await call('post', '/purchase-orders', blindToken)
        .send(body)
        .expect(403);
      expect(created.body.errorCode).toBe('permission_denied');
      const direct = await receiveDirect(server, blindToken, body).expect(403);
      expect(direct.body.errorCode).toBe('permission_denied');
      expect(await purchaseCounts(prisma, org.id)).toEqual(before);
    });

    it('lee órdenes sin claves de costo, recibe a ciegas y con unitCost → 400 validation_failed sin cambios', async () => {
      const order = await createAuthorizedOrder(
        server,
        managerToken,
        orderBody(supplierId, principal, [await line('5')], {}),
      );
      const [item] = order.items;
      const detail = await call('get', `/purchase-orders/${order.id}`, blindToken).expect(200);
      expect([...costKeysIn(detail.body)]).toEqual([]);
      const list = await call('get', '/purchase-orders', blindToken).expect(200);
      // `total` del cuerpo de la página es el número de órdenes, no un importe.
      expect(list.body.items.length).toBeGreaterThan(0);
      expect([...costKeysIn(list.body.items)]).toEqual([]);

      const before = await purchaseCounts(prisma, org.id);
      const withCost = await request(server)
        .post(`/api/v1/purchase-orders/${order.id}/receipts`)
        .set(bearer(blindToken))
        .set('Idempotency-Key', newKey())
        .send({ items: [{ itemId: item.id, quantity: '1', unitCost: '1.0000' }] })
        .expect(400);
      expect(withCost.body.errorCode).toBe('validation_failed');
      expect(await purchaseCounts(prisma, org.id)).toEqual(before);
      const unchanged = await call('get', `/purchase-orders/${order.id}`, managerToken).expect(200);
      expect(unchanged.body).toMatchObject({
        status: 'authorized',
        updatedAt: order.updatedAt,
        items: [{ receivedQuantity: '0' }],
      });

      const blind = await receiveOrder(server, blindToken, order.id, [[item.id, '2']]).expect(200);
      expect(blind.body.document.status).toBe('partially_received');
      expect([...costKeysIn(blind.body)]).toEqual([]);
    });
  });
});
