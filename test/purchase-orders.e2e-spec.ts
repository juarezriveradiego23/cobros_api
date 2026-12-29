import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { PurchaseOrderDetail } from '../src/modules/purchases/purchases.types.js';
import { createTestApp } from './support/app.js';
import { bearer, createProduct, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import {
  createWarehouse,
  expectReconciled,
  newKey,
  stockIn,
} from './support/inventory.js';
import {
  authorizeOrder,
  createAuthorizedOrder,
  createDraft,
  createSupplier,
  orderBody,
  principalWarehouse,
  purchaseCases,
  reasonCommand,
  receiveOrder,
  type PurchaseLineBody,
  type TaxProfile,
} from './support/purchases.js';
import { createSellable } from './support/sales.js';

const cases = purchaseCases();

// Criterios 10, 11, 12, 13, 16, 17, 18, 27 y 28 (requirements §6.3, §6.4, §6.7); design §5.4, §5.5, §5.8.
describe('Compras: órdenes de compra (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let token: string;
  let principal: string;
  let pza: string;
  let kg: string;
  let supplierId: string;

  const post = (path: string, t = token) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const put = (path: string, t = token) =>
    request(server).put(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t = token) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));

  const variant = async (taxProfile: TaxProfile = 'IVA_16', unit = pza) =>
    createSellable(server, adminToken, unit, { taxProfile });

  /** Una partida de `quantity` × `unitCost` de una variante nueva. */
  async function line(
    quantity = '10',
    unitCost = '12.0000',
    extra: Partial<PurchaseLineBody> = {},
  ): Promise<PurchaseLineBody> {
    return { variantId: (await variant()).id, quantity, unitCost, ...extra };
  }

  const body = (items: PurchaseLineBody[], extra = {}) =>
    orderBody(supplierId, principal, items, extra);

  /** Partidas de un caso del JSON compartido, una variante nueva por partida. */
  async function caseLines(name: string): Promise<PurchaseLineBody[]> {
    const order = cases.orders.find((o) => o.name === name)!;
    const lines: PurchaseLineBody[] = [];
    for (const l of order.lines) {
      const v = await variant(
        l.taxProfile,
        l.quantity.includes('.') ? kg : pza,
      );
      lines.push({ variantId: v.id, ...l });
    }
    return lines;
  }

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const [admin, manager] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['manager'] }),
    ]);
    adminToken = await tokenFor(server, org, admin);
    token = await tokenFor(server, org, manager);
    principal = await principalWarehouse(prisma, org.id);
    pza = await unitId(prisma, org.id, 'pza');
    kg = await unitId(prisma, org.id, 'kg');
    supplierId = (await createSupplier(server, token)).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('criterio 10: P-A guardado con sus S, D, N, IVA, T y u, IVA por tasa de 4 filas y total 406.66', async () => {
    const lines = await caseLines('P-A');
    const order = await createDraft(server, token, body(lines));
    const expected = cases.orders.find((o) => o.name === 'P-A')!.expected!;
    expect(order).toMatchObject({
      status: 'draft',
      origin: 'normal',
      version: 1,
      itemCount: 4,
      total: '406.66',
      totals: {
        subtotal: expected.subtotal,
        discountTotal: expected.discountTotal,
        taxTotal: expected.taxTotal,
        total: expected.total,
      },
    });
    expect(order.totals!.taxDetails).toEqual(
      expected.taxDetails.map((t) => ({
        ...t,
        taxRate: { IVA_16: '0.16', IVA_8: '0.08', IVA_0: '0.00', EXENTO: '0.00' }[
          t.taxProfile
        ],
      })),
    );
    expect(
      order.items.map((i) => [
        i.line,
        i.quantity,
        i.grossAmount,
        i.discountAmount,
        i.netAmount,
        i.taxAmount,
        i.totalAmount,
        i.inventoryUnitCost,
      ]),
    ).toEqual(
      expected.lines.map((l, index) => [
        index + 1,
        lines[index].quantity,
        l.gross,
        l.discount,
        l.net,
        l.tax,
        l.total,
        l.inventoryUnitCost,
      ]),
    );
    // Lo guardado en la BD es lo mismo (CHECK de importes incluidas).
    const stored = await prisma.purchaseItem.findMany({
      where: { purchaseOrderId: order.id },
      orderBy: { lineNumber: 'asc' },
    });
    expect(stored.map((s) => s.inventoryUnitCost.toFixed(4))).toEqual([
      '104.8500',
      '92.3333',
      '9.6667',
      '3.3333',
    ]);
    const header = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(header.total.toFixed(2)).toBe('406.66');
    expect(order.items[1].unit).toEqual({ code: 'kg', symbol: 'kg', precision: 3 });
  });

  describe('criterio 11: validación de importes', () => {
    it('descuento en monto mayor que el subtotal → 400 invalid_discount con line', async () => {
      const [l] = await caseLines('P-I-descuento');
      const res = await post('/purchase-orders')
        .send(body([await line('1', '5.0000'), l]))
        .expect(400);
      expect(res.body).toMatchObject({ errorCode: 'invalid_discount', line: 2 });
    });

    it('P-C (total 0.00) → 400 invalid_purchase_total', async () => {
      const res = await post('/purchase-orders')
        .send(body(await caseLines('P-C')))
        .expect(400);
      expect(res.body.errorCode).toBe('invalid_purchase_total');
    });

    it('P-I (importe de partida fuera de rango) → 400 purchase_amount_out_of_range con line', async () => {
      const res = await post('/purchase-orders')
        .send(body(await caseLines('P-I')))
        .expect(400);
      expect(res.body).toMatchObject({
        errorCode: 'purchase_amount_out_of_range',
        line: 1,
      });
    });

    it.each([
      ['5 decimales', { unitCost: '12.00001' }],
      ['costo 0', { unitCost: '0' }],
      ['costo número', { unitCost: 12 }],
      ['perfil inválido', { taxProfile: 'IVA_10' }],
      ['porcentaje > 100', { discount: { type: 'percent', value: '100.01' } }],
    ])('%s → 400 validation_failed', async (_name, extra) => {
      const res = await post('/purchase-orders')
        .send(body([{ ...(await line()), ...extra } as PurchaseLineBody]))
        .expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    });

    it('precisión de la unidad → 400 invalid_quantity_precision; variantes repetidas → 400', async () => {
      const l = await line('1.5');
      const res = await post('/purchase-orders').send(body([l])).expect(400);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_quantity_precision',
        line: 1,
      });
      const dup = await post('/purchase-orders')
        .send(body([await line(), { ...l, quantity: '1' }, { ...l, quantity: '2' }]))
        .expect(400);
      expect(dup.body.errorCode).toBe('validation_failed');
    });
  });

  it('crear da un evento null → draft; editar sube la versión sin evento y la auditoría lo registra', async () => {
    const order = await createDraft(
      server,
      token,
      body([await line('2', '10.0000')], {
        notes: 'Primera',
        expectedDate: '2027-01-15',
      }),
    );
    expect(order).toMatchObject({
      notes: 'Primera',
      expectedDate: '2027-01-15',
      authorizedBy: null,
    });
    expect(order.history).toEqual([
      expect.objectContaining({ fromStatus: null, status: 'draft', reason: null, receipt: null }),
    ]);
    const second = await line('3', '5.0000', { taxProfile: 'IVA_0' });
    const edited = await put(`/purchase-orders/${order.id}`)
      .send(body([second]))
      .expect(200);
    expect(edited.body).toMatchObject({
      version: 2,
      folio: order.folio,
      itemCount: 1,
      notes: null,
      expectedDate: null,
      total: '15.00',
    });
    expect(edited.body.items[0]).toMatchObject({
      line: 1,
      variantId: second.variantId,
      taxProfile: 'IVA_0',
    });
    expect(edited.body.history).toHaveLength(1);
    expect(await countAudit(prisma, 'purchase_orders.created', order.id)).toBe(1);
    expect(await countAudit(prisma, 'purchase_orders.updated', order.id)).toBe(1);
  });

  it('proveedor inactivo o almacén inactivo en un borrador → 400', async () => {
    const inactive = await createSupplier(server, token);
    await post(`/suppliers/${inactive.id}/deactivate`).expect(200);
    const res = await post('/purchase-orders')
      .send(orderBody(inactive.id, principal, [await line()]))
      .expect(400);
    expect(res.body.errorCode).toBe('invalid_supplier');
    const closed = await createWarehouse(server, adminToken, org.branchId, `in-${Date.now() % 100000}`);
    await post(`/warehouses/${closed.id}/deactivate`, adminToken).expect(200);
    const wh = await post('/purchase-orders')
      .send(orderBody(supplierId, closed.id, [await line()]))
      .expect(400);
    expect(wh.body.errorCode).toBe('invalid_warehouse');
  });

  describe('criterio 13: edición y versión', () => {
    it('editar una orden autorizada → 409 invalid_document_state', async () => {
      const order = await createAuthorizedOrder(server, token, body([await line()]));
      const res = await put(`/purchase-orders/${order.id}`)
        .send(body([await line()]))
        .expect(409);
      expect(res.body.errorCode).toBe('invalid_document_state');
    });

    it('autorizar con una versión vieja → 409 purchase_order_changed y la orden sigue en borrador', async () => {
      const order = await createDraft(server, token, body([await line()]));
      await put(`/purchase-orders/${order.id}`).send(body([await line()])).expect(200);
      const res = await authorizeOrder(server, token, order.id, 1).expect(409);
      expect(res.body.errorCode).toBe('purchase_order_changed');
      const detail = await get(`/purchase-orders/${order.id}`).expect(200);
      expect(detail.body).toMatchObject({ status: 'draft', version: 2 });
      const ok = await authorizeOrder(server, token, order.id, 2).expect(200);
      expect(ok.body).toMatchObject({ status: 'authorized' });
      expect(ok.body.authorizedBy).not.toBeNull();
      expect(ok.body.authorizedAt).not.toBeNull();
    });
  });

  describe('autorizar con el catálogo cambiado', () => {
    async function twoVariantProduct() {
      return createProduct(server, adminToken, {
        unitId: pza,
        taxProfile: 'IVA_16',
        variants: [{}, {}],
      });
    }

    it('variante desactivada → 409 invalid_variant con line y la orden sigue en borrador', async () => {
      const product = await twoVariantProduct();
      const order = await createDraft(
        server,
        token,
        body([
          await line(),
          { variantId: product.variants[1].id, quantity: '1', unitCost: '1.0000' },
        ]),
      );
      await post(`/variants/${product.variants[1].id}/deactivate`, adminToken).expect(200);
      const res = await authorizeOrder(server, token, order.id, 1).expect(409);
      expect(res.body).toMatchObject({ errorCode: 'invalid_variant', line: 2 });
      expect((await get(`/purchase-orders/${order.id}`).expect(200)).body).toMatchObject({
        status: 'draft',
        items: [{ isActive: true }, { isActive: false }],
      });
    });

    it('solo el producto desactivado (variante activa) → 409 invalid_variant con line', async () => {
      const product = await twoVariantProduct();
      const order = await createDraft(
        server,
        token,
        body([{ variantId: product.variants[0].id, quantity: '1', unitCost: '1.0000' }]),
      );
      await post(`/products/${product.id}/deactivate`, adminToken).expect(200);
      const variantRow = await prisma.productVariant.findUniqueOrThrow({
        where: { id: product.variants[0].id },
      });
      expect(variantRow.isActive).toBe(true);
      const res = await authorizeOrder(server, token, order.id, 1).expect(409);
      expect(res.body).toMatchObject({ errorCode: 'invalid_variant', line: 1 });
      expect((await get(`/purchase-orders/${order.id}`).expect(200)).body.status).toBe('draft');
      // Y en un borrador nuevo es 400.
      const draft = await post('/purchase-orders')
        .send(body([{ variantId: product.variants[0].id, quantity: '1', unitCost: '1.0000' }]))
        .expect(400);
      expect(draft.body).toMatchObject({ errorCode: 'invalid_variant', line: 1 });
    });

    it('al autorizar se vuelve a fotografiar el SKU y el nombre, no el perfil de IVA', async () => {
      const v = await variant('IVA_16');
      const order = await createDraft(
        server,
        token,
        body([{ variantId: v.id, quantity: '1', unitCost: '10.0000' }]),
      );
      await prisma.productVariant.update({
        where: { id: v.id },
        data: { sku: `${v.sku}-N` },
      });
      await prisma.product.update({
        where: { id: v.productId },
        data: { taxProfile: 'IVA_8' },
      });
      const res = await authorizeOrder(server, token, order.id, 1).expect(200);
      expect(res.body.items[0]).toMatchObject({
        sku: `${v.sku}-N`,
        taxProfile: 'IVA_16',
        taxAmount: '1.60',
      });
    });
  });

  it('criterio 12 (AC-007): crear, autorizar y cancelar no mueven existencias', async () => {
    const a = await variant();
    const b = await variant();
    await stockIn(server, adminToken, principal, [
      { variantId: a.id, quantity: '10', unitCost: '12.0000' },
      { variantId: b.id, quantity: '5', unitCost: '3.0000' },
    ]);
    const snapshot = async () => ({
      balances: (
        await prisma.inventory.findMany({
          where: { organizationId: org.id, variantId: { in: [a.id, b.id] } },
          orderBy: { variantId: 'asc' },
        })
      ).map((r) => [
        r.variantId,
        r.onHand.toFixed(3),
        r.averageCost?.toFixed(4),
        r.lastMovementSeq,
      ]),
      movements: await prisma.inventoryMovement.count({
        where: { organizationId: org.id },
      }),
    });
    const before = await snapshot();
    const items = [
      { variantId: a.id, quantity: '4', unitCost: '20.0000' },
      { variantId: b.id, quantity: '6', unitCost: '1.0000' },
    ];
    const authorized = await createAuthorizedOrder(server, token, body(items));
    const draft = await createDraft(server, token, body(items));
    await reasonCommand(server, token, authorized.id, 'cancel').expect(200);
    await reasonCommand(server, token, draft.id, 'cancel').expect(200);
    expect(await snapshot()).toEqual(before);
  });

  describe('criterio 16: cierre manual', () => {
    it('con A recibida 4 de 10 → closed con 6 no recibidas y sin movimiento; recibir después → 409', async () => {
      const order = await createAuthorizedOrder(server, token, body([await line('10', '2.0000')]));
      const [item] = order.items;
      await receiveOrder(server, token, order.id, [[item.id, '4']]).expect(200);
      const movements = () =>
        prisma.inventoryMovement.count({ where: { organizationId: org.id } });
      const before = await movements();
      const noReason = await reasonCommand(server, token, order.id, 'close', ' ').expect(400);
      expect(noReason.body.errorCode).toBe('validation_failed');
      const closed = await reasonCommand(server, token, order.id, 'close', 'El proveedor ya no surte').expect(200);
      expect(closed.body).toMatchObject({
        status: 'closed',
        closeReason: 'El proveedor ya no surte',
        items: [{ receivedQuantity: '4', notReceivedQuantity: '6', pendingQuantity: '0' }],
      });
      expect(closed.body.closedBy).not.toBeNull();
      expect(await movements()).toBe(before);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'purchase_orders.closed', entityId: order.id },
      });
      expect(audit.metadata).toMatchObject({
        notReceived: [{ line: 1, sku: item.sku, quantity: '6' }],
      });
      const late = await receiveOrder(server, token, order.id, [[item.id, '1']]).expect(409);
      expect(late.body.errorCode).toBe('invalid_document_state');
      expect(late.body.message).toContain('cerrada');
    });

    it('cancelar una parcialmente recibida → 409 invalid_document_state', async () => {
      const order = await createAuthorizedOrder(server, token, body([await line('10', '2.0000')]));
      await receiveOrder(server, token, order.id, [[order.items[0].id, '1']]).expect(200);
      const res = await reasonCommand(server, token, order.id, 'cancel').expect(409);
      expect(res.body.errorCode).toBe('invalid_document_state');
    });

    it('criterio 12 (AC-007): cerrar no mueve existencias', async () => {
      const order = await createAuthorizedOrder(server, token, body([await line('10', '2.0000')]));
      const [item] = order.items;
      await receiveOrder(server, token, order.id, [[item.id, '3']]).expect(200);
      const snapshot = async () => {
        const row = await prisma.inventory.findUniqueOrThrow({
          where: {
            organizationId_variantId_warehouseId: {
              organizationId: org.id,
              variantId: item.variantId,
              warehouseId: principal,
            },
          },
        });
        return [row.onHand.toFixed(3), row.averageCost?.toFixed(4), row.lastMovementSeq];
      };
      const before = await snapshot();
      await reasonCommand(server, token, order.id, 'close').expect(200);
      expect(await snapshot()).toEqual(before);
    });
  });

  describe('criterio 17: cancelar', () => {
    it('un borrador y una autorizada sin recepciones → cancelled con motivo; cerrar una autorizada → 409', async () => {
      const draft = await createDraft(server, token, body([await line()]));
      const c1 = await reasonCommand(server, token, draft.id, 'cancel', '  Ya no se necesita  ').expect(200);
      expect(c1.body).toMatchObject({
        status: 'cancelled',
        cancelReason: 'Ya no se necesita',
        authorizedBy: null,
      });
      expect(c1.body.cancelledBy).not.toBeNull();
      const authorized = await createAuthorizedOrder(server, token, body([await line()]));
      const close = await reasonCommand(server, token, authorized.id, 'close').expect(409);
      expect(close.body.errorCode).toBe('invalid_document_state');
      const c2 = await reasonCommand(server, token, authorized.id, 'cancel').expect(200);
      expect(c2.body).toMatchObject({ status: 'cancelled' });
      expect(c2.body.authorizedBy).not.toBeNull();
      // Una cancelada no se vuelve a cancelar ni a autorizar.
      const again = await reasonCommand(server, token, authorized.id, 'cancel').expect(409);
      expect(again.body.errorCode).toBe('invalid_document_state');
      expect(again.body.message).toContain('cancelada');
    });

    it('sin motivo → 400 validation_failed', async () => {
      const draft = await createDraft(server, token, body([await line()]));
      for (const reason of ['', '   ']) {
        const res = await reasonCommand(server, token, draft.id, 'cancel', reason).expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
      const missing = await post(`/purchase-orders/${draft.id}/cancel`)
        .set('Idempotency-Key', newKey())
        .send({})
        .expect(400);
      expect(missing.body.errorCode).toBe('validation_failed');
    });
  });

  it('criterio 18: el historial muestra cada transición con usuario, fecha y motivo, y cada una está en audit_logs', async () => {
    const draft = await createDraft(server, token, body([await line()]));
    const authorized = await authorizeOrder(server, token, draft.id, 1).expect(200);
    const cancelled = await reasonCommand(server, token, draft.id, 'cancel', 'Duplicada').expect(200);
    const history = (cancelled.body as PurchaseOrderDetail).history;
    expect(history.map((h) => [h.fromStatus, h.status, h.reason])).toEqual([
      [null, 'draft', null],
      ['draft', 'authorized', null],
      ['authorized', 'cancelled', 'Duplicada'],
    ]);
    for (const h of history) {
      expect(h.actor).toMatchObject({ id: expect.any(String), username: expect.any(String) });
      expect(Date.parse(h.at)).not.toBeNaN();
    }
    expect(history[1].at).toBe(authorized.body.authorizedAt);
    for (const action of [
      'purchase_orders.created',
      'purchase_orders.authorized',
      'purchase_orders.cancelled',
    ]) {
      expect(await countAudit(prisma, action, draft.id)).toBe(1);
    }
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'purchase_orders.cancelled', entityId: draft.id },
    });
    expect(audit.metadata).toMatchObject({ reason: 'Duplicada', fromStatus: 'authorized' });
  });

  it('criterio 21 (autorizar y cancelar): la misma clave repite sin auditoría nueva; otro cuerpo → 409', async () => {
    const draft = await createDraft(server, token, body([await line()]));
    const key = newKey();
    const first = await authorizeOrder(server, token, draft.id, 1, key).expect(200);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const replay = await authorizeOrder(server, token, draft.id, 1, key).expect(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect(await countAudit(prisma, 'purchase_orders.authorized', draft.id)).toBe(1);
    const reused = await authorizeOrder(server, token, draft.id, 2, key).expect(409);
    expect(reused.body.errorCode).toBe('idempotency_key_reused');

    const cancelKey = newKey();
    await reasonCommand(server, token, draft.id, 'cancel', 'Uno', cancelKey).expect(200);
    const again = await reasonCommand(server, token, draft.id, 'cancel', 'Uno', cancelKey).expect(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await countAudit(prisma, 'purchase_orders.cancelled', draft.id)).toBe(1);
    const other = await reasonCommand(server, token, draft.id, 'cancel', 'Otro', cancelKey).expect(409);
    expect(other.body.errorCode).toBe('idempotency_key_reused');
    // Sin clave → 400.
    const noKey = await post(`/purchase-orders/${draft.id}/cancel`).send({ reason: 'X' }).expect(400);
    expect(noKey.body.errorCode).toBe('validation_failed');
  });

  it('criterio 27: la primera orden de matriz en una organización nueva es OC-MATRIZ-000001 y una alta fallida no deja hueco', async () => {
    const fresh = await createOrganization(prisma);
    const freshManager = await createUser(prisma, { organization: fresh, roles: ['manager'] });
    const freshAdmin = await createUser(prisma, { organization: fresh, roles: ['admin'] });
    const freshToken = await tokenFor(server, fresh, freshManager);
    const freshAdminToken = await tokenFor(server, fresh, freshAdmin);
    const freshPza = await unitId(prisma, fresh.id, 'pza');
    const v = await createSellable(server, freshAdminToken, freshPza);
    const s = await createSupplier(server, freshToken);
    const warehouse = await principalWarehouse(prisma, fresh.id);
    const first = await createDraft(
      server,
      freshToken,
      orderBody(s.id, warehouse, [{ variantId: v.id, quantity: '1', unitCost: '1.0000' }]),
    );
    expect(first.folio).toBe('OC-MATRIZ-000001');
    const failed = await request(server)
      .post('/api/v1/purchase-orders')
      .set(bearer(freshToken))
      .send(
        orderBody(s.id, warehouse, [
          { variantId: v.id, quantity: '1', unitCost: '1.0000', discount: { type: 'amount', value: '5.00' } },
        ]),
      )
      .expect(400);
    expect(failed.body.errorCode).toBe('invalid_discount');
    const second = await createDraft(
      server,
      freshToken,
      orderBody(s.id, warehouse, [{ variantId: v.id, quantity: '1', unitCost: '1.0000' }]),
    );
    expect(second.folio).toBe('OC-MATRIZ-000002');
    await expectReconciled(prisma, fresh.id);
  });

  it('criterio 28: desactivar el almacén destino (nuevo, sin existencia, no predeterminado) de una orden autorizada → 409', async () => {
    const target = await createWarehouse(server, adminToken, org.branchId, `oc-${Date.now() % 100000}`);
    expect(target.isDefault).toBe(false);
    const order = await createAuthorizedOrder(
      server,
      token,
      orderBody(supplierId, target.id, [await line()]),
    );
    const res = await post(`/warehouses/${target.id}/deactivate`, adminToken).expect(409);
    expect(res.body.errorCode).toBe('warehouse_has_open_purchase_orders');
    await reasonCommand(server, token, order.id, 'cancel').expect(200);
    await post(`/warehouses/${target.id}/deactivate`, adminToken).expect(200);
  });

  it('listado: filtros de estado, proveedor, folio y origen; 404 de una orden inexistente', async () => {
    const other = await createSupplier(server, token);
    const order = await createDraft(
      server,
      token,
      orderBody(other.id, principal, [await line()]),
    );
    const bySupplier = await get(`/purchase-orders?supplierId=${other.id}`).expect(200);
    expect(bySupplier.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(bySupplier.body.items[0]).toMatchObject({
      id: order.id,
      status: 'draft',
      itemCount: 1,
      supplier: { id: other.id, legalName: other.legalName },
      warehouse: { id: principal },
      branch: { code: 'matriz' },
      earliestDueDate: null,
    });
    const byFolio = await get(
      `/purchase-orders?folio=${order.folio.toLowerCase()}`,
    ).expect(200);
    expect(byFolio.body.items.map((i: { id: string }) => i.id)).toEqual([order.id]);
    const byStatus = await get(
      `/purchase-orders?status=authorized,cancelled&supplierId=${other.id}`,
    ).expect(200);
    expect(byStatus.body.total).toBe(0);
    const direct = await get('/purchase-orders?origin=direct').expect(200);
    expect(direct.body.items.every((i: { origin: string }) => i.origin === 'direct')).toBe(true);
    const bad = await get('/purchase-orders?status=abierta').expect(400);
    expect(bad.body.errorCode).toBe('validation_failed');
    const missing = await get('/purchase-orders/0190d0c0-0000-7000-8000-000000000001').expect(404);
    expect(missing.body.errorCode).toBe('purchase_order_not_found');
  });
});
