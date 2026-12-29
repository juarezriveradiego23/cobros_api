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
  let otherOrg: TestOrganization;
  let adminToken: string;
  let cashierToken: string;
  let otherToken: string;
  let warehouseId: string;
  let pza: string;

  const post = (path: string, t = adminToken) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t = adminToken) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));

  /** Kardex en orden de `sequence` (200). */
  async function kardex(variantId: string, t = adminToken) {
    const res = await get(
      `/inventory/variants/${variantId}/warehouses/${warehouseId}/kardex?order=asc`,
      t,
    ).expect(200);
    return res.body as {
      balance: Record<string, unknown>;
      items: Record<string, unknown>[];
    };
  }

  /** Primera partida del detalle de la venta (200). */
  async function saleLine(saleId: string, t = adminToken) {
    const res = await get(`/sales/${saleId}`, t).expect(200);
    return res.body.lines[0] as Record<string, unknown>;
  }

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
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    cashierToken = await tokenFor(server, org, cashier);
    const cashierRegister = await createCashRegister(prisma, org);
    await openSession(server, cashierToken, cashierRegister.id);
    otherOrg = await createOrganization(prisma);
    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
    pza = await unitId(prisma, org.id, 'pza');
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await expectReconciled(prisma, otherOrg.id);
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

    // Kardex: la venta con su costo resuelto y de qué entrada vino.
    const page = await kardex(v.id);
    const [saleRow, initialRow] = page.items;
    expect(saleRow).toMatchObject({
      type: 'sale',
      unitCost: null,
      costPendingQuantity: '0',
      costResolution: {
        status: 'resolved',
        resolvedQuantity: '3',
        pendingQuantity: '0',
        unitCost: '12.0000',
        sources: [
          {
            movementId: initialRow.id,
            type: 'initial_stock',
            document: { type: 'adjustment' },
            quantity: '3',
            unitCost: '12.0000',
            amount: '36.00',
          },
        ],
      },
    });
    expect(initialRow).toMatchObject({
      type: 'initial_stock',
      costPendingQuantity: null,
      costResolution: null,
      resolves: [
        {
          movementId: saleRow.id,
          type: 'sale',
          document: { type: 'sale', id: saleId },
          quantity: '3',
          unitCost: '12.0000',
          amount: '36.00',
        },
      ],
    });
    expect(page.balance).toMatchObject({
      onHand: '7',
      averageCost: '12.0000',
      stockValue: '84.00',
      costPendingQuantity: '0',
    });
    // Consulta de la venta: costo resuelto, no 0.
    expect(await saleLine(saleId)).toMatchObject({
      unitCost: '12.0000',
      costStatus: 'resolved',
    });
    // Valor: entradas − costo de lo vendido = existencia × promedio.
    expect((120 - 36).toFixed(2)).toBe(page.balance.stockValue);
  });

  it('B: venta 5 → entrada 2 a 10 → entrada 6 a 12: 20.00 + 36.00; saldo 3 a 12.0000', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '5');
    await inbound(v.id, '2', '10.0000');
    expect(await resolutionsOf(saleId)).toEqual([
      ['2.000', '10.0000', '20.00', 'adjustment_in'],
    ]);
    expect(await balance(v.id)).toEqual(['-3.000', '10.0000']);
    expect(await saleLine(saleId)).toMatchObject({
      unitCost: null,
      costStatus: 'partial',
    });
    expect((await kardex(v.id)).items[0]).toMatchObject({
      costPendingQuantity: '3',
      costResolution: { status: 'partial', unitCost: null },
    });
    await inbound(v.id, '6', '12.0000');
    expect(await resolutionsOf(saleId)).toEqual([
      ['2.000', '10.0000', '20.00', 'adjustment_in'],
      ['3.000', '12.0000', '36.00', 'adjustment_in'],
    ]);
    expect(await balance(v.id)).toEqual(['3.000', '12.0000']);
    expect(await saleLine(saleId)).toMatchObject({
      unitCost: '11.2000',
      costStatus: 'resolved',
    });
    expect((await kardex(v.id)).balance).toMatchObject({
      stockValue: '36.00',
      costPendingQuantity: '0',
    });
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
    const page = await kardex(v.id);
    expect(page.items[0]).toMatchObject({ costPendingQuantity: '3' });
    expect(page.items[2]).toMatchObject({ unitCost: '10.0000', resolves: [] });
    expect(page.balance.costPendingQuantity).toBe('3');
    expect(await saleLine(saleId)).toMatchObject({
      unitCost: null,
      costStatus: 'partial',
    });
  });

  it('C y luego N2 (aproximación documentada): la entrada con costo resuelve la venta vieja, no la nueva', async () => {
    const v = await sellable();
    const old = await sell(v.id, '5');
    await inbound(v.id, '2', '10.0000');
    await inbound(v.id, '4');
    // Saldo 1 a 10.0000: la venta de 3 deja −2 y sale al promedio (N2).
    const n2 = await sell(v.id, '3');
    expect(await saleLine(n2)).toMatchObject({
      unitCost: '10.0000',
      costStatus: 'costed',
    });
    await inbound(v.id, '10', '12.0000');
    // Cubre min(10, 2, 3) = 2 y van FIFO a la venta vieja.
    expect(await resolutionsOf(old)).toEqual([
      ['2.000', '10.0000', '20.00', 'adjustment_in'],
      ['2.000', '12.0000', '24.00', 'adjustment_in'],
    ]);
    expect(await resolutionsOf(n2)).toEqual([]);
    expect(await saleLine(old)).toMatchObject({
      unitCost: null,
      costStatus: 'partial',
    });
    expect(await saleLine(n2)).toMatchObject({ unitCost: '10.0000' });
    expect(await balance(v.id)).toEqual(['8.000', '12.0000']);
    expect((await kardex(v.id)).balance.costPendingQuantity).toBe('1');
  });

  it('sin entrada nunca: la venta queda pendiente, sin tramos', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '2');
    expect(await resolutionsOf(saleId)).toEqual([]);
    expect(await balance(v.id)).toEqual(['-2.000', null]);
    const line = await saleLine(saleId);
    expect(line.unitCost).toBeNull();
    expect(line.costStatus).toBe('pending');
    expect((await kardex(v.id)).items[0]).toMatchObject({
      costPendingQuantity: '2',
      costResolution: {
        status: 'pending',
        resolvedQuantity: '0',
        pendingQuantity: '2',
        unitCost: null,
        sources: [],
      },
    });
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
    expect(await saleLine(a)).toMatchObject({
      unitCost: null,
      costStatus: 'cancelled',
    });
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
    // Como el kardex: la venta cancelada ya no está pendiente ni resuelta.
    expect(await saleLine(saleId)).toMatchObject({
      unitCost: null,
      costStatus: 'cancelled',
    });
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
    expect(await saleLine(saleId)).toMatchObject({
      unitCost: null,
      costStatus: 'cancelled',
    });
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
  it('GET /inventory/stock?costPending=true lista solo los saldos con pendiente; sin el filtro trae costPendingQuantity', async () => {
    const pending = await sellable();
    await sell(pending.id, '2');
    const costed = await sellable();
    await stockIn(server, adminToken, warehouseId, [
      { variantId: costed.id, quantity: '4', unitCost: '5.0000' },
    ]);
    for (const [v, expected] of [
      [pending, ['2']],
      [costed, []],
    ] as const) {
      const filtered = await get(
        `/inventory/stock?costPending=true&warehouseId=${warehouseId}&search=${v.sku}`,
      ).expect(200);
      expect(
        filtered.body.items.map(
          (r: { costPendingQuantity: string }) => r.costPendingQuantity,
        ),
      ).toEqual(expected);
    }
    const all = await get(
      `/inventory/stock?warehouseId=${warehouseId}&search=${costed.sku}`,
    ).expect(200);
    expect(all.body.items[0]).toMatchObject({
      costPendingQuantity: '0',
      onHand: '4',
    });
    await get('/inventory/stock?costPending=si').expect(400);
  });

  it('sin inventory.read_costs (Cajero): kardex con costPendingQuantity, sin costResolution ni resolves; detalle sin unitCost ni costStatus', async () => {
    const v = await sellable();
    const res = await confirmSale(
      server,
      cashierToken,
      saleBody(
        [{ variantId: v.id, quantity: '2' }],
        [{ method: 'card', amount: '20.00', reference: 'AUT-1' }],
        '20.00',
      ),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await inbound(v.id, '1', '7.0000');
    const page = await kardex(v.id, cashierToken);
    expect(page.items[0]).toMatchObject({ costPendingQuantity: '1' });
    for (const row of page.items) {
      expect(Object.keys(row)).not.toContain('costResolution');
      expect(Object.keys(row)).not.toContain('resolves');
      expect(Object.keys(row)).not.toContain('unitCost');
    }
    expect(page.balance.costPendingQuantity).toBe('1');
    const line = await saleLine(res.body.id as string, cashierToken);
    expect(Object.keys(line)).not.toContain('unitCost');
    expect(Object.keys(line)).not.toContain('costStatus');
  });

  it('inventory_cost_resolutions es de solo inserción y no se cruza entre organizaciones', async () => {
    const v = await sellable();
    const saleId = await sell(v.id, '1');
    await inbound(v.id, '1', '3.0000');
    const [row] = await prisma.inventoryCostResolution.findMany({
      where: { organizationId: org.id, outbound: { saleId } },
      select: { id: true },
    });
    await expect(
      prisma.$executeRaw`UPDATE inventory_cost_resolutions SET quantity = quantity WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(/solo inserción/);
    await expect(
      prisma.$executeRaw`DELETE FROM inventory_cost_resolutions WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(/solo inserción/);
    await get(
      `/inventory/variants/${v.id}/warehouses/${warehouseId}/kardex`,
      otherToken,
    ).expect(404);
    expect(
      await prisma.inventoryCostResolution.count({
        where: { organizationId: otherOrg.id },
      }),
    ).toBe(0);
  });
});
