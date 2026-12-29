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
} from './support/fixtures.js';
import { expectReconciled, newKey } from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Reembolsos pendientes: listar, completar y rechazar (ventas.md,
// "Reembolsos"). Venta con transferencia verificada → cancelar → reembolso
// pendiente.
describe('Reembolsos (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let managerToken: string;
  let cashierToken: string;
  let keeperToken: string;
  let otherToken: string;
  let sessionId: string;
  let variantId: string;

  const get = (path: string, t = managerToken) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const decide = (
    refundId: string,
    action: 'complete' | 'reject',
    body: Record<string, unknown>,
    t = managerToken,
    key = newKey(),
  ) =>
    request(server)
      .post(`/api/v1/refunds/${refundId}/${action}`)
      .set(bearer(t))
      .set('Idempotency-Key', key)
      .send(body);

  /** Venta de 100.00 (tarjeta 40 + transferencia 60) con la transferencia verificada y cancelada; devuelve el reembolso pendiente. */
  async function pendingRefund() {
    const res = await confirmSale(
      server,
      cashierToken,
      saleBody(
        [{ variantId, quantity: '1' }],
        [
          { method: 'card', amount: '40.00', reference: 'AUT-1' },
          { method: 'transfer', amount: '60.00', reference: 'SPEI 0987654321' },
        ],
        '100.00',
      ),
    ).expect(201);
    const saleId = res.body.id as string;
    const paymentId = res.body.payments[1].id as string;
    await request(server)
      .post(`/api/v1/payments/${paymentId}/verify`)
      .set(bearer(managerToken))
      .set('Idempotency-Key', newKey())
      .expect(200);
    await cancel(saleId);
    const refund = await prisma.refund.findFirstOrThrow({
      where: { paymentId },
    });
    expect(refund.status).toBe('pending');
    return { saleId, folio: res.body.folio as string, paymentId, refund };
  }

  async function cancel(saleId: string) {
    await request(server)
      .post(`/api/v1/sales/${saleId}/cancel`)
      .set(bearer(managerToken))
      .set('Idempotency-Key', newKey())
      .send({ reason: 'El cliente devolvió el producto' })
      .expect(200);
  }

  const transactions = (paymentId: string) =>
    prisma.paymentTransaction.findMany({
      where: { paymentId },
      orderBy: { createdAt: 'asc' },
      select: { type: true, statusAfter: true, reason: true },
    });

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    await prisma.organization.update({
      where: { id: org.id },
      data: { allowNegativeStock: true },
    });
    for (const o of [org, otherOrg]) {
      await createPaymentMethods(prisma, o);
    }
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const manager = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const keeper = await createUser(prisma, {
      organization: org,
      roles: ['warehouse_keeper'],
    });
    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    const adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    cashierToken = await tokenFor(server, org, cashier);
    keeperToken = await tokenFor(server, org, keeper);
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
    sessionId = (
      await openSession(
        server,
        cashierToken,
        (await createCashRegister(prisma, org)).id,
        '500.00',
      )
    ).id;
    const pza = await unitId(prisma, org.id, 'pza');
    variantId = (
      await createSellable(server, adminToken, pza, { price: '100.00' })
    ).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('GET /refunds lista los pendientes; status=completed incluye el efectivo de otra cancelación', async () => {
    const { refund, folio } = await pendingRefund();
    const cash = await confirmSale(
      server,
      cashierToken,
      saleBody(
        [{ variantId, quantity: '1' }],
        [{ method: 'cash', amount: '100.00' }],
        '100.00',
      ),
    ).expect(201);
    await cancel(cash.body.id as string);
    const pending = await get('/refunds').expect(200);
    const row = pending.body.items.find(
      (r: { id: string }) => r.id === refund.id,
    );
    expect(row).toMatchObject({
      id: refund.id,
      folio,
      method: 'transfer',
      amount: '60.00',
      status: 'pending',
      paymentLine: 2,
      paymentReference: 'SPEI 0987654321',
      reason: 'El cliente devolvió el producto',
      completionMethod: null,
      completedAt: null,
      cashRegister: { name: 'Caja de prueba' },
    });
    expect(
      pending.body.items.every(
        (r: { status: string }) => r.status === 'pending',
      ),
    ).toBe(true);
    const completed = await get('/refunds?status=completed&method=cash').expect(
      200,
    );
    expect(completed.body.items[0]).toMatchObject({
      saleId: cash.body.id,
      method: 'cash',
      amount: '100.00',
      status: 'completed',
      completionMethod: null,
    });
    await get('/refunds?status=otro').expect(400);
    await get('/refunds?method=card').expect(400);
  });

  it('completar con transferencia: completed, pago refunded, un evento y auditoría enmascarada; el detalle lo muestra', async () => {
    const { refund, saleId, paymentId } = await pendingRefund();
    const before = await transactions(paymentId);
    const res = await decide(refund.id, 'complete', {
      method: 'transfer',
      reference: ' RASTREO 12345678 ',
      notes: 'Devuelto a la cuenta de origen',
    }).expect(200);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
    expect(res.body).toMatchObject({
      id: refund.id,
      saleId,
      status: 'completed',
      completionMethod: 'transfer',
      completionReference: 'RASTREO 12345678',
      completionNotes: 'Devuelto a la cuenta de origen',
      completedAt: expect.any(String),
      completedBy: { username: expect.any(String) },
      rejectedAt: null,
    });
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
    });
    expect(payment.status).toBe('refunded');
    const after = await transactions(paymentId);
    expect(after.slice(before.length)).toEqual([
      { type: 'refunded', statusAfter: 'refunded', reason: null },
    ]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'refunds.completed', entityId: refund.id },
    });
    expect(audit.metadata).toMatchObject({
      saleId,
      amount: '60.00',
      method: 'transfer',
      reference: '•••5678',
    });
    expect(JSON.stringify(audit.metadata)).not.toContain('RASTREO');
    expect(JSON.stringify(audit.metadata)).not.toContain('Devuelto');
    const detail = await get(`/sales/${saleId}`).expect(200);
    expect(detail.body.refunds).toEqual([
      expect.objectContaining({
        id: refund.id,
        paymentLine: 2,
        method: 'transfer',
        amount: '60.00',
        status: 'completed',
        completionMethod: 'transfer',
        completionReference: 'RASTREO 12345678',
      }),
    ]);
    expect(detail.body.flags.hasPendingRefund).toBe(false);
  });

  it('la misma clave repite (Idempotent-Replayed) sin eventos nuevos; con otro cuerpo, 409 idempotency_key_reused; otra clave, 409 invalid_refund_state', async () => {
    const { refund, paymentId, saleId } = await pendingRefund();
    const pendingDetail = await get(`/sales/${saleId}`).expect(200);
    expect(pendingDetail.body.flags.hasPendingRefund).toBe(true);
    expect(pendingDetail.body.refunds[0]).toMatchObject({ status: 'pending' });
    const key = newKey();
    const body = { method: 'transfer', reference: 'RASTREO 1' };
    const first = await decide(
      refund.id,
      'complete',
      body,
      managerToken,
      key,
    ).expect(200);
    const events = (await transactions(paymentId)).length;
    const audits = await countAudit(prisma, 'refunds.completed', refund.id);
    const replay = await decide(
      refund.id,
      'complete',
      body,
      managerToken,
      key,
    ).expect(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect((await transactions(paymentId)).length).toBe(events);
    expect(await countAudit(prisma, 'refunds.completed', refund.id)).toBe(
      audits,
    );
    const reused = await decide(
      refund.id,
      'complete',
      { method: 'transfer', reference: 'RASTREO 2' },
      managerToken,
      key,
    ).expect(409);
    expect(reused.body.errorCode).toBe('idempotency_key_reused');
    const again = await decide(refund.id, 'complete', body).expect(409);
    expect(again.body).toMatchObject({
      errorCode: 'invalid_refund_state',
      status: 'completed',
    });
  });

  it('concurrencia: dos completar a la vez con claves distintas → un 200 y un 409, un solo evento (10 veces)', async () => {
    for (let i = 0; i < 10; i++) {
      const { refund, paymentId } = await pendingRefund();
      const before = (await transactions(paymentId)).length;
      const results = await Promise.all([
        decide(refund.id, 'complete', {
          method: 'transfer',
          reference: 'RASTREO A',
        }),
        decide(refund.id, 'complete', { method: 'cash' }),
      ]);
      const statuses = results.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      const loser = results.find((r) => r.status === 409)!;
      expect(loser.body.errorCode).toBe('invalid_refund_state');
      expect((await transactions(paymentId)).length).toBe(before + 1);
      expect(
        await prisma.commerceOperation.count({
          where: { refundId: refund.id },
        }),
      ).toBe(1);
    }
  });

  it('rechazar con motivo: rejected, pago refund_rejected, evento y auditoría; completar después → 409', async () => {
    const { refund, paymentId, saleId } = await pendingRefund();
    const res = await decide(refund.id, 'reject', {
      reason: ' El cliente aceptó un cambio ',
    }).expect(200);
    expect(res.body).toMatchObject({
      status: 'rejected',
      rejectionReason: 'El cliente aceptó un cambio',
      rejectedAt: expect.any(String),
      rejectedBy: { username: expect.any(String) },
      completionMethod: null,
      completedAt: null,
    });
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } }))
        .status,
    ).toBe('refund_rejected');
    expect((await transactions(paymentId)).at(-1)).toEqual({
      type: 'refund_rejected',
      statusAfter: 'refund_rejected',
      reason: 'El cliente aceptó un cambio',
    });
    expect(await countAudit(prisma, 'refunds.rejected', refund.id)).toBe(1);
    const detail = await get(`/sales/${saleId}`).expect(200);
    expect(detail.body.refunds[0]).toMatchObject({
      status: 'rejected',
      rejectionReason: 'El cliente aceptó un cambio',
    });
    expect(detail.body.payments[1].status).toBe('refund_rejected');
    expect(detail.body.flags.hasPendingRefund).toBe(false);
    const rejected = await get('/refunds?status=rejected').expect(200);
    expect(rejected.body.items.map((r: { id: string }) => r.id)).toContain(
      refund.id,
    );
    const late = await decide(refund.id, 'complete', {
      method: 'cash',
    }).expect(409);
    expect(late.body).toMatchObject({
      errorCode: 'invalid_refund_state',
      status: 'rejected',
    });
  });

  it('validación: 400 sin referencia en transferencia, referencia de 65, método desconocido, notas de 501, sin motivo y sin Idempotency-Key', async () => {
    const { refund } = await pendingRefund();
    for (const body of [
      { method: 'transfer' },
      { method: 'transfer', reference: '   ' },
      { method: 'transfer', reference: 'x'.repeat(65) },
      { method: 'card', reference: 'AUT-1' },
      { method: 'cash', notes: 'x'.repeat(501) },
      { method: 'cash', reference: '' },
      {},
    ]) {
      const res = await decide(refund.id, 'complete', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    for (const body of [{}, { reason: '  ' }, { reason: 'x'.repeat(201) }]) {
      const res = await decide(refund.id, 'reject', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    await request(server)
      .post(`/api/v1/refunds/${refund.id}/complete`)
      .set(bearer(managerToken))
      .send({ method: 'cash' })
      .expect(400);
    await decide('no-es-uuid', 'complete', { method: 'cash' }).expect(400);
    // Con efectivo la referencia es opcional.
    const cash = await decide(refund.id, 'complete', { method: 'cash' }).expect(
      200,
    );
    expect(cash.body).toMatchObject({
      completionMethod: 'cash',
      completionReference: null,
    });
  });

  it('permisos: Cajero y Almacenista → 403 en las tres rutas; Gerente → 200', async () => {
    const { refund } = await pendingRefund();
    for (const t of [cashierToken, keeperToken]) {
      const list = await get('/refunds', t).expect(403);
      expect(list.body.errorCode).toBe('permission_denied');
      await decide(refund.id, 'complete', { method: 'cash' }, t).expect(403);
      await decide(refund.id, 'reject', { reason: 'No' }, t).expect(403);
    }
    expect(
      (await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } }))
        .status,
    ).toBe('pending');
    await get('/refunds').expect(200);
    await decide(refund.id, 'reject', { reason: 'No procede' }).expect(200);
  });

  it('aislamiento: el reembolso de otra organización da 404 y no sale en su lista', async () => {
    const { refund } = await pendingRefund();
    const complete = await decide(
      refund.id,
      'complete',
      { method: 'cash' },
      otherToken,
    ).expect(404);
    expect(complete.body.errorCode).toBe('refund_not_found');
    await decide(refund.id, 'reject', { reason: 'No' }, otherToken).expect(404);
    for (const status of ['pending', 'completed', 'rejected']) {
      const list = await get(`/refunds?status=${status}`, otherToken).expect(
        200,
      );
      expect(list.body.items.map((r: { id: string }) => r.id)).not.toContain(
        refund.id,
      );
    }
    await decide('0194f5c0-0000-7000-8000-0000000000ff', 'complete', {
      method: 'cash',
    }).expect(404);
  });

  it('completar o rechazar el reembolso no cambia el corte de la sesión ya cerrada (voided.transfers incluido)', async () => {
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const token = await tokenFor(server, org, cashier);
    const closedSession = (
      await openSession(
        server,
        token,
        (await createCashRegister(prisma, org)).id,
      )
    ).id;
    const refunds: { id: string; paymentId: string }[] = [];
    for (let i = 0; i < 2; i++) {
      const sale = await confirmSale(
        server,
        token,
        saleBody(
          [{ variantId, quantity: '1' }],
          [
            { method: 'card', amount: '40.00', reference: 'AUT-1' },
            { method: 'transfer', amount: '60.00', reference: 'SPEI 1' },
          ],
          '100.00',
        ),
      ).expect(201);
      const paymentId = sale.body.payments[1].id as string;
      await request(server)
        .post(`/api/v1/payments/${paymentId}/verify`)
        .set(bearer(managerToken))
        .set('Idempotency-Key', newKey())
        .expect(200);
      await cancel(sale.body.id as string);
      refunds.push(
        await prisma.refund.findFirstOrThrow({ where: { paymentId } }),
      );
    }
    await request(server)
      .post(`/api/v1/cash-sessions/${closedSession}/close`)
      .set(bearer(token))
      .set('Idempotency-Key', newKey())
      .send({ countedCash: '0.00' })
      .expect(200);
    const report = () => get(`/cash-sessions/${closedSession}/report`);
    const before = await report().expect(200);
    expect(before.body.preliminary).toBe(false);
    expect(before.body.voided.transfers).toEqual({
      count: 2,
      amount: '120.00',
    });
    await decide(refunds[0].id, 'complete', {
      method: 'transfer',
      reference: 'RASTREO 1',
    }).expect(200);
    const afterComplete = await report().expect(200);
    expect(afterComplete.body).toEqual(before.body);
    await decide(refunds[1].id, 'reject', { reason: 'No procede' }).expect(
      200,
    );
    const afterReject = await report().expect(200);
    expect(afterReject.body).toEqual(before.body);
    expect(
      (
        await prisma.payment.findMany({
          where: { id: { in: refunds.map((r) => r.paymentId) } },
          select: { status: true },
        })
      )
        .map((p) => p.status)
        .sort(),
    ).toEqual(['refund_rejected', 'refunded']);
  });

  it('el efectivo de la cancelación sigue saliendo de la caja y nace completado: completarlo → 409', async () => {
    const before = await get(
      `/cash-sessions/${sessionId}/report`,
      cashierToken,
    ).expect(200);
    const sale = await confirmSale(
      server,
      cashierToken,
      saleBody(
        [{ variantId, quantity: '1' }],
        [{ method: 'cash', amount: '100.00' }],
        '100.00',
      ),
    ).expect(201);
    await cancel(sale.body.id as string);
    const movement = await prisma.cashMovement.findFirstOrThrow({
      where: { saleId: sale.body.id as string, type: 'sale_cancellation' },
    });
    expect(movement.amount.toFixed(2)).toBe('-100.00');
    const refund = await prisma.refund.findFirstOrThrow({
      where: { saleId: sale.body.id as string },
    });
    expect(refund.status).toBe('completed');
    const res = await decide(refund.id, 'complete', { method: 'cash' }).expect(
      409,
    );
    expect(res.body).toMatchObject({
      errorCode: 'invalid_refund_state',
      status: 'completed',
    });
    const after = await get(
      `/cash-sessions/${sessionId}/report`,
      cashierToken,
    ).expect(200);
    const refunds = (r: { body: { cash: { cashRefunds: string } } }) =>
      Number(r.body.cash.cashRefunds);
    expect(refunds(after) - refunds(before)).toBe(100);
  });
});
