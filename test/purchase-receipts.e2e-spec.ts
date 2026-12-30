import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { addDays, businessDate } from '../src/modules/purchases/domain/business-date.js';
import type {
  PurchaseOrderDetail,
  ReceiptOperationResult,
} from '../src/modules/purchases/purchases.types.js';
import { createTestApp } from './support/app.js';
import { bearer, createProduct, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import { expectReconciled, newKey, onHand, stockIn } from './support/inventory.js';
import {
  createAuthorizedOrder,
  createSupplier,
  orderBody,
  principalWarehouse,
  purchaseCounts,
  reasonCommand,
  receiveDirect,
  receiveOrder,
  type PurchaseLineBody,
} from './support/purchases.js';
import {
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Criterios 8, 14, 15, 19, 20, 21, 24, 25, 26 y 27 (requirements §6.2–§6.7); design §5.6, §5.7, §5.8, §7.5, §9.
describe('Compras: recepciones y recepción directa (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let token: string;
  let keeperToken: string;
  let principal: string;
  let pza: string;
  let kg: string;
  let supplierId: string;

  const post = (path: string, t = token) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t = token) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));

  const variant = (unit = pza) => createSellable(server, adminToken, unit);

  const body = (items: PurchaseLineBody[], extra = {}, supplier = supplierId) =>
    orderBody(supplier, principal, items, extra);

  async function balance(variantId: string) {
    const row = await prisma.inventory.findUniqueOrThrow({
      where: {
        organizationId_variantId_warehouseId: {
          organizationId: org.id,
          variantId,
          warehouseId: principal,
        },
      },
    });
    return [row.onHand.toFixed(3), row.averageCost?.toFixed(4) ?? null];
  }

  /** Recepción que debe responder 200. */
  async function receive(
    orderId: string,
    items: [string, string][],
    extra: Record<string, unknown> = {},
  ): Promise<ReceiptOperationResult> {
    const res = await receiveOrder(server, token, orderId, items, extra);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as ReceiptOperationResult;
  }

  /** Venta del POS de 2 pza a 10.00 (tarjeta) que debe responder 201; devuelve su id. */
  async function sellTwo(variantId: string): Promise<string> {
    const res = await confirmSale(
      server,
      adminToken,
      saleBody(
        [{ variantId, quantity: '2' }],
        [{ method: 'card', amount: '20.00', reference: 'AUT-1' }],
        '20.00',
      ),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    // C3 y C5 venden sin existencia (patrón de inventory-cost-resolution.e2e-spec.ts).
    await prisma.organization.update({
      where: { id: org.id },
      data: { allowNegativeStock: true },
    });
    await createPaymentMethods(prisma, org);
    const [admin, manager, keeper] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['manager'] }),
      createUser(prisma, { organization: org, roles: ['warehouse_keeper'] }),
    ]);
    adminToken = await tokenFor(server, org, admin);
    token = await tokenFor(server, org, manager);
    keeperToken = await tokenFor(server, org, keeper);
    principal = await principalWarehouse(prisma, org.id);
    pza = await unitId(prisma, org.id, 'pza');
    kg = await unitId(prisma, org.id, 'kg');
    supplierId = (await createSupplier(server, token)).id;
    const register = await createCashRegister(prisma, org);
    expect(register.warehouseId).toBe(principal);
    await openSession(server, adminToken, register.id);
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('criterio 14 (AC-006) y 27: dos recepciones parciales llevan la orden a received con sus movimientos', async () => {
    const a = await variant(pza);
    const b = await variant(kg);
    const order = await createAuthorizedOrder(
      server,
      token,
      body([
        { variantId: a.id, quantity: '10', unitCost: '12.0000' },
        { variantId: b.id, quantity: '2.500', unitCost: '40.0000', taxProfile: 'IVA_0' },
      ]),
    );
    const [itemA, itemB] = order.items;
    const first = await receive(order.id, [
      [itemA.id, '4'],
      [itemB.id, '1.250'],
    ]);
    expect(first.receiptFolio).toBe('RC-MATRIZ-000001');
    expect(first.document).toMatchObject({
      status: 'partially_received',
      items: [
        { receivedQuantity: '4', pendingQuantity: '6' },
        { receivedQuantity: '1.250', pendingQuantity: '1.250' },
      ],
    });
    expect(first.movements.map((m) => [m.type, m.line, m.quantity, m.unitCost])).toEqual([
      ['purchase_receipt', 1, '4', '12.0000'],
      ['purchase_receipt', 2, '1.250', '40.0000'],
    ]);
    expect(first.balances.map((b2) => b2.onHand)).toEqual(['4', '1.250']);
    expect(await onHand(prisma, org.id, a.id, principal)).toBe('4.000');
    expect(await onHand(prisma, org.id, b.id, principal)).toBe('1.250');
    const stored = await prisma.inventoryMovement.findMany({
      where: { organizationId: org.id, goodsReceiptId: first.receiptId },
    });
    expect(stored).toHaveLength(2);
    expect(stored.every((m) => m.type === 'purchase_receipt')).toBe(true);
    expect(first.document.receipts).toEqual([
      expect.objectContaining({
        id: first.receiptId,
        folio: first.receiptFolio,
        paymentTerms: 'cash',
        dueDate: null,
        paymentStatus: 'pending',
        items: [
          expect.objectContaining({ itemId: itemA.id, line: 1, quantity: '4', unitCost: '12.0000' }),
          expect.objectContaining({ itemId: itemB.id, line: 2, quantity: '1.250' }),
        ],
        totals: expect.objectContaining({ subtotal: '98.00', taxTotal: '7.68', total: '105.68' }),
      }),
    ]);
    // El kardex lleva a la orden.
    const kardex = await get(
      `/inventory/variants/${a.id}/warehouses/${principal}/kardex?order=asc`,
    ).expect(200);
    expect(kardex.body.items[0].document).toEqual({
      type: 'purchase_receipt',
      id: first.receiptId,
      folio: first.receiptFolio,
      purchaseOrder: { id: order.id, folio: order.folio },
    });

    const second = await receive(order.id, [
      [itemA.id, '6'],
      [itemB.id, '1.250'],
    ]);
    expect(second.receiptFolio).toBe('RC-MATRIZ-000002');
    expect(second.document.status).toBe('received');
    expect(second.document.receivedAt).not.toBeNull();
    expect(await onHand(prisma, org.id, a.id, principal)).toBe('10.000');
    expect(await onHand(prisma, org.id, b.id, principal)).toBe('2.500');
    expect(second.document.history.map((h) => [h.fromStatus, h.status, h.receipt?.id ?? null])).toEqual([
      [null, 'draft', null],
      ['draft', 'authorized', null],
      ['authorized', 'partially_received', first.receiptId],
      ['partially_received', 'received', second.receiptId],
    ]);
    // Σ de las recepciones = la orden (los dos se completaron).
    const totals = second.document.receipts.map((r) => r.totals!.subtotal);
    expect(totals).toEqual(['98.00', '122.00']);
    expect(second.document.totals!.subtotal).toBe('220.00');
    expect(await countAudit(prisma, 'goods_receipts.created', first.receiptId)).toBe(1);
    await expectReconciled(prisma, org.id);
    // Una recibida no admite otra recepción.
    const again = await receiveOrder(server, token, order.id, [[itemA.id, '1']]).expect(409);
    expect(again.body.errorCode).toBe('invalid_document_state');
  });

  it('criterio 15: recibir más de lo pendiente → 409 receipt_exceeds_pending y nada guardado', async () => {
    const order = await createAuthorizedOrder(server, token, body([
      { variantId: (await variant()).id, quantity: '10', unitCost: '1.0000' },
    ]));
    const [item] = order.items;
    await receive(order.id, [[item.id, '4']]);
    const before = await purchaseCounts(prisma, org.id);
    const res = await receiveOrder(server, token, order.id, [[item.id, '7']]).expect(409);
    expect(res.body).toMatchObject({
      errorCode: 'receipt_exceeds_pending',
      line: 1,
      sku: item.sku,
      pending: '6',
    });
    expect(res.body.message).toBe(`Partida 1 (${item.sku}): se reciben 7 y quedan pendientes 6`);
    expect(await purchaseCounts(prisma, org.id)).toEqual(before);
  });

  it('dos recepciones parciales dan dos eventos con su goods_receipt_id', async () => {
    const order = await createAuthorizedOrder(server, token, body([
      { variantId: (await variant()).id, quantity: '10', unitCost: '1.0000' },
    ]));
    const [item] = order.items;
    const r1 = await receive(order.id, [[item.id, '2']]);
    const r2 = await receive(order.id, [[item.id, '3']]);
    expect(r2.document.status).toBe('partially_received');
    expect(r2.document.history.slice(2).map((h) => [h.fromStatus, h.status, h.receipt])).toEqual([
      ['authorized', 'partially_received', { id: r1.receiptId, folio: r1.receiptFolio }],
      ['partially_received', 'partially_received', { id: r2.receiptId, folio: r2.receiptFolio }],
    ]);
  });

  it('cuerpo: partida ajena, todo en 0, precisión, fecha de factura futura → 400', async () => {
    const order = await createAuthorizedOrder(server, token, body([
      { variantId: (await variant()).id, quantity: '10', unitCost: '1.0000' },
    ]));
    const [item] = order.items;
    const foreign = await receiveOrder(server, token, order.id, [
      ['0190d0c0-0000-7000-8000-000000000001', '1'],
    ]).expect(400);
    expect(foreign.body).toMatchObject({ errorCode: 'invalid_purchase_item' });
    const zero = await receiveOrder(server, token, order.id, [[item.id, '0']]).expect(400);
    expect(zero.body.errorCode).toBe('validation_failed');
    const precision = await receiveOrder(server, token, order.id, [[item.id, '1.5']]).expect(400);
    expect(precision.body).toMatchObject({ errorCode: 'invalid_quantity_precision', line: 1 });
    const future = await receiveOrder(server, token, order.id, [[item.id, '1']], {
      invoiceDate: addDays(businessDate(new Date()), 2),
    }).expect(400);
    expect(future.body.errorCode).toBe('validation_failed');
    const cost = await receiveOrder(server, token, order.id, [[item.id, '1']], {
      items: [{ itemId: item.id, quantity: '1', unitCost: '2.0000' }],
    }).expect(400);
    expect(cost.body.errorCode).toBe('validation_failed');
  });

  it('creditDays sin paymentTerms o con cash → 400; credit sin días con proveedor en 0 → 400', async () => {
    const order = await createAuthorizedOrder(server, token, body([
      { variantId: (await variant()).id, quantity: '10', unitCost: '1.0000' },
    ]));
    const [item] = order.items;
    for (const extra of [{ creditDays: 10 }, { paymentTerms: 'cash', creditDays: 10 }]) {
      const res = await receiveOrder(server, token, order.id, [[item.id, '1']], extra).expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
      expect(res.body.message).toContain('Indica paymentTerms credit para capturar días de crédito');
    }
    const noDays = await receiveOrder(server, token, order.id, [[item.id, '1']], {
      paymentTerms: 'credit',
    }).expect(400);
    expect(noDays.body.message).toContain('Captura los días de crédito');
    const ok = await receive(order.id, [[item.id, '1']], { paymentTerms: 'credit', creditDays: 10 });
    const receipt = ok.document.receipts[0];
    expect(receipt).toMatchObject({ paymentTerms: 'credit', creditDays: 10 });
    expect(receipt.dueDate).toBe(addDays(receipt.receivedOn, 10));
  });

  it('variante desactivada después de autorizar se recibe (RN-23)', async () => {
    const product = await createProduct(server, adminToken, { unitId: pza, variants: [{}, {}] });
    const order = await createAuthorizedOrder(server, token, body([
      { variantId: product.variants[1].id, quantity: '3', unitCost: '2.0000' },
    ]));
    await post(`/variants/${product.variants[1].id}/deactivate`, adminToken).expect(200);
    const res = await receive(order.id, [[order.items[0].id, '3']]);
    expect(res.document).toMatchObject({ status: 'received', items: [{ isActive: false }] });
    expect(await onHand(prisma, org.id, product.variants[1].id, principal)).toBe('3.000');
  });

  describe('criterio 19: costo promedio sin IVA', () => {
    it('C1: 10 a 12.0000 + 5 a 15.0000 IVA_16 → 13.0000; el movimiento guarda 15.0000', async () => {
      const v = await variant();
      await stockIn(server, adminToken, principal, [{ variantId: v.id, quantity: '10', unitCost: '12.0000' }]);
      const order = await createAuthorizedOrder(server, token, body([
        { variantId: v.id, quantity: '5', unitCost: '15.0000', taxProfile: 'IVA_16' },
      ]));
      const res = await receive(order.id, [[order.items[0].id, '5']]);
      expect(res.movements[0]).toMatchObject({ unitCost: '15.0000', averageCostAfter: '13.0000' });
      expect(await balance(v.id)).toEqual(['15.000', '13.0000']);
    });

    it('C2: 10 a 12.0000 + P-D (u 13.5000) → 12.5000; el movimiento guarda 13.5000', async () => {
      const v = await variant();
      await stockIn(server, adminToken, principal, [{ variantId: v.id, quantity: '10', unitCost: '12.0000' }]);
      const order = await createAuthorizedOrder(server, token, body([
        {
          variantId: v.id,
          quantity: '5',
          unitCost: '15.0000',
          taxProfile: 'IVA_16',
          discount: { type: 'percent', value: '10' },
        },
      ]));
      expect(order.items[0].inventoryUnitCost).toBe('13.5000');
      const res = await receive(order.id, [[order.items[0].id, '5']]);
      expect(res.movements[0].unitCost).toBe('13.5000');
      expect(await balance(v.id)).toEqual(['15.000', '12.5000']);
    });
  });

  describe('criterio 20: recepción sobre saldo negativo', () => {
    async function resolutionsOf(saleId: string) {
      const rows = await prisma.inventoryCostResolution.findMany({
        where: { organizationId: org.id, outbound: { saleId } },
        include: { inbound: { select: { type: true, goodsReceiptId: true } } },
      });
      return rows.map((r) => [
        r.quantity.toFixed(3),
        r.unitCost.toFixed(4),
        r.amount.toFixed(2),
        r.inbound.type,
        r.inbound.goodsReceiptId,
      ]);
    }

    it('C3: venta de 2 sin existencia + recepción de 5 a 12.0000 → 3 a 12.0000 y un tramo de 24.00', async () => {
      const v = await variant();
      const saleId = await sellTwo(v.id);
      const order = await createAuthorizedOrder(server, token, body([
        { variantId: v.id, quantity: '5', unitCost: '12.0000', taxProfile: 'IVA_16' },
      ]));
      const res = await receive(order.id, [[order.items[0].id, '5']]);
      expect(await balance(v.id)).toEqual(['3.000', '12.0000']);
      expect(await resolutionsOf(saleId)).toEqual([
        ['2.000', '12.0000', '24.00', 'purchase_receipt', res.receiptId],
      ]);
      const sale = await get(`/sales/${saleId}`, adminToken).expect(200);
      expect(sale.body.lines[0]).toMatchObject({ costStatus: 'resolved', unitCost: '12.0000' });
      await expectReconciled(prisma, org.id);
    });

    it('C5: bonificación (100 %) sobre existencia negativa → venta resuelta a 0.00', async () => {
      const v = await variant();
      const other = await variant();
      const saleId = await sellTwo(v.id);
      const order = await createAuthorizedOrder(server, token, body([
        {
          variantId: v.id,
          quantity: '2',
          unitCost: '9.0000',
          discount: { type: 'percent', value: '100' },
        },
        { variantId: other.id, quantity: '1', unitCost: '10.0000' },
      ]));
      expect(order.items[0]).toMatchObject({ netAmount: '0.00', inventoryUnitCost: '0.0000' });
      const res = await receive(order.id, [
        [order.items[0].id, '2'],
        [order.items[1].id, '1'],
      ]);
      expect(await balance(v.id)).toEqual(['0.000', '0.0000']);
      expect(await resolutionsOf(saleId)).toEqual([
        ['2.000', '0.0000', '0.00', 'purchase_receipt', res.receiptId],
      ]);
      const sale = await get(`/sales/${saleId}`, adminToken).expect(200);
      expect(sale.body.lines[0]).toMatchObject({ costStatus: 'resolved', unitCost: '0.0000' });
    });
  });

  describe('criterio 21: idempotencia', () => {
    it('recibir: 200 y 200 con Idempotent-Replayed, una recepción, un movimiento por partida y una auditoría', async () => {
      const order = await createAuthorizedOrder(server, token, body([
        { variantId: (await variant()).id, quantity: '10', unitCost: '1.0000' },
        { variantId: (await variant()).id, quantity: '10', unitCost: '2.0000' },
      ]));
      const items: [string, string][] = [
        [order.items[0].id, '3'],
        [order.items[1].id, '0'],
      ];
      const key = newKey();
      const first = await receiveOrder(server, token, order.id, items, {}, key).expect(200);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const before = await purchaseCounts(prisma, org.id);
      const replay = await receiveOrder(server, token, order.id, items, {}, key).expect(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      expect(await purchaseCounts(prisma, org.id)).toEqual(before);
      expect(first.body.movements).toHaveLength(1);
      expect(await countAudit(prisma, 'goods_receipts.created', first.body.receiptId)).toBe(1);
      // "3" = "3.000" es el mismo cuerpo.
      await receiveOrder(server, token, order.id, [[order.items[0].id, '3.000']], {}, key).expect(200);
      const reused = await receiveOrder(server, token, order.id, [[order.items[0].id, '4']], {}, key).expect(409);
      expect(reused.body.errorCode).toBe('idempotency_key_reused');
    });

    it('la repetición después de completar la orden sigue respondiendo la recepción original con el documento vigente', async () => {
      const order = await createAuthorizedOrder(server, token, body([
        { variantId: (await variant()).id, quantity: '4', unitCost: '1.0000' },
      ]));
      const [item] = order.items;
      const key = newKey();
      const first = await receiveOrder(server, token, order.id, [[item.id, '1']], {}, key).expect(200);
      await receive(order.id, [[item.id, '3']]);
      const replay = await receiveOrder(server, token, order.id, [[item.id, '1']], {}, key).expect(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toMatchObject({
        receiptId: first.body.receiptId,
        receiptFolio: first.body.receiptFolio,
        movements: first.body.movements,
        document: { status: 'received' },
      });
      const otherKey = await receiveOrder(server, token, order.id, [[item.id, '1']]).expect(409);
      expect(otherKey.body.errorCode).toBe('invalid_document_state');
    });

    it('cerrar: la misma clave repite sin auditoría nueva', async () => {
      const order = await createAuthorizedOrder(server, token, body([
        { variantId: (await variant()).id, quantity: '4', unitCost: '1.0000' },
      ]));
      await receive(order.id, [[order.items[0].id, '1']]);
      const key = newKey();
      const first = await reasonCommand(server, token, order.id, 'close', 'Fin', key).expect(200);
      const replay = await reasonCommand(server, token, order.id, 'close', 'Fin', key).expect(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      expect(await countAudit(prisma, 'purchase_orders.closed', order.id)).toBe(1);
    });

    it('directa: 201 y 201 con Idempotent-Replayed, una sola orden y una sola recepción', async () => {
      const directBody = body([{ variantId: (await variant()).id, quantity: '2', unitCost: '5.0000' }], {
        invoiceFolio: `D-${Date.now()}`,
      });
      const key = newKey();
      const first = await receiveDirect(server, token, directBody, key).expect(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const before = await purchaseCounts(prisma, org.id);
      const replay = await receiveDirect(server, token, directBody, key).expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      expect(await purchaseCounts(prisma, org.id)).toEqual(before);
      expect(
        await countAudit(prisma, 'purchase_orders.received_direct', first.body.document.id),
      ).toBe(1);
      // La misma clave en mayúsculas es la misma operación.
      await receiveDirect(server, token, directBody, key.toUpperCase()).expect(201);
      expect(await purchaseCounts(prisma, org.id)).toEqual(before);
      const reused = await receiveDirect(
        server,
        token,
        { ...directBody, notes: 'Otra' },
        key,
      ).expect(409);
      expect(reused.body.errorCode).toBe('idempotency_key_reused');
    });
  });

  it('criterio 24: recepción directa del Almacenista con 2 partidas', async () => {
    const a = await variant();
    const b = await variant(kg);
    const invoiceFolio = `F-DIR-${Date.now()}`;
    const res = await receiveDirect(server, keeperToken, body(
      [
        { variantId: a.id, quantity: '3', unitCost: '7.5000' },
        { variantId: b.id, quantity: '0.750', unitCost: '20.0000', taxProfile: 'IVA_0' },
      ],
      { invoiceFolio, notes: 'Llegó sin orden' },
    )).expect(201);
    const result = res.body as ReceiptOperationResult;
    const doc: PurchaseOrderDetail = result.document;
    expect(doc).toMatchObject({
      status: 'received',
      origin: 'direct',
      authorizedBy: null,
      authorizedAt: null,
      notes: 'Llegó sin orden',
      items: [
        { receivedQuantity: '3', pendingQuantity: '0' },
        { receivedQuantity: '0.750', pendingQuantity: '0.000' },
      ],
    });
    expect(doc.folio).toMatch(/^OC-MATRIZ-\d{6}$/);
    expect(result.receiptFolio).toMatch(/^RC-MATRIZ-\d{6}$/);
    expect(doc.receivedAt).toBe(doc.createdAt);
    expect(doc.receipts).toHaveLength(1);
    expect(doc.receipts[0]).toMatchObject({ invoiceFolio, folio: result.receiptFolio });
    expect(doc.history).toEqual([
      expect.objectContaining({
        fromStatus: null,
        status: 'received',
        receipt: { id: result.receiptId, folio: result.receiptFolio },
      }),
    ]);
    expect(doc.receipts[0].totals!.total).toBe(doc.totals!.total);
    expect(await onHand(prisma, org.id, a.id, principal)).toBe('3.000');
    expect(await onHand(prisma, org.id, b.id, principal)).toBe('0.750');
    const kardex = await get(`/inventory/variants/${b.id}/warehouses/${principal}/kardex`).expect(200);
    expect(kardex.body.items[0].document).toMatchObject({
      type: 'purchase_receipt',
      purchaseOrder: { id: doc.id, folio: doc.folio },
    });
    const list = await get(`/purchase-orders?origin=direct&pageSize=100`).expect(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).toContain(doc.id);
    const normal = await get(`/purchase-orders?origin=normal&pageSize=100`).expect(200);
    expect(normal.body.items.map((i: { id: string }) => i.id)).not.toContain(doc.id);
  });

  it('criterio 8: proveedor inactivo → 400 en la directa; su orden autorizada se sigue recibiendo', async () => {
    const s = await createSupplier(server, token);
    const v = await variant();
    const order = await createAuthorizedOrder(server, token, body(
      [{ variantId: v.id, quantity: '2', unitCost: '1.0000' }], {}, s.id,
    ));
    await post(`/suppliers/${s.id}/deactivate`).expect(200);
    const direct = await receiveDirect(server, token, body(
      [{ variantId: v.id, quantity: '1', unitCost: '1.0000' }], {}, s.id,
    )).expect(400);
    expect(direct.body.errorCode).toBe('invalid_supplier');
    const res = await receive(order.id, [[order.items[0].id, '2']]);
    expect(res.document).toMatchObject({ status: 'received', supplier: { isActive: false } });
  });

  it('criterio 25: factura repetida del proveedor (sin distinguir mayúsculas ni espacios) → 409; de otro proveedor → 200', async () => {
    const x = await createSupplier(server, token);
    const y = await createSupplier(server, token);
    const folio = `F-${Date.now()}`;
    const mk = async (supplier: string) =>
      createAuthorizedOrder(server, token, body(
        [{ variantId: (await variant()).id, quantity: '1', unitCost: '1.0000' }], {}, supplier,
      ));
    const o1 = await mk(x.id);
    const r1 = await receive(o1.id, [[o1.items[0].id, '1']], { invoiceFolio: folio });
    const o2 = await mk(x.id);
    const dup = await receiveOrder(server, token, o2.id, [[o2.items[0].id, '1']], {
      invoiceFolio: ` ${folio.toLowerCase()} `,
    }).expect(409);
    expect(dup.body).toMatchObject({
      errorCode: 'duplicate_supplier_invoice',
      receiptFolio: r1.receiptFolio,
    });
    const directDup = await receiveDirect(server, token, body(
      [{ variantId: (await variant()).id, quantity: '1', unitCost: '1.0000' }],
      { invoiceFolio: folio.toLowerCase() },
      x.id,
    )).expect(409);
    expect(directDup.body.errorCode).toBe('duplicate_supplier_invoice');
    const o3 = await mk(y.id);
    await receive(o3.id, [[o3.items[0].id, '1']], { invoiceFolio: folio });
  });

  describe('criterio 26: vencimientos y filtros', () => {
    let s30: string;
    let creditOrder: string;
    let soonOrder: string;
    let cashOrder: string;
    const ids = (res: request.Response) =>
      (res.body.items as { id: string }[]).map((i) => i.id);
    const list = (query: string) =>
      get(`/purchase-orders?supplierId=${s30}&pageSize=100&${query}`);

    beforeAll(async () => {
      s30 = (await createSupplier(server, token, { creditDays: 30 })).id;
      const mk = async () =>
        createAuthorizedOrder(server, token, body(
          [{ variantId: (await variant()).id, quantity: '1', unitCost: '1.0000' }], {}, s30,
        ));
      const o1 = await mk();
      // Sin paymentTerms: crédito con los 30 días del proveedor desde la factura.
      const r1 = await receive(o1.id, [[o1.items[0].id, '1']], {
        invoiceFolio: `V-${Date.now()}`,
        invoiceDate: '2026-12-20',
      });
      expect(r1.document.receipts[0]).toMatchObject({
        paymentTerms: 'credit',
        creditDays: 30,
        invoiceDate: '2026-12-20',
        dueDate: '2027-01-19',
      });
      creditOrder = o1.id;
      // Sin factura, 15 días desde la recepción.
      const o2 = await mk();
      const r2 = await receive(o2.id, [[o2.items[0].id, '1']], {
        paymentTerms: 'credit',
        creditDays: 15,
      });
      const receivedOn = r2.document.receipts[0].receivedOn;
      expect(receivedOn).toBe(businessDate(new Date()));
      expect(r2.document.receipts[0].dueDate).toBe(addDays(receivedOn, 15));
      soonOrder = o2.id;
      // Contado: sin vencimiento.
      const o3 = await mk();
      const r3 = await receive(o3.id, [[o3.items[0].id, '1']], { paymentTerms: 'cash' });
      expect(r3.document.receipts[0]).toMatchObject({ paymentTerms: 'cash', creditDays: null, dueDate: null });
      cashOrder = o3.id;
    });

    it('asOf 2027-01-15 y days=7: la de la factura sale en por vencer y no en vencidas; asOf 2027-01-20, en vencidas', async () => {
      const soon = await list('dueStatus=due_soon&asOf=2027-01-15&days=7').expect(200);
      expect(ids(soon)).toContain(creditOrder);
      expect(ids(soon)).not.toContain(cashOrder);
      const overdue = await list('dueStatus=overdue&asOf=2027-01-15').expect(200);
      expect(ids(overdue)).not.toContain(creditOrder);
      const later = await list('dueStatus=overdue&asOf=2027-01-20').expect(200);
      expect(ids(later)).toContain(creditOrder);
      expect(ids(later)).not.toContain(cashOrder);
      const summary = (soon.body.items as { id: string; earliestDueDate: string }[]).find(
        (i) => i.id === creditOrder,
      )!;
      expect(summary.earliestDueDate).toBe('2027-01-19');
    });

    it('due_soon sin days usa 7 días: vence en asOf + 7 aparece y en asOf + 8 no', async () => {
      expect(ids(await list('dueStatus=due_soon&asOf=2027-01-12').expect(200))).toContain(creditOrder);
      expect(ids(await list('dueStatus=due_soon&asOf=2027-01-11').expect(200))).not.toContain(creditOrder);
      const today = businessDate(new Date());
      const soon = await list(`dueStatus=due_soon&asOf=${addDays(today, 8)}`).expect(200);
      expect(ids(soon)).toContain(soonOrder);
      // Sin asOf: hoy. La de 15 días no vence en 7.
      expect(ids(await list('dueStatus=due_soon').expect(200))).not.toContain(soonOrder);
    });

    it('asOf o days sin dueStatus y days con overdue → 400; sin parámetros → 200', async () => {
      for (const query of ['asOf=2027-01-15', 'days=7', 'dueStatus=overdue&days=7', 'dueStatus=due_soon&days=91', 'asOf=2027-02-30&dueStatus=overdue']) {
        const res = await get(`/purchase-orders?${query}`).expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
      await get('/purchase-orders').expect(200);
    });
  });
});
