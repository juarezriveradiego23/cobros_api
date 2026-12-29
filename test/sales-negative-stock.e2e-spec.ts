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
  uniqueSuffix,
  type TestOrganization,
} from './support/fixtures.js';
import {
  createWarehouse,
  expectReconciled,
  newKey,
  onHand,
  stockIn,
} from './support/inventory.js';
import {
  commerceCounts,
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Existencias negativas por ventas del POS (design §12; criterios 14, 15 y
// 16 con N3, N9 y N10 en e2e, RF-53).
describe('Ventas: existencias negativas (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let offOrg: TestOrganization;
  let adminToken: string;
  let offToken: string;
  let warehouseId: string;
  let offWarehouseId: string;
  let pza: string;

  const post = (path: string, t = adminToken) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t = adminToken) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const sell = (
    variantId: string,
    quantity: string,
    total: string,
    t = adminToken,
  ) =>
    confirmSale(
      server,
      t,
      saleBody(
        [{ variantId, quantity }],
        [{ method: 'card', amount: total, reference: 'AUT-1' }],
        total,
      ),
    );
  /** Ajuste creado y aplicado con el código esperado; devuelve la respuesta de aplicar. */
  async function adjust(
    reason: 'initial_stock' | 'correction',
    items: Record<string, unknown>[],
    status: number,
  ) {
    const draft = await post('/inventory/adjustments')
      .send({ warehouseId, reason, items })
      .expect(201);
    return post(`/inventory/adjustments/${draft.body.id}/apply`)
      .set('Idempotency-Key', newKey())
      .expect(status);
  }
  const average = async (variantId: string) =>
    (
      await prisma.inventory.findUniqueOrThrow({
        where: {
          organizationId_variantId_warehouseId: {
            organizationId: org.id,
            variantId,
            warehouseId,
          },
        },
        select: { averageCost: true },
      })
    ).averageCost?.toFixed(4) ?? null;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    offOrg = await createOrganization(prisma);
    await prisma.organization.update({
      where: { id: org.id },
      data: { allowNegativeStock: true },
    });
    for (const o of [org, offOrg]) {
      await createPaymentMethods(prisma, o);
    }
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const offAdmin = await createUser(prisma, {
      organization: offOrg,
      roles: ['admin'],
    });
    adminToken = await tokenFor(server, org, admin);
    offToken = await tokenFor(server, offOrg, offAdmin);
    const register = await createCashRegister(prisma, org);
    warehouseId = register.warehouseId;
    await openSession(server, adminToken, register.id);
    const offRegister = await createCashRegister(prisma, offOrg);
    offWarehouseId = offRegister.warehouseId;
    await openSession(server, offToken, offRegister.id);
    pza = await unitId(prisma, org.id, 'pza');
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await expectReconciled(prisma, offOrg.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('criterio 14 (N1, N4): vender 2 sin existencia → −2 sin costo; existencia inicial 5 a 12 → 3 a 12.0000', async () => {
    const v = await createSellable(server, adminToken, pza, { price: '10.00' });
    const res = await sell(v.id, '2', '20.00').expect(201);
    expect(res.body.lines[0].stockWarning).toBe(true);
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('-2.000');
    const [movement] = await prisma.inventoryMovement.findMany({
      where: { saleId: res.body.id },
    });
    expect(movement.unitCost).toBeNull();
    expect(movement.onHandAfter.toFixed(0)).toBe('-2');
    expect(res.body.lines[0].unitCost).toBeNull();
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'sales.completed', entityId: res.body.id },
    });
    expect(audit.metadata).toMatchObject({ negativeStockLines: [1] });

    const negative = await get(
      `/inventory/stock?negative=true&warehouseId=${warehouseId}`,
    ).expect(200);
    const row = negative.body.items.find(
      (r: { variant: { id: string } }) => r.variant.id === v.id,
    );
    expect(row).toMatchObject({ onHand: '-2', isNegative: true });

    // RF-53: existencia inicial admitida tras solo ventas.
    const initial = await adjust(
      'initial_stock',
      [{ variantId: v.id, quantity: '5', unitCost: '12.0000' }],
      200,
    );
    expect(initial.body.movements[0]).toMatchObject({ type: 'initial_stock' });
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('3.000');
    expect(await average(v.id)).toBe('12.0000');
    const after = await get(
      `/inventory/stock?negative=true&warehouseId=${warehouseId}`,
    ).expect(200);
    expect(
      after.body.items.map((r: { variant: { id: string } }) => r.variant.id),
    ).not.toContain(v.id);
  });

  it('N2 y N3: 10 a 12 → venta 12 (−2 a 12.0000) → entrada 5 a 15 → 3 a 15.0000', async () => {
    const v = await createSellable(server, adminToken, pza, { price: '10.00' });
    await stockIn(server, adminToken, warehouseId, [
      { variantId: v.id, quantity: '10', unitCost: '12.0000' },
    ]);
    const sale = await sell(v.id, '12', '120.00').expect(201);
    const [movement] = await prisma.inventoryMovement.findMany({
      where: { saleId: sale.body.id },
    });
    expect(movement.unitCost?.toFixed(4)).toBe('12.0000');
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('-2.000');
    expect(await average(v.id)).toBe('12.0000');
    const item = await prisma.saleItem.findFirstOrThrow({
      where: { saleId: sale.body.id },
    });
    expect(item.unitCost?.toFixed(4)).toBe('12.0000');
    await adjust(
      'correction',
      [
        {
          variantId: v.id,
          quantity: '5',
          direction: 'inbound',
          unitCost: '15.0000',
        },
      ],
      200,
    );
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('3.000');
    expect(await average(v.id)).toBe('15.0000');
  });

  it('RF-53: con un ajuste previo, la existencia inicial sigue dando 409 initial_stock_exists', async () => {
    const v = await createSellable(server, adminToken, pza, { price: '10.00' });
    await stockIn(server, adminToken, warehouseId, [
      { variantId: v.id, quantity: '1', unitCost: '5.0000' },
    ]);
    await sell(v.id, '3', '30.00').expect(201);
    const res = await adjust(
      'initial_stock',
      [{ variantId: v.id, quantity: '5', unitCost: '12.0000' }],
      409,
    );
    expect(res.body.errorCode).toBe('initial_stock_exists');
  });

  it('N8: ajuste de salida y envío de transferencia sobre un saldo negativo → 409 insufficient_stock', async () => {
    const v = await createSellable(server, adminToken, pza, { price: '10.00' });
    await sell(v.id, '2', '20.00').expect(201);
    const out = await adjust(
      'correction',
      [{ variantId: v.id, quantity: '1', direction: 'outbound' }],
      409,
    );
    expect(out.body).toMatchObject({
      errorCode: 'insufficient_stock',
      available: '-2',
    });
    const destination = await createWarehouse(
      server,
      adminToken,
      org.branchId,
      `d-${uniqueSuffix()}`,
    );
    const transfer = await post('/inventory/transfers')
      .send({
        sourceWarehouseId: warehouseId,
        destinationWarehouseId: destination.id,
        items: [{ variantId: v.id, quantity: '1' }],
      })
      .expect(201);
    const sent = await post(`/inventory/transfers/${transfer.body.id}/send`)
      .set('Idempotency-Key', newKey())
      .expect(409);
    expect(sent.body.errorCode).toBe('insufficient_stock');
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('-2.000');
  });

  const cancel = (saleId: string) =>
    post(`/sales/${saleId}/cancel`)
      .set('Idempotency-Key', newKey())
      .send({ reason: 'Devolución' })
      .expect(200);
  const cancellationCost = async (saleId: string) =>
    (
      await prisma.inventoryMovement.findFirstOrThrow({
        where: { saleId, type: 'sale_cancellation' },
      })
    ).unitCost?.toFixed(4) ?? null;

  it('N9: 8 a 12.0000 + cancelación de una venta de 2 a 12.0000 → 10 a 12.0000', async () => {
    const v = await createSellable(server, adminToken, pza, { price: '10.00' });
    await stockIn(server, adminToken, warehouseId, [
      { variantId: v.id, quantity: '10', unitCost: '12.0000' },
    ]);
    const sale = await sell(v.id, '2', '20.00').expect(201);
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('8.000');
    await cancel(sale.body.id);
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('10.000');
    expect(await average(v.id)).toBe('12.0000');
    expect(await cancellationCost(sale.body.id)).toBe('12.0000');
  });

  it('N10: 3 a 15.0000 + cancelación de la venta N1 ya resuelta a 15.0000 → 5, entra a 15.0000, promedio 15.0000', async () => {
    const v = await createSellable(server, adminToken, pza, { price: '10.00' });
    const sale = await sell(v.id, '2', '20.00').expect(201);
    await adjust(
      'correction',
      [
        {
          variantId: v.id,
          quantity: '5',
          direction: 'inbound',
          unitCost: '15.0000',
        },
      ],
      200,
    );
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('3.000');
    await cancel(sale.body.id);
    expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('5.000');
    expect(await average(v.id)).toBe('15.0000');
    // La entrada de 5 resolvió las 2 vendidas: la cancelación entra a su costo resuelto.
    expect(await cancellationCost(sale.body.id)).toBe('15.0000');
  });

  it('criterio 15: con allow_negative_stock apagado → 409 insufficient_stock con la partida y nada guardado', async () => {
    const offPza = await unitId(prisma, offOrg.id, 'pza');
    const a = await createSellable(server, offToken, offPza, {
      price: '10.00',
    });
    const b = await createSellable(server, offToken, offPza, { price: '5.00' });
    await stockIn(server, offToken, offWarehouseId, [
      { variantId: a.id, quantity: '5', unitCost: '1.0000' },
      { variantId: b.id, quantity: '1', unitCost: '1.0000' },
    ]);
    const settings = await get('/pos/settings', offToken).expect(200);
    expect(settings.body.allowNegativeStock).toBe(false);
    const before = await commerceCounts(prisma, offOrg.id);
    const res = await confirmSale(
      server,
      offToken,
      saleBody(
        [
          { variantId: a.id, quantity: '2' },
          { variantId: b.id, quantity: '2' },
        ],
        [{ method: 'cash', amount: '30.00' }],
        '30.00',
      ),
    ).expect(409);
    expect(res.body).toMatchObject({
      errorCode: 'insufficient_stock',
      line: 2,
      sku: b.sku,
      available: '1',
    });
    expect(await commerceCounts(prisma, offOrg.id)).toEqual(before);
    expect(await onHand(prisma, offOrg.id, b.id, offWarehouseId)).toBe('1.000');
    // Con existencia suficiente se vende.
    await confirmSale(
      server,
      offToken,
      saleBody(
        [{ variantId: b.id, quantity: '1' }],
        [{ method: 'cash', amount: '5.00' }],
        '5.00',
      ),
    ).expect(201);
    expect(await onHand(prisma, offOrg.id, b.id, offWarehouseId)).toBe('0.000');
  });
});
