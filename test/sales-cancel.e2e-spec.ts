import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';
import {
  expectReconciled,
  newKey,
  onHand,
  stockIn,
} from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Cancelación de ventas (design §6.2, §9.2; criterio 21 e idempotencia).
describe('Ventas: cancelar (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let adminToken: string;
  let managerToken: string;
  let otherToken: string;
  let manager: TestUser;
  let warehouseId: string;
  let pza: string;
  let p100: { id: string };
  let p50: { id: string };

  const cancel = (
    saleId: string,
    body: Record<string, unknown>,
    t = managerToken,
    key = newKey(),
  ) =>
    request(server)
      .post(`/api/v1/sales/${saleId}/cancel`)
      .set(bearer(t))
      .set('Idempotency-Key', key)
      .send(body);
  const decide = (paymentId: string, action: 'verify' | 'reject', body = {}) =>
    request(server)
      .post(`/api/v1/payments/${paymentId}/${action}`)
      .set(bearer(managerToken))
      .set('Idempotency-Key', newKey())
      .send(body);

  /** Cajero con su caja y su sesión abierta. */
  async function cashier(openingFloat = '0.00') {
    const user = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const token = await tokenFor(server, org, user);
    const register = await createCashRegister(prisma, org);
    const session = await openSession(server, token, register.id, openingFloat);
    return { user, token, session };
  }
  const expected = async (token: string) =>
    (
      await request(server)
        .get('/api/v1/cash-sessions/current')
        .set(bearer(token))
        .expect(200)
    ).body.expectedCash as string;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    manager = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
    pza = await unitId(prisma, org.id, 'pza');
    warehouseId = (await createCashRegister(prisma, org)).warehouseId;
    p100 = await createSellable(server, adminToken, pza, { price: '100.00' });
    p50 = await createSellable(server, adminToken, pza, { price: '50.00' });
    await stockIn(server, adminToken, warehouseId, [
      { variantId: p100.id, quantity: '100', unitCost: '40.0000' },
      { variantId: p50.id, quantity: '100', unitCost: '20.0000' },
    ]);
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  /** Venta de dos partidas (100 + 2 × 50 = 200.00) con tarjeta 120 + efectivo 100 (cambio 20). */
  const twoLines = (token: string) =>
    confirmSale(
      server,
      token,
      saleBody(
        [
          { variantId: p100.id, quantity: '1' },
          { variantId: p50.id, quantity: '2' },
        ],
        [
          { method: 'card', amount: '120.00', reference: 'AUT-77' },
          { method: 'cash', amount: '100.00' },
        ],
        '200.00',
      ),
    ).expect(201);

  describe('criterio 21', () => {
    it('el gerente cancela con motivo: existencias de vuelta al costo original, efectivo devuelto, tarjeta anulada y auditoría', async () => {
      const c = await cashier('500.00');
      const sale = (await twoLines(c.token)).body;
      expect(await expected(c.token)).toBe('580.00');
      const stockBefore = await onHand(prisma, org.id, p50.id, warehouseId);
      const res = await cancel(sale.id, {
        reason: ' Cliente devolvió todo ',
      }).expect(200);
      expect(res.body).toMatchObject({
        id: sale.id,
        folio: sale.folio,
        status: 'cancelled',
        cancellation: {
          cancelledAt: expect.any(String),
          cancelledBy: { id: manager.id },
          authorizedBy: { id: manager.id },
          reason: 'Cliente devolvió todo',
        },
      });
      expect(
        res.body.payments.map((p: { method: string; status: string }) => [
          p.method,
          p.status,
        ]),
      ).toEqual([
        ['card', 'voided'],
        ['cash', 'refunded'],
      ]);
      const movements = await prisma.inventoryMovement.findMany({
        where: { saleId: sale.id, type: 'sale_cancellation' },
        orderBy: { variantId: 'asc' },
      });
      expect(movements).toHaveLength(2);
      const costs = Object.fromEntries(
        movements.map((m) => [m.variantId, m.unitCost?.toFixed(4)]),
      );
      expect(costs).toEqual({ [p100.id]: '40.0000', [p50.id]: '20.0000' });
      expect(await onHand(prisma, org.id, p50.id, warehouseId)).toBe(
        (Number(stockBefore) + 2).toFixed(3),
      );
      expect(await expected(c.token)).toBe('500.00');
      const cash = await prisma.cashMovement.findFirstOrThrow({
        where: { saleId: sale.id, type: 'sale_cancellation' },
      });
      expect(cash.amount.toFixed(2)).toBe('-80.00');
      const refunds = await prisma.refund.findMany({
        where: { saleId: sale.id },
      });
      expect(
        refunds.map((r) => [r.methodCode, r.status, r.amount.toFixed(2)]),
      ).toEqual([['cash', 'completed', '80.00']]);
      expect(res.body.refunds).toEqual([
        expect.objectContaining({
          paymentLine: 2,
          method: 'cash',
          amount: '80.00',
          status: 'completed',
          completionMethod: null,
          completedAt: expect.any(String),
        }),
      ]);
      expect(res.body.flags.hasPendingRefund).toBe(false);
      expect(
        (
          await prisma.paymentTransaction.findMany({
            where: { payment: { saleId: sale.id } },
            orderBy: { createdAt: 'asc' },
          })
        )
          .map((t) => t.type)
          .sort(),
      ).toEqual(['captured', 'captured', 'refunded', 'voided']);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'sales.cancelled', entityId: sale.id },
      });
      expect(audit.metadata).toMatchObject({
        folio: sale.folio,
        reason: 'Cliente devolvió todo',
        total: '200.00',
        operatorId: manager.id,
        authorizedById: manager.id,
        viaSupervisor: false,
        cashRefunded: '80.00',
        voidedCards: 1,
        refundPendingTransfers: 0,
      });
      // Ya cancelada → 409.
      const again = await cancel(sale.id, { reason: 'Otra vez' }).expect(409);
      expect(again.body.errorCode).toBe('sale_already_cancelled');
    });

    it('el cajero cancela con usuario y PIN del gerente; sin supervisor → 403; PIN incorrecto → 403 genérico', async () => {
      const c = await cashier();
      const sale = (await twoLines(c.token)).body;
      const denied = await cancel(sale.id, { reason: 'Error' }, c.token).expect(
        403,
      );
      expect(denied.body.errorCode).toBe('cancel_authorization_required');
      const wrong = await cancel(
        sale.id,
        {
          reason: 'Error',
          supervisor: { username: manager.username, pin: '999999' },
        },
        c.token,
      ).expect(403);
      expect(wrong.body.errorCode).toBe('invalid_supervisor_credentials');
      const res = await cancel(
        sale.id,
        {
          reason: 'Error de captura',
          supervisor: { username: manager.username, pin: manager.pin },
        },
        c.token,
      ).expect(200);
      expect(res.body.cancellation).toMatchObject({
        cancelledBy: { id: c.user.id },
        authorizedBy: { id: manager.id, username: manager.username },
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'sales.cancelled', entityId: sale.id },
      });
      expect(audit.actorUserId).toBe(c.user.id);
      expect(audit.metadata).toMatchObject({
        authorizedById: manager.id,
        viaSupervisor: true,
      });
      expect(JSON.stringify(audit.metadata)).not.toContain(manager.pin);
    });

    it('sin motivo → 400; venta ajena → 404; sesión cerrada → 409 cash_session_closed', async () => {
      const c = await cashier();
      const sale = (await twoLines(c.token)).body;
      for (const body of [{}, { reason: '   ' }, { reason: 'x'.repeat(201) }]) {
        const res = await cancel(sale.id, body).expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
      const other = await cashier();
      const hidden = await cancel(
        sale.id,
        {
          reason: 'x',
          supervisor: { username: manager.username, pin: manager.pin },
        },
        other.token,
      ).expect(404);
      expect(hidden.body.errorCode).toBe('sale_not_found');
      const foreign = await cancel(sale.id, { reason: 'x' }, otherToken).expect(
        404,
      );
      expect(foreign.body.errorCode).toBe('sale_not_found');
      await request(server)
        .post(`/api/v1/cash-sessions/${c.session.id}/close`)
        .set(bearer(c.token))
        .set('Idempotency-Key', newKey())
        .send({ countedCash: '80.00' })
        .expect(200);
      const closed = await cancel(sale.id, { reason: 'Tarde' }).expect(409);
      expect(closed.body.errorCode).toBe('cash_session_closed');
      expect(
        (await prisma.sale.findUniqueOrThrow({ where: { id: sale.id } }))
          .status,
      ).toBe('completed');
    });

    it('transferencias: pendiente → cancelled; verificada → refund_pending con reembolso pendiente; rechazada sin cambio', async () => {
      const c = await cashier();
      const sale = (
        await confirmSale(
          server,
          c.token,
          saleBody(
            [{ variantId: p100.id, quantity: '3' }],
            [
              { method: 'transfer', amount: '100.00', reference: 'T-1' },
              { method: 'transfer', amount: '100.00', reference: 'T-2' },
              { method: 'transfer', amount: '100.00', reference: 'T-3' },
            ],
            '300.00',
          ),
        ).expect(201)
      ).body;
      const [p1, p2, p3] = sale.payments as { id: string }[];
      await decide(p2.id, 'verify').expect(200);
      await decide(p3.id, 'reject', { reason: 'No llegó' }).expect(200);
      const res = await cancel(sale.id, { reason: 'Devolución' }).expect(200);
      expect(
        res.body.payments.map((p: { status: string }) => p.status),
      ).toEqual(['cancelled', 'refund_pending', 'rejected']);
      const refunds = await prisma.refund.findMany({
        where: { saleId: sale.id },
      });
      expect(
        refunds.map((r) => [
          r.paymentId,
          r.methodCode,
          r.status,
          r.amount.toFixed(2),
        ]),
      ).toEqual([[p2.id, 'transfer', 'pending', '100.00']]);
      const types = await prisma.paymentTransaction.findMany({
        where: { paymentId: { in: [p1.id, p2.id] }, type: { not: 'captured' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(types.map((t) => [t.paymentId, t.type, t.reason])).toEqual(
        expect.arrayContaining([
          [p1.id, 'cancelled', 'Devolución'],
          [p2.id, 'refund_requested', 'Devolución'],
        ]),
      );
      expect(
        await prisma.cashMovement.count({ where: { saleId: sale.id } }),
      ).toBe(0);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'sales.cancelled', entityId: sale.id },
      });
      expect(audit.metadata).toMatchObject({
        cashRefunded: '0.00',
        voidedCards: 0,
        refundPendingTransfers: 1,
      });
    });
  });

  describe('idempotencia de cancelar', () => {
    it('en serie: misma clave → la repetición; otro motivo con la misma clave → 409', async () => {
      const c = await cashier();
      const sale = (await twoLines(c.token)).body;
      const key = newKey();
      const first = await cancel(
        sale.id,
        { reason: 'Error' },
        managerToken,
        key,
      ).expect(200);
      const again = await cancel(
        sale.id,
        { reason: ' Error ' },
        managerToken,
        key,
      ).expect(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      const reused = await cancel(
        sale.id,
        { reason: 'Otro' },
        managerToken,
        key,
      ).expect(409);
      expect(reused.body.errorCode).toBe('idempotency_key_reused');
      expect(await countAudit(prisma, 'sales.cancelled', sale.id)).toBe(1);
      expect(
        await prisma.inventoryMovement.count({
          where: { saleId: sale.id, type: 'sale_cancellation' },
        }),
      ).toBe(2);
    });

    it('en paralelo: misma clave → una sola cancelación; claves distintas → una 200 y una 409', async () => {
      const c = await cashier();
      const sale = (await twoLines(c.token)).body;
      const key = newKey();
      const same = await Promise.all([
        cancel(sale.id, { reason: 'Error' }, managerToken, key),
        cancel(sale.id, { reason: 'Error' }, managerToken, key),
        cancel(sale.id, { reason: 'Error' }, managerToken, key),
      ]);
      expect(same.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(
        same.filter((r) => r.headers['idempotent-replayed'] === 'true'),
      ).toHaveLength(2);
      expect(await countAudit(prisma, 'sales.cancelled', sale.id)).toBe(1);
      expect(
        await prisma.cashMovement.count({
          where: { saleId: sale.id, type: 'sale_cancellation' },
        }),
      ).toBe(1);

      const other = (await twoLines(c.token)).body;
      const distinct = await Promise.all([
        cancel(other.id, { reason: 'A' }),
        cancel(other.id, { reason: 'B' }),
      ]);
      expect(distinct.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      expect(distinct.find((r) => r.status === 409)!.body.errorCode).toBe(
        'sale_already_cancelled',
      );
    });
  });
});
