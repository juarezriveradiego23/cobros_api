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
  createSupplier,
  orderBody,
  principalWarehouse,
  receiveDirect,
  receiveOrder,
} from './support/purchases.js';
import { createSellable } from './support/sales.js';

// Criterio 5 (AC-014): aislamiento por organización (design de compras §11).
describe('Compras: aislamiento entre organizaciones (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let orgA: TestOrganization;
  let orgB: TestOrganization;
  let tokenA: string;
  let tokenB: string;
  let adminA: string;
  let adminB: string;
  let warehouseA: string;
  let warehouseB: string;
  let supplierA: string;
  let supplierB: string;
  let variantA: string;
  let variantB: string;
  let orderA: { id: string; folio: string; itemId: string };
  let receiptFolioA: string;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string) =>
    request(server)[method](`/api/v1${path}`).set(bearer(token));

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    orgA = await createOrganization(prisma);
    orgB = await createOrganization(prisma);
    const [admA, manA, admB, manB] = await Promise.all([
      createUser(prisma, { organization: orgA, roles: ['admin'] }),
      createUser(prisma, { organization: orgA, roles: ['manager'] }),
      createUser(prisma, { organization: orgB, roles: ['admin'] }),
      createUser(prisma, { organization: orgB, roles: ['manager'] }),
    ]);
    adminA = await tokenFor(server, orgA, admA);
    tokenA = await tokenFor(server, orgA, manA);
    adminB = await tokenFor(server, orgB, admB);
    tokenB = await tokenFor(server, orgB, manB);
    warehouseA = await principalWarehouse(prisma, orgA.id);
    warehouseB = await principalWarehouse(prisma, orgB.id);
    supplierA = (await createSupplier(server, tokenA)).id;
    supplierB = (await createSupplier(server, tokenB)).id;
    variantA = (await createSellable(server, adminA, await unitId(prisma, orgA.id, 'pza'))).id;
    variantB = (await createSellable(server, adminB, await unitId(prisma, orgB.id, 'pza'))).id;
    const order = await createAuthorizedOrder(
      server,
      tokenA,
      orderBody(supplierA, warehouseA, [
        { variantId: variantA, quantity: '10', unitCost: '3.0000' },
      ]),
    );
    orderA = { id: order.id, folio: order.folio, itemId: order.items[0].id };
    const received = await receiveOrder(server, tokenA, order.id, [[orderA.itemId, '2']]).expect(200);
    receiptFolioA = received.body.receiptFolio;
    // Datos propios de B para que sus listados y su kardex tengan algo.
    const orderB = await createAuthorizedOrder(
      server,
      tokenB,
      orderBody(supplierB, warehouseB, [
        { variantId: variantB, quantity: '4', unitCost: '1.0000' },
      ]),
    );
    await receiveOrder(server, tokenB, orderB.id, [[orderB.items[0].id, '4']]).expect(200);
  });

  afterAll(async () => {
    await expectReconciled(prisma, orgA.id);
    await expectReconciled(prisma, orgB.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('404 en el detalle, edición, autorizar, recibir, cerrar y cancelar de una orden ajena', async () => {
    const id = orderA.id;
    const responses = [
      await call('get', `/purchase-orders/${id}`, tokenB),
      await call('put', `/purchase-orders/${id}`, tokenB).send(
        orderBody(supplierB, warehouseB, [{ variantId: variantB, quantity: '1', unitCost: '1.0000' }]),
      ),
      await call('post', `/purchase-orders/${id}/authorize`, tokenB)
        .set('Idempotency-Key', newKey())
        .send({ version: 1 }),
      await receiveOrder(server, tokenB, id, [[orderA.itemId, '1']]),
      await call('post', `/purchase-orders/${id}/close`, tokenB)
        .set('Idempotency-Key', newKey())
        .send({ reason: 'Ajena' }),
      await call('post', `/purchase-orders/${id}/cancel`, tokenB)
        .set('Idempotency-Key', newKey())
        .send({ reason: 'Ajena' }),
    ];
    for (const res of responses) {
      expect([res.status, res.body.errorCode]).toEqual([404, 'purchase_order_not_found']);
    }
    const unchanged = await call('get', `/purchase-orders/${id}`, tokenA).expect(200);
    expect(unchanged.body).toMatchObject({
      status: 'partially_received',
      items: [{ receivedQuantity: '2' }],
    });
  });

  it('404 en el detalle, edición, desactivación y reactivación de un proveedor ajeno', async () => {
    const responses = [
      await call('get', `/suppliers/${supplierA}`, tokenB),
      await call('put', `/suppliers/${supplierA}`, tokenB).send({ legalName: 'Ajeno' }),
      await call('post', `/suppliers/${supplierA}/deactivate`, tokenB),
      await call('post', `/suppliers/${supplierA}/reactivate`, tokenB),
    ];
    for (const res of responses) {
      expect([res.status, res.body.errorCode]).toEqual([404, 'supplier_not_found']);
    }
  });

  it('los listados de B no contienen ids ni folios de A', async () => {
    const orders = await call('get', '/purchase-orders?pageSize=100', tokenB).expect(200);
    const suppliers = await call('get', '/suppliers?pageSize=100&status=all', tokenB).expect(200);
    expect(orders.body.total).toBeGreaterThan(0);
    expect(suppliers.body.total).toBeGreaterThan(0);
    const text = JSON.stringify([orders.body, suppliers.body]);
    for (const value of [orderA.id, supplierA]) {
      expect(text).not.toContain(value);
    }
    // Los folios de matriz se repiten entre organizaciones: se comparan los ids.
    expect(orders.body.items.map((i: { id: string }) => i.id)).not.toContain(orderA.id);
    const byFolio = await call('get', `/purchase-orders?folio=${orderA.folio}`, tokenB).expect(200);
    expect(byFolio.body.items.map((i: { id: string }) => i.id)).not.toContain(orderA.id);
    const byForeignSupplier = await call('get', `/purchase-orders?supplierId=${supplierA}`, tokenB).expect(200);
    expect(byForeignSupplier.body.total).toBe(0);
  });

  it('usar en un cuerpo un proveedor, almacén o variante de A → 400', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [orderBody(supplierA, warehouseB, [{ variantId: variantB, quantity: '1', unitCost: '1.0000' }]), 'invalid_supplier'],
      [orderBody(supplierB, warehouseA, [{ variantId: variantB, quantity: '1', unitCost: '1.0000' }]), 'invalid_warehouse'],
      [orderBody(supplierB, warehouseB, [{ variantId: variantA, quantity: '1', unitCost: '1.0000' }]), 'invalid_variant'],
    ];
    for (const [body, errorCode] of cases) {
      const draft = await call('post', '/purchase-orders', tokenB).send(body);
      expect([draft.status, draft.body.errorCode]).toEqual([400, errorCode]);
      const direct = await receiveDirect(server, tokenB, body);
      expect([direct.status, direct.body.errorCode]).toEqual([400, errorCode]);
    }
    // Una partida de A en la recepción de una orden de B.
    const orderB = await createAuthorizedOrder(
      server,
      tokenB,
      orderBody(supplierB, warehouseB, [{ variantId: variantB, quantity: '2', unitCost: '1.0000' }]),
    );
    const foreignItem = await receiveOrder(server, tokenB, orderB.id, [[orderA.itemId, '1']]);
    expect([foreignItem.status, foreignItem.body.errorCode]).toEqual([400, 'invalid_purchase_item']);
  });

  it('el kardex de B no muestra recepciones de A', async () => {
    const foreign = await call(
      'get',
      `/inventory/variants/${variantA}/warehouses/${warehouseA}/kardex`,
      tokenB,
    );
    expect(foreign.status).toBe(404);
    expect(JSON.stringify(foreign.body)).not.toContain(receiptFolioA);
    const own = await call(
      'get',
      `/inventory/variants/${variantB}/warehouses/${warehouseB}/kardex`,
      tokenB,
    ).expect(200);
    const documents = own.body.items.map(
      (i: { document: { type: string; purchaseOrder?: { id: string } } | null }) => i.document,
    );
    expect(documents).toHaveLength(1);
    expect(documents[0].type).toBe('purchase_receipt');
    expect(documents[0].purchaseOrder.id).not.toBe(orderA.id);
  });
});
