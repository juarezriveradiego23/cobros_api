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
import { expectReconciled, newKey } from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

interface Row {
  id: string;
  folio: string;
  payments: { id: string; method: string }[];
}

// Listados de ventas y de transferencias por verificar (design §5.4.1, §18.2).
describe('Ventas: listados (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let managerToken: string;
  let aToken: string;
  let bToken: string;
  let cashierA: TestUser;
  let registerA: string;
  let registerB: string;
  let sessionA: string;
  let s1: Row;
  let s2: Row;
  let s3: Row;
  let variantId: string;

  const get = (path: string, t = managerToken) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const ids = async (query: string, t = managerToken) =>
    (await get(`/sales?${query}`, t).expect(200)).body.items.map(
      (r: Row) => r.id,
    );

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    await prisma.organization.update({
      where: { id: org.id },
      data: { allowNegativeStock: true },
    });
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const manager = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    cashierA = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const cashierB = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    aToken = await tokenFor(server, org, cashierA);
    bToken = await tokenFor(server, org, cashierB);
    registerA = (await createCashRegister(prisma, org)).id;
    registerB = (await createCashRegister(prisma, org)).id;
    sessionA = (await openSession(server, aToken, registerA)).id;
    await openSession(server, bToken, registerB);
    const pza = await unitId(prisma, org.id, 'pza');
    const v = await createSellable(server, adminToken, pza, {
      price: '100.00',
    });
    variantId = v.id;
    const items = [{ variantId: v.id, quantity: '1' }];
    s1 = (
      await confirmSale(
        server,
        aToken,
        saleBody(items, [{ method: 'cash', amount: '100.00' }], '100.00'),
      ).expect(201)
    ).body;
    s2 = (
      await confirmSale(
        server,
        aToken,
        saleBody(
          items,
          [
            { method: 'card', amount: '40.00', reference: 'AUT-1' },
            { method: 'transfer', amount: '60.00', reference: 'SPEI-1' },
          ],
          '100.00',
        ),
      ).expect(201)
    ).body;
    s3 = (
      await confirmSale(
        server,
        bToken,
        saleBody(
          items,
          [{ method: 'card', amount: '100.00', reference: 'AUT-2' }],
          '100.00',
        ),
      ).expect(201)
    ).body;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('fila de §5.5 en orden created_at desc, id desc, con paginación', async () => {
    const res = await get('/sales').expect(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 3 });
    expect(res.body.items.map((r: Row) => r.id)).toEqual([s3.id, s2.id, s1.id]);
    expect(res.body.items[1]).toEqual({
      id: s2.id,
      folio: s2.folio,
      createdAt: expect.any(String),
      cashRegister: { id: registerA, name: 'Caja de prueba' },
      cashier: { id: cashierA.id, username: cashierA.username },
      total: '100.00',
      status: 'completed',
      paymentMethods: ['card', 'transfer'],
      flags: {
        hasRejectedPayment: false,
        hasPendingTransfer: true,
        hasPendingRefund: false,
      },
    });
    const page = await get('/sales?pageSize=2&page=2').expect(200);
    expect(page.body.items.map((r: Row) => r.id)).toEqual([s1.id]);
    expect(page.body.total).toBe(3);
  });

  it('cada filtro', async () => {
    expect(await ids(`cashRegisterId=${registerB}`)).toEqual([s3.id]);
    expect(await ids(`cashSessionId=${sessionA}`)).toEqual([s2.id, s1.id]);
    expect(await ids('status=completed')).toEqual([s3.id, s2.id, s1.id]);
    expect(await ids('status=cancelled')).toEqual([]);
    expect(await ids('paymentMethod=transfer')).toEqual([s2.id]);
    expect(await ids('paymentMethod=cash')).toEqual([s1.id]);
    expect(await ids('paymentMethod=card')).toEqual([s3.id, s2.id]);
    expect(await ids('hasPendingTransfer=true')).toEqual([s2.id]);
    expect(await ids('hasPendingTransfer=false')).toEqual([s3.id, s1.id]);
    expect(await ids('hasRejectedPayment=true')).toEqual([]);
    expect(await ids('hasRejectedPayment=false')).toEqual([
      s3.id,
      s2.id,
      s1.id,
    ]);
    expect(await ids(`folio=${s1.folio.toLowerCase()}`)).toEqual([s1.id]);
    expect(await ids('folio=%20matriz-%20')).toEqual([s3.id, s2.id, s1.id]);
    expect(await ids('folio=matriz-')).toEqual([s3.id, s2.id, s1.id]);
    expect(await ids('folio=MATRIZ_')).toEqual([]);
    const created = (
      await prisma.sale.findUniqueOrThrow({ where: { id: s2.id } })
    ).createdAt;
    expect(await ids(`from=${created.toISOString()}`)).toEqual([s3.id, s2.id]);
    expect(await ids(`to=${created.toISOString()}`)).toEqual([s2.id, s1.id]);
    expect(await ids('from=2099-01-01T00:00:00Z')).toEqual([]);
  });

  it('filtros combinados', async () => {
    expect(await ids(`cashSessionId=${sessionA}&paymentMethod=cash`)).toEqual([
      s1.id,
    ]);
    expect(
      await ids(`cashRegisterId=${registerA}&hasPendingTransfer=false`),
    ).toEqual([s1.id]);
    expect(
      await ids(`paymentMethod=card&hasPendingTransfer=true&status=completed`),
    ).toEqual([s2.id]);
  });

  it('sin sales.read_all el cajero solo ve las suyas (listado y detalle)', async () => {
    expect(await ids('', aToken)).toEqual([s2.id, s1.id]);
    expect(await ids(`cashRegisterId=${registerB}`, aToken)).toEqual([]);
    const res = await get(`/sales/${s3.id}`, aToken).expect(404);
    expect(res.body.errorCode).toBe('sale_not_found');
    await get(`/sales/${s3.id}`, managerToken).expect(200);
  });

  it('parámetros inválidos → 400', async () => {
    for (const query of [
      'hasRejectedPayment=x',
      'hasPendingTransfer=1',
      'status=open',
      'paymentMethod=bitcoin',
      'cashRegisterId=x',
      'cashSessionId=x',
      'from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z',
      'from=2026-12-01',
      `folio=${'A'.repeat(41)}`,
      'pageSize=101',
    ]) {
      const res = await get(`/sales?${query}`).expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    }
  });
  describe('GET /payments/pending-transfers y banderas tras verificar, rechazar y cancelar', () => {
    const transferOf = (sale: Row) =>
      sale.payments.find((p) => p.method === 'transfer')!.id;
    const pendingIds = async (query = '', t = managerToken) =>
      (
        await get(`/payments/pending-transfers?${query}`, t).expect(200)
      ).body.items.map((r: { id: string }) => r.id);
    const transferSale = async (t: string) =>
      (
        await confirmSale(
          server,
          t,
          saleBody(
            [{ variantId, quantity: '1' }],
            [
              {
                method: 'transfer',
                amount: '100.00',
                reference: 'SPEI-REF-001',
              },
            ],
            '100.00',
          ),
        ).expect(201)
      ).body as Row;
    const command = (path: string, body: Record<string, unknown> = {}) =>
      request(server)
        .post(`/api/v1${path}`)
        .set(bearer(managerToken))
        .set('Idempotency-Key', newKey())
        .send(body);

    it('solo pendientes, las más viejas primero, con filtros de sucursal, caja y fechas', async () => {
      const s4 = await transferSale(bToken);
      const res = await get('/payments/pending-transfers').expect(200);
      expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 2 });
      expect(res.body.items.map((r: { id: string }) => r.id)).toEqual([
        transferOf(s2),
        transferOf(s4),
      ]);
      expect(res.body.items[0]).toEqual({
        id: transferOf(s2),
        saleId: s2.id,
        folio: s2.folio,
        createdAt: expect.any(String),
        branch: { id: org.branchId, name: expect.any(String) },
        cashRegister: { id: registerA, name: 'Caja de prueba' },
        cashier: { id: cashierA.id, username: cashierA.username },
        amount: '60.00',
        reference: 'SPEI-1',
      });
      expect(await pendingIds(`branchId=${org.branchId}`)).toEqual([
        transferOf(s2),
        transferOf(s4),
      ]);
      expect(await pendingIds(`branchId=${newKey()}`)).toEqual([]);
      expect(await pendingIds(`cashRegisterId=${registerB}`)).toEqual([
        transferOf(s4),
      ]);
      const created = (
        await prisma.payment.findUniqueOrThrow({
          where: { id: transferOf(s4) },
        })
      ).createdAt;
      expect(await pendingIds(`from=${created.toISOString()}`)).toEqual([
        transferOf(s4),
      ]);
      expect(
        await pendingIds(`to=${new Date(created.getTime() - 1).toISOString()}`),
      ).toEqual([transferOf(s2)]);
      expect(await pendingIds('pageSize=1&page=2')).toEqual([transferOf(s4)]);
      const denied = await get('/payments/pending-transfers', aToken).expect(
        403,
      );
      expect(denied.body.errorCode).toBe('permission_denied');
      for (const query of [
        'branchId=x',
        'cashRegisterId=x',
        'from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z',
      ]) {
        await get(`/payments/pending-transfers?${query}`).expect(400);
      }
    });

    it('rechazada: sale de pendientes y entra en hasRejectedPayment; cancelada: status=cancelled y su transferencia ya no está pendiente', async () => {
      const rejected = await transferSale(aToken);
      await command(`/payments/${transferOf(rejected)}/reject`, {
        reason: 'No llegó',
      }).expect(200);
      expect(await ids('hasRejectedPayment=true')).toEqual([rejected.id]);
      expect(await ids('hasRejectedPayment=false')).not.toContain(rejected.id);
      expect(await pendingIds()).not.toContain(transferOf(rejected));

      const cancelled = await transferSale(aToken);
      expect(await pendingIds()).toContain(transferOf(cancelled));
      await command(`/sales/${cancelled.id}/cancel`, {
        reason: 'Devolución',
      }).expect(200);
      expect(await ids('status=cancelled')).toEqual([cancelled.id]);
      expect(await ids('status=completed')).not.toContain(cancelled.id);
      expect(await pendingIds()).not.toContain(transferOf(cancelled));
      expect(
        await ids(`hasPendingTransfer=true&cashSessionId=${sessionA}`),
      ).toEqual([s2.id]);
    });
  });
});
