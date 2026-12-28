import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import { InventoryLedgerService } from '../src/modules/inventory/inventory-ledger.service.js';
import type {
  OperationResult,
  TransferDetail,
} from '../src/modules/inventory/inventory.types.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
} from './support/fixtures.js';
import {
  createVariantFor,
  createWarehouse,
  expectReconciled,
  newKey,
  onHand,
  stockIn,
} from './support/inventory.js';

type Result = OperationResult<TransferDetail>;

// Transferencias y faltantes (design §5.6, §8, §9.2–§9.7, §11; AC 17, AC 19 y NIT N1).
describe('Inventario: transferencias (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let ledger: InventoryLedgerService;
  let org: TestOrganization;
  let token: string;
  let cashierToken: string;
  let pza: string;
  let sourceId: string;

  const post = (path: string, t = token) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const put = (path: string, t = token) =>
    request(server).put(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t = token) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const send = (id: string, key = newKey()) =>
    post(`/inventory/transfers/${id}/send`).set('Idempotency-Key', key);
  const receive = (
    id: string,
    items: { itemId: string; receivedQuantity: string }[],
    key = newKey(),
  ) =>
    post(`/inventory/transfers/${id}/receive`)
      .set('Idempotency-Key', key)
      .send({ items });

  const variant = () => createVariantFor(server, token, pza);
  const destination = () =>
    createWarehouse(server, token, org.branchId, `d-${uniqueSuffix()}`);

  /** Borrador que debe responder 201. */
  async function draft(
    destinationWarehouseId: string,
    items: { variantId: string; quantity: string }[],
    extra: Record<string, unknown> = {},
  ): Promise<TransferDetail> {
    const res = await post('/inventory/transfers').send({
      sourceWarehouseId: sourceId,
      destinationWarehouseId,
      items,
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as TransferDetail;
  }
  /** Borrador enviado. */
  async function sent(
    destinationWarehouseId: string,
    items: { variantId: string; quantity: string }[],
  ): Promise<Result> {
    const transfer = await draft(destinationWarehouseId, items);
    const res = await send(transfer.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Result;
  }
  const status = async (id: string) =>
    (
      await prisma.stockTransfer.findUniqueOrThrow({
        where: { id },
        select: { status: true },
      })
    ).status;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    ledger = app.get(InventoryLedgerService);
    org = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    token = await tokenFor(server, org, admin);
    cashierToken = await tokenFor(server, org, cashier);
    pza = await unitId(prisma, org.id, 'pza');
    sourceId = (
      await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: { organizationId: org.id, code: 'principal' },
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('AC 19: origen 10 a 10.5714 envía 4 y el destino recibe 3; faltante 1 con valor 10.57', async () => {
    const v = await variant();
    const dest = await destination();
    await stockIn(server, token, sourceId, [
      { variantId: v.id, quantity: '10', unitCost: '10.5714' },
    ]);
    const transfer = await draft(dest.id, [{ variantId: v.id, quantity: '4' }]);
    expect(transfer).toMatchObject({
      folio: expect.stringMatching(/^TR-\d{6,}$/),
      status: 'draft',
      source: { id: sourceId, code: 'principal' },
      destination: { id: dest.id },
      itemCount: 1,
      shortageValueTotal: null,
    });
    expect(transfer.items[0]).toMatchObject({
      line: 1,
      quantity: '4',
      receivedQuantity: null,
      shortageQuantity: null,
      sentUnitCost: null,
    });

    const sendKey = newKey();
    const sentRes = await send(transfer.id, sendKey).expect(200);
    expect(sentRes.headers['idempotent-replayed']).toBeUndefined();
    const sentBody = sentRes.body as Result;
    expect(sentBody.document).toMatchObject({
      status: 'sent',
      sentBy: { username: expect.any(String) },
    });
    expect(sentBody.document.items[0].sentUnitCost).toBe('10.5714');
    expect(sentBody.movements).toEqual([
      expect.objectContaining({
        variantId: v.id,
        warehouseId: sourceId,
        type: 'transfer_out',
        quantity: '-4',
        onHandAfter: '6',
        line: 1,
        unitCost: '10.5714',
        averageCostAfter: '10.5714',
      }),
    ]);
    expect(sentBody.balances).toEqual([
      {
        variantId: v.id,
        warehouseId: sourceId,
        onHand: '6',
        averageCost: '10.5714',
      },
    ]);
    expect(await onHand(prisma, org.id, v.id, sourceId)).toBe('6.000');

    const [item] = sentBody.document.items;
    const receiveKey = newKey();
    const receivedRes = await receive(
      transfer.id,
      [{ itemId: item.id, receivedQuantity: '3' }],
      receiveKey,
    ).expect(200);
    const received = receivedRes.body as Result;
    expect(received.document).toMatchObject({
      status: 'received',
      receivedBy: { username: expect.any(String) },
      shortageValueTotal: '10.57',
    });
    expect(received.document.items[0]).toMatchObject({
      receivedQuantity: '3',
      shortageQuantity: '1',
      sentUnitCost: '10.5714',
      shortageValue: '10.57',
    });
    expect(received.movements).toEqual([
      expect.objectContaining({
        warehouseId: dest.id,
        type: 'transfer_in',
        quantity: '3',
        onHandAfter: '3',
        unitCost: '10.5714',
        averageCostAfter: '10.5714',
      }),
    ]);
    expect(received.balances).toEqual([
      {
        variantId: v.id,
        warehouseId: dest.id,
        onHand: '3',
        averageCost: '10.5714',
      },
    ]);
    expect(await onHand(prisma, org.id, v.id, dest.id)).toBe('3.000');
    expect(await onHand(prisma, org.id, v.id, sourceId)).toBe('6.000');

    // Repeticiones: mismo cuerpo de movimientos; el documento muestra su estado actual.
    const sendAgain = await send(transfer.id.toUpperCase(), sendKey).expect(
      200,
    );
    expect(sendAgain.headers['idempotent-replayed']).toBe('true');
    expect(sendAgain.body.movements).toEqual(sentBody.movements);
    expect(sendAgain.body.balances).toEqual(sentBody.balances);
    expect(sendAgain.body.document.status).toBe('received');
    const receiveAgain = await receive(
      transfer.id,
      [{ itemId: item.id.toUpperCase(), receivedQuantity: '3.000' }],
      receiveKey,
    ).expect(200);
    expect(receiveAgain.headers['idempotent-replayed']).toBe('true');
    expect(receiveAgain.body).toEqual(received);
    expect(
      await prisma.inventoryMovement.count({
        where: { transferId: transfer.id },
      }),
    ).toBe(2);

    for (const action of ['created', 'sent', 'received']) {
      expect(
        await countAudit(prisma, `stock_transfers.${action}`, transfer.id),
      ).toBe(1);
    }
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'stock_transfers.received', entityId: transfer.id },
    });
    expect(audit.metadata).toEqual({
      folio: transfer.folio,
      lines: 1,
      shortageLines: 1,
      shortages: [{ sku: v.sku, quantity: '1' }],
    });

    // El cajero lee sin claves de costo.
    const cashier = await get(
      `/inventory/transfers/${transfer.id}`,
      cashierToken,
    ).expect(200);
    expect(cashier.body).not.toHaveProperty('shortageValueTotal');
    expect(cashier.body.items[0]).not.toHaveProperty('sentUnitCost');
    expect(cashier.body.items[0]).not.toHaveProperty('shortageValue');
  });

  it('AC 13 caso 7: destino 3 a 12.0000 recibe 2 a 10.5714 → promedio 11.4286', async () => {
    const v = await variant();
    const dest = await destination();
    await stockIn(server, token, sourceId, [
      { variantId: v.id, quantity: '10', unitCost: '10.5714' },
    ]);
    await stockIn(server, token, dest.id, [
      { variantId: v.id, quantity: '3', unitCost: '12.0000' },
    ]);
    const result = await sent(dest.id, [{ variantId: v.id, quantity: '2' }]);
    const received = await receive(result.document.id, [
      { itemId: result.document.items[0].id, receivedQuantity: '2' },
    ]).expect(200);
    expect(received.body.balances).toEqual([
      {
        variantId: v.id,
        warehouseId: dest.id,
        onHand: '5',
        averageCost: '11.4286',
      },
    ]);
    expect(received.body.document.shortageValueTotal).toBe('0.00');
  });

  describe('recepción', () => {
    it('recibir más de lo enviado, faltar o sobrar partidas → 400 validation_failed', async () => {
      const [a, b] = [await variant(), await variant()];
      const dest = await destination();
      await stockIn(server, token, sourceId, [
        { variantId: a.id, quantity: '5', unitCost: '1.0000' },
        { variantId: b.id, quantity: '5', unitCost: '1.0000' },
      ]);
      const result = await sent(dest.id, [
        { variantId: a.id, quantity: '2' },
        { variantId: b.id, quantity: '3' },
      ]);
      const [first, second] = result.document.items;
      const more = await receive(result.document.id, [
        { itemId: first.id, receivedQuantity: '3' },
        { itemId: second.id, receivedQuantity: '3' },
      ]).expect(400);
      expect(more.body).toMatchObject({
        errorCode: 'validation_failed',
        message: ['Partida 1: la cantidad recibida (3) supera la enviada (2)'],
      });
      const missing = await receive(result.document.id, [
        { itemId: first.id, receivedQuantity: '2' },
      ]).expect(400);
      expect(missing.body.message).toEqual([
        'Falta la cantidad recibida de la partida 2',
      ]);
      const foreignId = '0193f0a2-7c4e-7b1a-8f00-1a2b3c4d5e6f';
      const foreign = await receive(result.document.id, [
        { itemId: first.id, receivedQuantity: '2' },
        { itemId: second.id, receivedQuantity: '3' },
        { itemId: foreignId, receivedQuantity: '1' },
      ]).expect(400);
      expect(foreign.body.message).toEqual([
        `La partida ${foreignId} no es de esta transferencia`,
      ]);
      const repeated = await receive(result.document.id, [
        { itemId: first.id, receivedQuantity: '2' },
        { itemId: first.id.toUpperCase(), receivedQuantity: '2' },
      ]).expect(400);
      expect(repeated.body.message).toContain('Hay partidas repetidas');
      expect(await status(result.document.id)).toBe('sent');
    });

    it('todo en 0 → received, faltante = enviada, movements [] y balances [], igual al repetir', async () => {
      const v = await variant();
      const dest = await destination();
      await stockIn(server, token, sourceId, [
        { variantId: v.id, quantity: '5', unitCost: '2.0000' },
      ]);
      const result = await sent(dest.id, [{ variantId: v.id, quantity: '2' }]);
      const key = newKey();
      const body = [
        { itemId: result.document.items[0].id, receivedQuantity: '0' },
      ];
      const first = await receive(result.document.id, body, key).expect(200);
      expect(first.body.document).toMatchObject({
        status: 'received',
        shortageValueTotal: '4.00',
      });
      expect(first.body.document.items[0]).toMatchObject({
        receivedQuantity: '0',
        shortageQuantity: '2',
        shortageValue: '4.00',
      });
      expect(first.body.movements).toEqual([]);
      expect(first.body.balances).toEqual([]);
      const again = await receive(result.document.id, body, key).expect(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      expect(await onHand(prisma, org.id, v.id, dest.id)).toBeNull();
      // Otra cantidad con la misma clave es otra operación.
      const changed = await receive(
        result.document.id,
        [{ itemId: result.document.items[0].id, receivedQuantity: '1' }],
        key,
      ).expect(409);
      expect(changed.body.errorCode).toBe('idempotency_key_reused');
      // Clave nueva sobre una recibida.
      const late = await receive(result.document.id, body).expect(409);
      expect(late.body.errorCode).toBe('invalid_document_state');
    });

    it('recibir un borrador → 409 invalid_document_state', async () => {
      const v = await variant();
      const dest = await destination();
      const transfer = await draft(dest.id, [
        { variantId: v.id, quantity: '1' },
      ]);
      const res = await receive(transfer.id, [
        { itemId: transfer.items[0].id, receivedQuantity: '1' },
      ]).expect(409);
      expect(res.body.errorCode).toBe('invalid_document_state');
    });
  });

  describe('estados', () => {
    it('cancelar una enviada → 409; un borrador se cancela sin movimientos', async () => {
      const v = await variant();
      const dest = await destination();
      await stockIn(server, token, sourceId, [
        { variantId: v.id, quantity: '3', unitCost: '1.0000' },
      ]);
      const result = await sent(dest.id, [{ variantId: v.id, quantity: '1' }]);
      const res = await post(
        `/inventory/transfers/${result.document.id}/cancel`,
      ).expect(409);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_document_state',
        message: 'El documento está enviado y no admite esta operación',
      });
      await put(`/inventory/transfers/${result.document.id}`)
        .send({
          sourceWarehouseId: sourceId,
          destinationWarehouseId: dest.id,
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(409);
      const transfer = await draft(dest.id, [
        { variantId: v.id, quantity: '1' },
      ]);
      const cancelled = await post(
        `/inventory/transfers/${transfer.id}/cancel`,
      ).expect(200);
      expect(cancelled.body).toMatchObject({
        status: 'cancelled',
        cancelledBy: { username: expect.any(String) },
      });
      expect(
        await countAudit(prisma, 'stock_transfers.cancelled', transfer.id),
      ).toBe(1);
      await send(transfer.id).expect(409);
      expect(
        await prisma.inventoryMovement.count({
          where: { transferId: transfer.id },
        }),
      ).toBe(0);
    });

    it('editar un borrador reemplaza las partidas y audita updated', async () => {
      const [a, b] = [await variant(), await variant()];
      const dest = await destination();
      const transfer = await draft(dest.id, [
        { variantId: a.id, quantity: '1' },
      ]);
      const res = await put(`/inventory/transfers/${transfer.id}`)
        .send({
          sourceWarehouseId: sourceId,
          destinationWarehouseId: dest.id,
          notes: ' urgente ',
          items: [
            { variantId: b.id, quantity: '2' },
            { variantId: a.id, quantity: '1' },
          ],
        })
        .expect(200);
      expect(res.body).toMatchObject({ notes: 'urgente', itemCount: 2 });
      expect(
        res.body.items.map((i: { line: number; variant: { id: string } }) => [
          i.line,
          i.variant.id,
        ]),
      ).toEqual([
        [1, b.id],
        [2, a.id],
      ]);
      expect(
        await countAudit(prisma, 'stock_transfers.updated', transfer.id),
      ).toBe(1);
    });
  });

  describe('almacenes del documento', () => {
    it('origen = destino → 400 invalid_transfer_warehouses', async () => {
      const v = await variant();
      const res = await post('/inventory/transfers')
        .send({
          sourceWarehouseId: sourceId,
          destinationWarehouseId: sourceId,
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(400);
      expect(res.body.errorCode).toBe('invalid_transfer_warehouses');
    });

    it('NIT N1: el mismo id en mayúsculas y minúsculas → 400 invalid_transfer_warehouses (alta y edición)', async () => {
      const v = await variant();
      const body = {
        sourceWarehouseId: sourceId.toUpperCase(),
        destinationWarehouseId: sourceId.toLowerCase(),
        items: [{ variantId: v.id, quantity: '1' }],
      };
      const res = await post('/inventory/transfers').send(body).expect(400);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_transfer_warehouses',
        message: 'El almacén de origen y el de destino deben ser distintos',
      });
      const dest = await destination();
      const transfer = await draft(dest.id, [
        { variantId: v.id, quantity: '1' },
      ]);
      const edit = await put(`/inventory/transfers/${transfer.id}`)
        .send(body)
        .expect(400);
      expect(edit.body.errorCode).toBe('invalid_transfer_warehouses');
    });

    it('destino inactivo: 400 en el alta y 409 invalid_warehouse al enviar', async () => {
      const v = await variant();
      await stockIn(server, token, sourceId, [
        { variantId: v.id, quantity: '2', unitCost: '1.0000' },
      ]);
      const dest = await destination();
      const transfer = await draft(dest.id, [
        { variantId: v.id, quantity: '1' },
      ]);
      await post(`/warehouses/${dest.id}/deactivate`).expect(200);
      const res = await send(transfer.id).expect(409);
      expect(res.body.errorCode).toBe('invalid_warehouse');
      expect(await onHand(prisma, org.id, v.id, sourceId)).toBe('2.000');
      const created = await post('/inventory/transfers')
        .send({
          sourceWarehouseId: sourceId,
          destinationWarehouseId: dest.id,
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(400);
      expect(created.body.errorCode).toBe('invalid_warehouse');
    });

    it('precisión al guardar: pza "1.5" → 400 invalid_quantity_precision con line', async () => {
      const v = await variant();
      const dest = await destination();
      const res = await post('/inventory/transfers')
        .send({
          sourceWarehouseId: sourceId,
          destinationWarehouseId: dest.id,
          items: [{ variantId: v.id, quantity: '1.5' }],
        })
        .expect(400);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_quantity_precision',
        line: 1,
        sku: v.sku,
      });
    });
  });

  it('AC 17: enviar más que el disponible con reservado → 409 aunque la existencia alcance', async () => {
    const v = await variant();
    const dest = await destination();
    await stockIn(server, token, sourceId, [
      { variantId: v.id, quantity: '5', unitCost: '1.0000' },
    ]);
    await prisma.$transaction((tx) =>
      ledger.reserve(tx, {
        organizationId: org.id,
        variantId: v.id,
        warehouseId: sourceId,
        quantity: new Prisma.Decimal('3'),
      }),
    );
    const transfer = await draft(dest.id, [{ variantId: v.id, quantity: '4' }]);
    const res = await send(transfer.id).expect(409);
    expect(res.body).toMatchObject({
      errorCode: 'insufficient_stock',
      line: 1,
      sku: v.sku,
      available: '2',
    });
    expect(await status(transfer.id)).toBe('draft');
    expect(await onHand(prisma, org.id, v.id, sourceId)).toBe('5.000');
    await prisma.$transaction((tx) =>
      ledger.release(tx, {
        organizationId: org.id,
        variantId: v.id,
        warehouseId: sourceId,
        quantity: new Prisma.Decimal('3'),
      }),
    );
  });

  it('listado: tránsito pendiente por almacén (origen o destino)', async () => {
    const v = await variant();
    const dest = await destination();
    await stockIn(server, token, sourceId, [
      { variantId: v.id, quantity: '1', unitCost: '1.0000' },
    ]);
    const result = await sent(dest.id, [{ variantId: v.id, quantity: '1' }]);
    const res = await get(
      `/inventory/transfers?status=sent&warehouseId=${dest.id}`,
    ).expect(200);
    expect(res.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(res.body.items[0]).toMatchObject({
      id: result.document.id,
      status: 'sent',
      itemCount: 1,
      source: { id: sourceId },
      destination: { id: dest.id },
    });
    const bySource = await get(
      `/inventory/transfers?sourceWarehouseId=${dest.id}`,
    ).expect(200);
    expect(bySource.body.total).toBe(0);
    // Deja el destino recibido para la conciliación.
    await receive(result.document.id, [
      { itemId: result.document.items[0].id, receivedQuantity: '1' },
    ]).expect(200);
  });
});
