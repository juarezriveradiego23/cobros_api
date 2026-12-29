import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { TransferDetail } from '../src/modules/inventory/inventory.types.js';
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
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Costo de lo vendido sin existencia (inventario.md): las entradas con costo
// del documento resuelven, FIFO, las salidas de venta sin costo; las demás
// siguen pendientes. Ejemplos A–F de docs/04-business-rules/inventario.md.
describe('Inventario: resolución del costo de lo vendido sin existencia (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let warehouseId: string;
  let pza: string;

  const post = (path: string, t = adminToken) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));

  /** Venta del POS (tarjeta, precio 10.00) que debe responder 201; devuelve su id. */
  async function sell(variantId: string, quantity: string): Promise<string> {
    const total = (Number(quantity) * 10).toFixed(2);
    const res = await confirmSale(
      server,
      adminToken,
      saleBody(
        [{ variantId, quantity }],
        [{ method: 'card', amount: total, reference: 'AUT-1' }],
        total,
      ),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }

  async function cancel(saleId: string): Promise<void> {
    const res = await post(`/sales/${saleId}/cancel`)
      .set('Idempotency-Key', newKey())
      .send({ reason: 'Prueba de costo' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  /** Borrador de ajuste `correction` de entrada; devuelve su id. */
  async function inboundDraft(
    variantId: string,
    quantity: string,
    unitCost?: string,
  ): Promise<string> {
    const res = await post('/inventory/adjustments').send({
      warehouseId,
      reason: 'correction',
      items: [
        {
          variantId,
          quantity,
          direction: 'inbound',
          ...(unitCost === undefined ? {} : { unitCost }),
        },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }

  const apply = (id: string) =>
    post(`/inventory/adjustments/${id}/apply`).set('Idempotency-Key', newKey());

  async function inbound(
    variantId: string,
    quantity: string,
    unitCost?: string,
  ): Promise<void> {
    const res = await apply(await inboundDraft(variantId, quantity, unitCost));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  /** Tramos de la salida de una venta: [cantidad, costo, importe, tipo de la entrada]. */
  async function resolutionsOf(saleId: string): Promise<string[][]> {
    const rows = await prisma.inventoryCostResolution.findMany({
      where: { organizationId: org.id, outbound: { saleId } },
      include: { inbound: { select: { type: true, sequence: true } } },
      orderBy: { inbound: { sequence: 'asc' } },
    });
    return rows.map((r) => [
      r.quantity.toFixed(3),
      r.unitCost.toFixed(4),
      r.amount.toFixed(2),
      r.inbound.type,
    ]);
  }

  async function balance(variantId: string, warehouse = warehouseId) {
    const row = await prisma.inventory.findUniqueOrThrow({
      where: {
        organizationId_variantId_warehouseId: {
          organizationId: org.id,
          variantId,
          warehouseId: warehouse,
        },
      },
    });
    return [row.onHand.toFixed(3), row.averageCost?.toFixed(4) ?? null];
  }

  async function saleMovement(saleId: string) {
    return prisma.inventoryMovement.findFirstOrThrow({
      where: { organizationId: org.id, saleId, type: 'sale' },
    });
  }

  const sellable = () =>
    createSellable(server, adminToken, pza, { price: '10.00' });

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
    adminToken = await tokenFor(server, org, admin);
    const register = await createCashRegister(prisma, org);
    warehouseId = register.warehouseId;
    await openSession(server, adminToken, register.id);
    pza = await unitId(prisma, org.id, 'pza');
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  afterEach(async () => {
    await expectReconciled(prisma, org.id);
  });

  it('A: venta 3 → existencia inicial 10 a 12 → las 3 quedan a 12.0000; saldo 7 a 12.0000 (84.00)', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '3');
    expect((await saleMovement(saleId)).unitCost).toBeNull();
    await stockIn(server, adminToken, warehouseId, [
      { variantId: v.id, quantity: '10', unitCost: '12.0000' },
    ]);
    expect(await resolutionsOf(saleId)).toEqual([
      ['3.000', '12.0000', '36.00', 'initial_stock'],
    ]);
    expect(await balance(v.id)).toEqual(['7.000', '12.0000']);
    // El libro no cambió: la salida sigue sin costo.
    expect((await saleMovement(saleId)).unitCost).toBeNull();
  });

  it('B: venta 5 → entrada 2 a 10 → entrada 6 a 12: 20.00 + 36.00; saldo 3 a 12.0000', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '5');
    await inbound(v.id, '2', '10.0000');
    expect(await resolutionsOf(saleId)).toEqual([
      ['2.000', '10.0000', '20.00', 'adjustment_in'],
    ]);
    expect(await balance(v.id)).toEqual(['-3.000', '10.0000']);
    await inbound(v.id, '6', '12.0000');
    expect(await resolutionsOf(saleId)).toEqual([
      ['2.000', '10.0000', '20.00', 'adjustment_in'],
      ['3.000', '12.0000', '36.00', 'adjustment_in'],
    ]);
    expect(await balance(v.id)).toEqual(['3.000', '12.0000']);
  });

  it('C: la entrada sin costo (al promedio) no resuelve: pendiente 3, saldo 1 a 10.0000', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '5');
    await inbound(v.id, '2', '10.0000');
    await inbound(v.id, '4');
    expect(await resolutionsOf(saleId)).toEqual([
      ['2.000', '10.0000', '20.00', 'adjustment_in'],
    ]);
    expect(await balance(v.id)).toEqual(['1.000', '10.0000']);
  });

  it('sin entrada nunca: la venta queda pendiente, sin tramos', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '2');
    expect(await resolutionsOf(saleId)).toEqual([]);
    expect(await balance(v.id)).toEqual(['-2.000', null]);
  });

  it('la recepción de una transferencia que cubre el negativo resuelve al costo enviado', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '2');
    const source = await createWarehouse(
      server,
      adminToken,
      org.branchId,
      `o-${uniqueSuffix()}`.slice(0, 16),
    );
    await stockIn(server, adminToken, source.id, [
      { variantId: v.id, quantity: '5', unitCost: '9.5000' },
    ]);
    const draft = await post('/inventory/transfers')
      .send({
        sourceWarehouseId: source.id,
        destinationWarehouseId: warehouseId,
        items: [{ variantId: v.id, quantity: '3' }],
      })
      .expect(201);
    const transfer = draft.body as TransferDetail;
    await post(`/inventory/transfers/${transfer.id}/send`)
      .set('Idempotency-Key', newKey())
      .expect(200);
    await post(`/inventory/transfers/${transfer.id}/receive`)
      .set('Idempotency-Key', newKey())
      .send({
        items: [{ itemId: transfer.items[0].id, receivedQuantity: '3' }],
      })
      .expect(200);
    expect(await resolutionsOf(saleId)).toEqual([
      ['2.000', '9.5000', '19.00', 'transfer_in'],
    ]);
    expect(await balance(v.id)).toEqual(['1.000', '9.5000']);
  });

  it('D: venta A 2, venta B 3 → entrada 4 a 12: A 2 y B 2 (FIFO); pendiente 1 de B', async () => {
    const v = await sellable();
    const a = await sell(v.id, '2');
    const b = await sell(v.id, '3');
    await inbound(v.id, '4', '12.0000');
    expect(await resolutionsOf(a)).toEqual([
      ['2.000', '12.0000', '24.00', 'adjustment_in'],
    ]);
    expect(await resolutionsOf(b)).toEqual([
      ['2.000', '12.0000', '24.00', 'adjustment_in'],
    ]);
    expect(await balance(v.id)).toEqual(['-1.000', '12.0000']);
  });

  it('E: venta A 2, venta B 3 → cancelar A → entrada 10 a 12: solo B (3)', async () => {
    const v = await sellable();
    const a = await sell(v.id, '2');
    const b = await sell(v.id, '3');
    await cancel(a);
    const cancellation = await prisma.inventoryMovement.findFirstOrThrow({
      where: { saleId: a, type: 'sale_cancellation' },
    });
    expect(cancellation.unitCost).toBeNull();
    await inbound(v.id, '10', '12.0000');
    expect(await resolutionsOf(a)).toEqual([]);
    expect(await resolutionsOf(b)).toEqual([
      ['3.000', '12.0000', '36.00', 'adjustment_in'],
    ]);
    expect(await balance(v.id)).toEqual(['7.000', '12.0000']);
  });

  it('F: venta 3 → entrada 10 a 12 → cancelar: la cancelación entra a 12.0000; saldo 10 a 12.0000', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '3');
    await inbound(v.id, '10', '12.0000');
    await cancel(saleId);
    const cancellation = await prisma.inventoryMovement.findFirstOrThrow({
      where: { saleId, type: 'sale_cancellation' },
    });
    expect(cancellation.unitCost?.toFixed(4)).toBe('12.0000');
    expect(await balance(v.id)).toEqual(['10.000', '12.0000']);
  });

  it('la cancelación que entra al costo resuelto costea otra venta pendiente, no la propia', async () => {
    const v = await sellable();
    const a = await sell(v.id, '2');
    const b = await sell(v.id, '3');
    // FIFO: la entrada de 2 costea toda A.
    await inbound(v.id, '2', '12.0000');
    expect(await resolutionsOf(a)).toEqual([
      ['2.000', '12.0000', '24.00', 'adjustment_in'],
    ]);
    await cancel(a);
    const cancellation = await prisma.inventoryMovement.findFirstOrThrow({
      where: { saleId: a, type: 'sale_cancellation' },
    });
    expect(cancellation.unitCost?.toFixed(4)).toBe('12.0000');
    expect(await resolutionsOf(a)).toEqual([
      ['2.000', '12.0000', '24.00', 'adjustment_in'],
    ]);
    expect(await resolutionsOf(b)).toEqual([
      ['2.000', '12.0000', '24.00', 'sale_cancellation'],
    ]);
    expect(await balance(v.id)).toEqual(['-1.000', '12.0000']);
  });

  it('cancelar una venta pendiente sin entradas: entra sin costo (N10)', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '2');
    await cancel(saleId);
    const cancellation = await prisma.inventoryMovement.findFirstOrThrow({
      where: { saleId, type: 'sale_cancellation' },
    });
    expect(cancellation.unitCost).toBeNull();
    expect(await balance(v.id)).toEqual(['0.000', null]);
  });

  it('concurrencia: venta en negativo y entrada con costo a la vez, sin duplicar la resolución (20 veces)', async () => {
    for (let i = 0; i < 20; i++) {
      const v = await sellable();
      const draft = await inboundDraft(v.id, '5', '10.0000');
      const [sold, applied] = await Promise.all([
        confirmSale(
          server,
          adminToken,
          saleBody(
            [{ variantId: v.id, quantity: '2' }],
            [{ method: 'card', amount: '20.00', reference: 'AUT-1' }],
            '20.00',
          ),
        ),
        apply(draft),
      ]);
      expect(sold.status, JSON.stringify(sold.body)).toBe(201);
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      const movement = await saleMovement(sold.body.id as string);
      const slices = await resolutionsOf(sold.body.id as string);
      if (movement.unitCost === null) {
        // La venta llegó primero: la entrada la costeó.
        expect(slices).toEqual([
          ['2.000', '10.0000', '20.00', 'adjustment_in'],
        ]);
      } else {
        // La entrada llegó primero: la venta salió al promedio nuevo.
        expect(movement.unitCost.toFixed(4)).toBe('10.0000');
        expect(slices).toEqual([]);
      }
      expect(await balance(v.id)).toEqual(['3.000', '10.0000']);
    }
  });

  it('concurrencia: dos entradas con costo sobre el mismo negativo resuelven exactamente lo pendiente', async () => {
    for (let i = 0; i < 5; i++) {
      const v = await sellable();
      const saleId = await sell(v.id, '3');
      const first = await inboundDraft(v.id, '2', '10.0000');
      const second = await inboundDraft(v.id, '2', '12.0000');
      const results = await Promise.all([apply(first), apply(second)]);
      for (const res of results) {
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      }
      const slices = await resolutionsOf(saleId);
      const total = slices.reduce((sum, [q]) => sum + Number(q), 0);
      expect(total).toBe(3);
      expect(slices).toHaveLength(2);
      expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('1.000');
    }
  });
});
