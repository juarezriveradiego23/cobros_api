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
  type TestUser,
} from './support/fixtures.js';
import { expectReconciled, newKey, stockIn } from './support/inventory.js';
import {
  commerceCounts,
  confirmSale,
  createCashRegister,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

type Method = 'get' | 'post' | 'patch' | 'put';

/** Ids de la organización A que el admin de B no debe ver ni tocar. */
interface OrgData {
  org: TestOrganization;
  adminToken: string;
  manager: TestUser;
  cashierToken: string;
  registerId: string;
  warehouseId: string;
  sessionId: string;
  variantId: string;
  sku: string;
  productName: string;
  saleId: string;
  cardPaymentId: string;
  transferPaymentId: string;
  movementId: string;
}

// Aislamiento entre organizaciones en ventas, pagos, cajas, sesiones, cortes
// y datos del ticket (design §5.2, RF-61; criterio 25). A hace el papel de
// `demo` y B el de `demo-b`.
describe('Ventas y caja: aislamiento entre organizaciones (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let a: OrgData;
  let b: OrgData;

  const call = (method: Method, path: string, token: string) =>
    request(server)[method](`/api/v1${path}`).set(bearer(token));

  /** Caja, sesión abierta de un cajero, una venta con tarjeta + transferencia y un movimiento. */
  async function setup(): Promise<OrgData> {
    const org = await createOrganization(prisma);
    const [admin, manager, cashier] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['manager'] }),
      createUser(prisma, { organization: org, roles: ['cashier'] }),
    ]);
    const adminToken = await tokenFor(server, org, admin);
    const cashierToken = await tokenFor(server, org, cashier);
    const pza = await unitId(prisma, org.id, 'pza');
    const register = await createCashRegister(prisma, org);
    const productName = `Producto aislado ${org.code}`;
    const variant = await createSellable(server, adminToken, pza, {
      price: '100.00',
      name: productName,
      // Los SKU automáticos se repiten entre organizaciones.
      sku: `TEN-${org.code}`,
    });
    await stockIn(server, adminToken, register.warehouseId, [
      { variantId: variant.id, quantity: '20', unitCost: '30.0000' },
    ]);
    const session = await openSession(
      server,
      cashierToken,
      register.id,
      '50.00',
    );
    const sale = await confirmSale(
      server,
      cashierToken,
      saleBody(
        [{ variantId: variant.id, quantity: '2' }],
        [
          { method: 'card', amount: '120.00', reference: 'AUT-TEN-1' },
          { method: 'transfer', amount: '80.00', reference: 'SPEI-TEN-1' },
        ],
        '200.00',
      ),
    ).expect(201);
    const movement = await call(
      'post',
      `/cash-sessions/${session.id}/movements`,
      cashierToken,
    )
      .set('Idempotency-Key', newKey())
      .send({ type: 'in', amount: '20.00', reason: 'Cambio' })
      .expect(201);
    const payments = sale.body.payments as { id: string; method: string }[];
    return {
      org,
      adminToken,
      manager,
      cashierToken,
      registerId: register.id,
      warehouseId: register.warehouseId,
      sessionId: session.id,
      variantId: variant.id,
      sku: variant.sku,
      productName,
      saleId: sale.body.id,
      cardPaymentId: payments.find((p) => p.method === 'card')!.id,
      transferPaymentId: payments.find((p) => p.method === 'transfer')!.id,
      movementId: movement.body.id,
    };
  }

  /** Lo que A tiene guardado y que ninguna petición de B debe cambiar. */
  const stateOf = async (data: OrgData) => ({
    counts: await commerceCounts(prisma, data.org.id),
    sale: await prisma.sale.findUniqueOrThrow({ where: { id: data.saleId } }),
    session: await prisma.cashSession.findUniqueOrThrow({
      where: { id: data.sessionId },
    }),
    register: await prisma.cashRegister.findUniqueOrThrow({
      where: { id: data.registerId },
    }),
    payments: await prisma.payment.findMany({
      where: { saleId: data.saleId },
      orderBy: { lineNumber: 'asc' },
    }),
    branch: await prisma.branch.findUniqueOrThrow({
      where: { id: data.org.branchId },
    }),
    manager: await prisma.user.findUniqueOrThrow({
      where: { id: data.manager.id },
      select: { failedPinAttempts: true, lockedUntil: true },
    }),
  });

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    a = await setup();
    b = await setup();
  });

  afterAll(async () => {
    await expectReconciled(prisma, a.org.id);
    await expectReconciled(prisma, b.org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('404 en venta, sesión, corte, caja y pago de A, sin cambiar nada', async () => {
    const before = await stateOf(a);
    const cases: [Method, string, Record<string, unknown>, string][] = [
      ['get', `/sales/${a.saleId}`, {}, 'sale_not_found'],
      [
        'post',
        `/sales/${a.saleId}/cancel`,
        { reason: 'Ajena' },
        'sale_not_found',
      ],
      ['get', `/cash-sessions/${a.sessionId}`, {}, 'cash_session_not_found'],
      [
        'get',
        `/cash-sessions/${a.sessionId}/report`,
        {},
        'cash_session_not_found',
      ],
      [
        'post',
        `/cash-sessions/${a.sessionId}/close`,
        { countedCash: '0.00', reason: 'Ajena' },
        'cash_session_not_found',
      ],
      [
        'post',
        `/cash-sessions/${a.sessionId}/movements`,
        { type: 'out', amount: '1.00', reason: 'Ajena' },
        'cash_session_not_found',
      ],
      ['get', `/cash-registers/${a.registerId}`, {}, 'cash_register_not_found'],
      [
        'patch',
        `/cash-registers/${a.registerId}`,
        { name: 'Ajena' },
        'cash_register_not_found',
      ],
      [
        'post',
        `/cash-registers/${a.registerId}/deactivate`,
        {},
        'cash_register_not_found',
      ],
      [
        'post',
        `/cash-registers/${a.registerId}/reactivate`,
        {},
        'cash_register_not_found',
      ],
      [
        'post',
        `/payments/${a.transferPaymentId}/verify`,
        {},
        'payment_not_found',
      ],
      [
        'post',
        `/payments/${a.transferPaymentId}/reject`,
        { reason: 'Ajena' },
        'payment_not_found',
      ],
      [
        'put',
        `/ticket-settings/branches/${a.org.branchId}`,
        { phone: '1234' },
        'branch_not_found',
      ],
    ];
    for (const [method, path, body, errorCode] of cases) {
      const res = await call(method, path, b.adminToken)
        .set('Idempotency-Key', newKey())
        .send(body);
      expect([method, path, res.status, res.body.errorCode]).toEqual([
        method,
        path,
        404,
        errorCode,
      ]);
    }
    expect(await stateOf(a)).toEqual(before);
  });

  it('ids de A en un cuerpo → 400 (variante, caja, sucursal y almacén)', async () => {
    const before = await stateOf(a);
    const countsB = await commerceCounts(prisma, b.org.id);
    // La sesión abierta de B es del cajero; el admin de B abre la suya.
    const register = await createCashRegister(prisma, b.org);
    await openSession(server, b.adminToken, register.id);

    const quote = await call('post', '/pos/quote', b.adminToken)
      .send({
        items: [
          { variantId: b.variantId, quantity: '1' },
          { variantId: a.variantId, quantity: '1' },
        ],
      })
      .expect(400);
    expect([quote.body.errorCode, quote.body.line]).toEqual([
      'invalid_variant',
      2,
    ]);
    const sale = await confirmSale(
      server,
      b.adminToken,
      saleBody(
        [{ variantId: a.variantId, quantity: '1' }],
        [{ method: 'cash', amount: '100.00' }],
        '100.00',
      ),
    ).expect(400);
    expect([sale.body.errorCode, sale.body.line]).toEqual([
      'invalid_variant',
      1,
    ]);

    const session = await call('post', '/cash-sessions', b.cashierToken)
      .set('Idempotency-Key', newKey())
      .send({ cashRegisterId: a.registerId, openingFloat: '0.00' })
      .expect(400);
    expect(session.body.errorCode).toBe('invalid_cash_register');

    const branch = await call('post', '/cash-registers', b.adminToken)
      .send({ code: 'caja-ajena', name: 'Ajena', branchId: a.org.branchId })
      .expect(400);
    expect(branch.body.errorCode).toBe('invalid_branch');
    const warehouse = await call('post', '/cash-registers', b.adminToken)
      .send({
        code: 'caja-ajena',
        name: 'Ajena',
        branchId: b.org.branchId,
        warehouseId: a.warehouseId,
      })
      .expect(400);
    expect(warehouse.body.errorCode).toBe('invalid_warehouse');
    // Caja sin sesión abierta: con sesión, cambiar el almacén da 409.
    const idle = await createCashRegister(prisma, b.org);
    const edit = await call('patch', `/cash-registers/${idle.id}`, b.adminToken)
      .send({ warehouseId: a.warehouseId })
      .expect(400);
    expect(edit.body.errorCode).toBe('invalid_warehouse');

    expect(await stateOf(a)).toEqual(before);
    const after = await commerceCounts(prisma, b.org.id);
    // Solo la sesión del admin de B (sin ventas ni movimientos nuevos).
    expect(after).toEqual({
      ...countsB,
      commerceOperations: countsB.commerceOperations + 1,
    });
  });

  it('un supervisor de A no autoriza en B: 403 genérico sin contar intento en A', async () => {
    const before = await stateOf(a);
    const countsB = await commerceCounts(prisma, b.org.id);
    // B ya tiene la sesión del cajero abierta (setup).
    const discount = await confirmSale(
      server,
      b.cashierToken,
      saleBody(
        [{ variantId: b.variantId, quantity: '1' }],
        [{ method: 'cash', amount: '85.00' }],
        '85.00',
        {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: { username: a.manager.username, pin: a.manager.pin },
        },
      ),
    ).expect(403);
    expect(discount.body.errorCode).toBe('invalid_supervisor_credentials');

    const cancel = await call(
      'post',
      `/sales/${b.saleId}/cancel`,
      b.cashierToken,
    )
      .set('Idempotency-Key', newKey())
      .send({
        reason: 'Supervisor ajeno',
        supervisor: { username: a.manager.username, pin: a.manager.pin },
      })
      .expect(403);
    expect(cancel.body.errorCode).toBe('invalid_supervisor_credentials');

    expect(await stateOf(a)).toEqual(before);
    expect(before.manager).toEqual({ failedPinAttempts: 0, lockedUntil: null });
    expect(await commerceCounts(prisma, b.org.id)).toEqual(countsB);
    const saleB = await prisma.sale.findUniqueOrThrow({
      where: { id: b.saleId },
    });
    expect(saleB.status).toBe('completed');
  });

  it('búsqueda del POS de B: el producto y el SKU de A no aparecen', async () => {
    const search = await call(
      'get',
      `/pos/variants?search=${encodeURIComponent('Producto aislado')}`,
      b.cashierToken,
    ).expect(200);
    const ids = search.body.items.map(
      (v: { variantId: string }) => v.variantId,
    );
    expect(ids).toContain(b.variantId);
    expect(ids).not.toContain(a.variantId);
    const byCode = await call(
      'get',
      `/pos/variants/by-code/${a.sku}`,
      b.cashierToken,
    ).expect(404);
    expect(byCode.body.errorCode).toBe('variant_not_found');
  });

  it('los listados de B no contienen ningún id de A', async () => {
    const idsOfA = [
      a.org.id,
      a.org.branchId,
      a.registerId,
      a.warehouseId,
      a.sessionId,
      a.saleId,
      a.cardPaymentId,
      a.transferPaymentId,
      a.movementId,
      a.variantId,
    ];
    const listings = [
      '/sales',
      '/sales?pageSize=100',
      '/payments/pending-transfers',
      '/cash-registers',
      '/cash-registers?includeInactive=true',
      '/cash-sessions',
      '/cash-sessions?status=open',
      `/cash-sessions/${b.sessionId}/report`,
      '/payment-methods',
      '/ticket-settings',
      `/sales?cashRegisterId=${a.registerId}`,
      `/sales?cashSessionId=${a.sessionId}`,
      `/payments/pending-transfers?cashRegisterId=${a.registerId}`,
      `/cash-sessions?cashRegisterId=${a.registerId}`,
    ];
    for (const path of listings) {
      const res = await call('get', path, b.adminToken).expect(200);
      const text = JSON.stringify(res.body);
      const leaked = idsOfA.filter((id) => text.includes(id));
      expect([path, leaked]).toEqual([path, []]);
    }
    // Y los de B sí aparecen (el listado no está vacío por otra razón).
    const sales = await call('get', '/sales', b.adminToken).expect(200);
    expect(sales.body.items.map((s: { id: string }) => s.id)).toContain(
      b.saleId,
    );
    const pending = await call(
      'get',
      '/payments/pending-transfers',
      b.adminToken,
    ).expect(200);
    expect(pending.body.items.map((p: { id: string }) => p.id)).toEqual([
      b.transferPaymentId,
    ]);
  });
});
