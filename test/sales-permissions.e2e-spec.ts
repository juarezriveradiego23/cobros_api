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
import { expectReconciled, newKey, stockIn } from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

type Method = 'get' | 'post' | 'patch' | 'put';

const ID = '0190d0c0-0000-7000-8000-000000000001';

/** Todas las rutas nuevas de ventas, pagos, caja, POS y ticket (design §5.2). */
const ALL_ROUTES: [Method, string][] = [
  ['get', '/pos/settings'],
  ['get', '/payment-methods'],
  ['get', '/pos/variants'],
  ['get', '/pos/variants/by-code/DEMO-1'],
  ['post', '/pos/quote'],
  ['post', '/sales'],
  ['get', '/sales'],
  ['get', `/sales/${ID}`],
  ['post', `/sales/${ID}/cancel`],
  ['get', '/payments/pending-transfers'],
  ['post', `/payments/${ID}/verify`],
  ['post', `/payments/${ID}/reject`],
  ['get', '/cash-registers'],
  ['get', `/cash-registers/${ID}`],
  ['post', '/cash-registers'],
  ['patch', `/cash-registers/${ID}`],
  ['post', `/cash-registers/${ID}/deactivate`],
  ['post', `/cash-registers/${ID}/reactivate`],
  ['post', '/cash-sessions'],
  ['get', '/cash-sessions/current'],
  ['get', '/cash-sessions'],
  ['get', `/cash-sessions/${ID}`],
  ['get', `/cash-sessions/${ID}/report`],
  ['post', `/cash-sessions/${ID}/movements`],
  ['post', `/cash-sessions/${ID}/close`],
  ['get', '/ticket-settings'],
  ['put', '/ticket-settings'],
  ['put', `/ticket-settings/branches/${ID}`],
];

// Permisos de ventas y caja (design §5.2, §5.3, §18.2; criterios 1, 2 y 4 e
// includeInactive por rol). Los usuarios son de cobros_test (createUser).
describe('Ventas y caja: permisos (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let managerToken: string;
  let keeperToken: string;
  let cashierToken: string;
  let otherCashierToken: string;
  let registerId: string;
  let otherRegisterId: string;
  let sessionId: string;
  let otherSessionId: string;
  let saleId: string;
  let otherSaleId: string;
  let transferPaymentId: string;
  let product: { id: string };

  const call = (method: Method, path: string, token?: string) => {
    const req = request(server)[method](`/api/v1${path}`);
    return token ? req.set(bearer(token)) : req;
  };

  /** Venta de una pieza de 10.00 con la forma de pago indicada. */
  const sell = (token: string, method: 'cash' | 'transfer' = 'cash') =>
    confirmSale(
      server,
      token,
      saleBody(
        [{ variantId: product.id, quantity: '1' }],
        [
          method === 'cash'
            ? { method, amount: '10.00' }
            : { method, amount: '10.00', reference: 'SPEI-PERM-1' },
        ],
        '10.00',
      ),
    ).expect(201);

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const [admin, manager, keeper, cashier, otherCashier] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['manager'] }),
      createUser(prisma, { organization: org, roles: ['warehouse_keeper'] }),
      createUser(prisma, { organization: org, roles: ['cashier'] }),
      createUser(prisma, { organization: org, roles: ['cashier'] }),
    ]);
    adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    keeperToken = await tokenFor(server, org, keeper);
    cashierToken = await tokenFor(server, org, cashier);
    otherCashierToken = await tokenFor(server, org, otherCashier);

    const pza = await unitId(prisma, org.id, 'pza');
    const register = await createCashRegister(prisma, org);
    registerId = register.id;
    otherRegisterId = (await createCashRegister(prisma, org)).id;
    product = await createSellable(server, adminToken, pza, { price: '10.00' });
    await stockIn(server, adminToken, register.warehouseId, [
      { variantId: product.id, quantity: '50', unitCost: '4.0000' },
    ]);

    sessionId = (await openSession(server, cashierToken, registerId)).id;
    otherSessionId = (
      await openSession(server, otherCashierToken, otherRegisterId)
    ).id;
    saleId = (await sell(cashierToken)).body.id;
    const transferSale = await sell(cashierToken, 'transfer');
    transferPaymentId = transferSale.body.payments[0].id;
    otherSaleId = (await sell(otherCashierToken)).body.id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('criterio 1: 401 sin token en todas las rutas nuevas', async () => {
    expect(ALL_ROUTES).toHaveLength(28);
    for (const [method, path] of ALL_ROUTES) {
      const res = await call(method, path)
        .set('Idempotency-Key', newKey())
        .send({});
      expect([method, path, res.status]).toEqual([method, path, 401]);
    }
  });

  it('criterio 2: el almacenista recibe 403 al abrir caja, vender, listar ventas y ver cortes', async () => {
    const denied: [Method, string][] = [
      ['post', '/cash-sessions'],
      ['post', '/sales'],
      ['get', '/sales'],
      ['get', `/sales/${saleId}`],
      ['get', '/cash-sessions'],
      ['get', `/cash-sessions/${sessionId}`],
      ['get', `/cash-sessions/${sessionId}/report`],
      ['get', '/pos/variants'],
      ['post', '/pos/quote'],
    ];
    for (const [method, path] of denied) {
      const res = await call(method, path, keeperToken)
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

  it('criterio 2: el cajero no cancela sin supervisor, no verifica, no cierra ni ve cortes ajenos', async () => {
    const cancel = await call('post', `/sales/${saleId}/cancel`, cashierToken)
      .set('Idempotency-Key', newKey())
      .send({ reason: 'Prueba de permisos' })
      .expect(403);
    expect(cancel.body.errorCode).toBe('cancel_authorization_required');

    for (const action of ['verify', 'reject'] as const) {
      const res = await call(
        'post',
        `/payments/${transferPaymentId}/${action}`,
        cashierToken,
      )
        .set('Idempotency-Key', newKey())
        .send(action === 'reject' ? { reason: 'No llegó' } : {})
        .expect(403);
      expect([action, res.body.errorCode]).toEqual([
        action,
        'permission_denied',
      ]);
    }
    const pending = await call(
      'get',
      '/payments/pending-transfers',
      cashierToken,
    ).expect(403);
    expect(pending.body.errorCode).toBe('permission_denied');

    // Sesión de otro cajero: ni cerrarla, ni verla, ni su corte.
    const close = await call(
      'post',
      `/cash-sessions/${otherSessionId}/close`,
      cashierToken,
    )
      .set('Idempotency-Key', newKey())
      .send({ countedCash: '10.00', reason: 'Cierre ajeno' })
      .expect(403);
    expect(close.body.errorCode).toBe('permission_denied');
    for (const path of [
      `/cash-sessions/${otherSessionId}`,
      `/cash-sessions/${otherSessionId}/report`,
    ]) {
      const res = await call('get', path, cashierToken).expect(403);
      expect([path, res.body.errorCode]).toEqual([path, 'permission_denied']);
    }
    // Movimientos solo el dueño.
    const movement = await call(
      'post',
      `/cash-sessions/${otherSessionId}/movements`,
      cashierToken,
    )
      .set('Idempotency-Key', newKey())
      .send({ type: 'in', amount: '5.00', reason: 'Cambio' })
      .expect(403);
    expect(movement.body.errorCode).toBe('cash_session_not_owner');
    // Su propia sesión y su corte sí.
    await call(
      'get',
      `/cash-sessions/${sessionId}/report`,
      cashierToken,
    ).expect(200);
    const own = await call('get', '/cash-sessions', cashierToken).expect(200);
    expect(own.body.items.map((s: { id: string }) => s.id)).toEqual([
      sessionId,
    ]);
    // Nada cambió en la sesión ajena.
    const other = await prisma.cashSession.findUniqueOrThrow({
      where: { id: otherSessionId },
    });
    expect([other.status, other.closedById]).toEqual(['open', null]);
  });

  /** CRUD de cajas y datos del ticket. */
  const adminOnly = (): [Method, string, Record<string, unknown>][] => [
    [
      'post',
      '/cash-registers',
      { code: 'caja-perm', name: 'Caja permisos', branchId: org.branchId },
    ],
    ['patch', `/cash-registers/${otherRegisterId}`, { name: 'Otro nombre' }],
    ['post', `/cash-registers/${otherRegisterId}/deactivate`, {}],
    ['post', `/cash-registers/${otherRegisterId}/reactivate`, {}],
    ['get', '/ticket-settings', {}],
    ['put', '/ticket-settings', { tradeName: 'Sin permiso' }],
    ['put', `/ticket-settings/branches/${org.branchId}`, { phone: '1234' }],
  ];

  it('criterio 2: cajero y gerente reciben 403 en el CRUD de cajas y en los datos del ticket', async () => {
    const before = await prisma.cashRegister.findMany({
      where: { organizationId: org.id },
      orderBy: { id: 'asc' },
    });
    for (const [role, token] of [
      ['cajero', cashierToken],
      ['gerente', managerToken],
    ] as const) {
      for (const [method, path, body] of adminOnly()) {
        const res = await call(method, path, token).send(body);
        expect([role, method, path, res.status, res.body.errorCode]).toEqual([
          role,
          method,
          path,
          403,
          'permission_denied',
        ]);
      }
    }
    expect(
      await prisma.cashRegister.findMany({
        where: { organizationId: org.id },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(before);
    // El administrador sí.
    await call('get', '/ticket-settings', adminToken).expect(200);
    await call('get', `/cash-registers/${otherRegisterId}`, adminToken).expect(
      200,
    );
  });

  it('el gerente verifica transferencias, ve cortes ajenos y lee las cajas', async () => {
    await call(
      'get',
      `/cash-sessions/${sessionId}/report`,
      managerToken,
    ).expect(200);
    await call('get', '/payments/pending-transfers', managerToken).expect(200);
    await call('get', '/cash-registers', managerToken).expect(200);
  });

  it('criterio 4: el cajero no ve la venta de otro cajero (listado y 404 en el detalle); el gerente sí', async () => {
    const own = await call('get', '/sales', cashierToken).expect(200);
    const ownIds = own.body.items.map((s: { id: string }) => s.id);
    expect(ownIds).toContain(saleId);
    expect(ownIds).not.toContain(otherSaleId);
    expect(own.body.total).toBe(2);

    const detail = await call(
      'get',
      `/sales/${otherSaleId}`,
      cashierToken,
    ).expect(404);
    expect(detail.body.errorCode).toBe('sale_not_found');
    // Cancelar una venta que no ve: el mismo 404.
    const cancel = await call(
      'post',
      `/sales/${otherSaleId}/cancel`,
      cashierToken,
    )
      .set('Idempotency-Key', newKey())
      .send({ reason: 'No es mía' })
      .expect(404);
    expect(cancel.body.errorCode).toBe('sale_not_found');

    const all = await call('get', '/sales', managerToken).expect(200);
    const allIds = all.body.items.map((s: { id: string }) => s.id);
    expect(allIds).toEqual(expect.arrayContaining([saleId, otherSaleId]));
    const seen = await call(
      'get',
      `/sales/${otherSaleId}`,
      managerToken,
    ).expect(200);
    expect(seen.body.id).toBe(otherSaleId);
  });

  it('GET /cash-registers?includeInactive=true: 403 al cajero, 200 solo activas sin el filtro y 200 con inactivas al admin', async () => {
    const inactive = await createCashRegister(prisma, org, {
      name: 'Caja inactiva',
    });
    await call(
      'post',
      `/cash-registers/${inactive.id}/deactivate`,
      adminToken,
    ).expect(200);

    const denied = await call(
      'get',
      '/cash-registers?includeInactive=true',
      cashierToken,
    ).expect(403);
    expect(denied.body.errorCode).toBe('permission_denied');
    const managerDenied = await call(
      'get',
      '/cash-registers?includeInactive=true',
      managerToken,
    ).expect(403);
    expect(managerDenied.body.errorCode).toBe('permission_denied');

    const active = await call('get', '/cash-registers', cashierToken).expect(
      200,
    );
    const activeIds = active.body.map((r: { id: string }) => r.id);
    expect(activeIds).toEqual(
      expect.arrayContaining([registerId, otherRegisterId]),
    );
    expect(activeIds).not.toContain(inactive.id);
    expect(active.body.every((r: { isActive: boolean }) => r.isActive)).toBe(
      true,
    );

    const all = await call(
      'get',
      '/cash-registers?includeInactive=true',
      adminToken,
    ).expect(200);
    const row = all.body.find((r: { id: string }) => r.id === inactive.id);
    expect(row).toMatchObject({ id: inactive.id, isActive: false });
  });
});
