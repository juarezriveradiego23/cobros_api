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
import { expectReconciled, newKey } from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Verificar y rechazar transferencias (design §6.3, §9.2; criterio 12).
describe('Pagos: verificar y rechazar transferencias (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let managerToken: string;
  let cashierToken: string;
  let otherToken: string;
  let manager: TestUser;
  let variantId: string;

  const decide = (
    paymentId: string,
    action: 'verify' | 'reject',
    body: Record<string, unknown> = {},
    t = managerToken,
    key = newKey(),
  ) =>
    request(server)
      .post(`/api/v1/payments/${paymentId}/${action}`)
      .set(bearer(t))
      .set('Idempotency-Key', key)
      .send(body);
  /** Venta de 100.00: tarjeta 40 + transferencia 60; devuelve la venta y el id del pago por transferencia. */
  async function transferSale() {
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
    return {
      sale: res.body as { id: string; folio: string },
      cardId: res.body.payments[0].id as string,
      transferId: res.body.payments[1].id as string,
    };
  }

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
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    manager = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    const adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    cashierToken = await tokenFor(server, org, cashier);
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
    await openSession(
      server,
      cashierToken,
      (await createCashRegister(prisma, org)).id,
    );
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

  it('verificar: verified, evento, auditoría con la referencia enmascarada; verificar otra vez → 409', async () => {
    const { sale, transferId } = await transferSale();
    const key = newKey();
    const res = await decide(
      transferId,
      'verify',
      {},
      managerToken,
      key,
    ).expect(200);
    expect(res.body).toMatchObject({
      id: transferId,
      saleId: sale.id,
      folio: sale.folio,
      line: 2,
      method: 'transfer',
      methodName: 'Transferencia',
      amount: '60.00',
      reference: 'SPEI 0987654321',
      status: 'verified',
      statusChangedAt: expect.any(String),
    });
    const replay = await decide(
      transferId,
      'verify',
      {},
      managerToken,
      key,
    ).expect(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(res.body);
    const reused = await decide(
      transferId,
      'reject',
      { reason: 'x' },
      managerToken,
      key,
    ).expect(409);
    expect(reused.body.errorCode).toBe('idempotency_key_reused');
    const again = await decide(transferId, 'verify').expect(409);
    expect(again.body).toMatchObject({
      errorCode: 'invalid_payment_state',
      status: 'verified',
    });
    const events = await prisma.paymentTransaction.findMany({
      where: { paymentId: transferId },
      orderBy: { createdAt: 'asc' },
    });
    expect(events.map((e) => [e.type, e.statusAfter])).toEqual([
      ['captured', 'pending_verification'],
      ['verified', 'verified'],
    ]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'payments.verified', entityId: transferId },
    });
    expect(audit.actorUserId).toBe(manager.id);
    expect(audit.metadata).toMatchObject({
      saleId: sale.id,
      folio: sale.folio,
      amount: '60.00',
      reference: '•••4321',
      reason: null,
    });
    const detail = await request(server)
      .get(`/api/v1/sales/${sale.id}`)
      .set(bearer(managerToken))
      .expect(200);
    expect(detail.body.flags).toEqual({
      hasRejectedPayment: false,
      hasPendingTransfer: false,
      hasPendingRefund: false,
    });
  });

  it('rechazar con motivo: rejected, la venta sigue completed con la bandera, balanceDue y el filtro', async () => {
    const { sale, transferId } = await transferSale();
    const noReason = await decide(transferId, 'reject', {}).expect(400);
    expect(noReason.body.errorCode).toBe('validation_failed');
    await decide(transferId, 'reject', { reason: '  ' }).expect(400);
    const res = await decide(transferId, 'reject', {
      reason: ' No llegó el depósito ',
    }).expect(200);
    expect(res.body.status).toBe('rejected');
    const detail = await request(server)
      .get(`/api/v1/sales/${sale.id}`)
      .set(bearer(managerToken))
      .expect(200);
    expect(detail.body).toMatchObject({
      status: 'completed',
      balanceDue: '60.00',
      flags: { hasRejectedPayment: true, hasPendingTransfer: false },
    });
    const list = await request(server)
      .get('/api/v1/sales?hasRejectedPayment=true')
      .set(bearer(managerToken))
      .expect(200);
    expect(list.body.items.map((r: { id: string }) => r.id)).toEqual([sale.id]);
    const event = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: transferId, type: 'rejected' },
    });
    expect(event.reason).toBe('No llegó el depósito');
    expect(await countAudit(prisma, 'payments.rejected', transferId)).toBe(1);
    const verify = await decide(transferId, 'verify').expect(409);
    expect(verify.body).toMatchObject({
      errorCode: 'invalid_payment_state',
      status: 'rejected',
    });
  });

  it('tarjeta → 409 invalid_payment_state; cajero → 403; otra organización → 404; id inválido → 400', async () => {
    const { cardId, transferId } = await transferSale();
    const card = await decide(cardId, 'verify').expect(409);
    expect(card.body).toMatchObject({
      errorCode: 'invalid_payment_state',
      status: 'completed',
    });
    const denied = await decide(transferId, 'verify', {}, cashierToken).expect(
      403,
    );
    expect(denied.body.errorCode).toBe('permission_denied');
    const foreign = await decide(transferId, 'verify', {}, otherToken).expect(
      404,
    );
    expect(foreign.body.errorCode).toBe('payment_not_found');
    await decide('x', 'verify').expect(400);
    await request(server)
      .post(`/api/v1/payments/${transferId}/verify`)
      .set(bearer(managerToken))
      .expect(400);
    const status = await prisma.payment.findUniqueOrThrow({
      where: { id: transferId },
    });
    expect(status.status).toBe('pending_verification');
  });

  it('verificar y rechazar a la vez la misma transferencia: una gana y la otra recibe 409', async () => {
    const { transferId } = await transferSale();
    const results = await Promise.all([
      decide(transferId, 'verify'),
      decide(transferId, 'reject', { reason: 'Duplicado' }),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(results.find((r) => r.status === 409)!.body.errorCode).toBe(
      'invalid_payment_state',
    );
  });
});
