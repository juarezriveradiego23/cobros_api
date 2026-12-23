import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type {
  AdjustmentDetail,
  OperationResult,
} from '../src/modules/inventory/inventory.types.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import {
  createVariantFor,
  expectReconciled,
  newKey,
  onHand,
  stockIn,
} from './support/inventory.js';

type Result = OperationResult<AdjustmentDetail>;

// Ajustes (design §5.5, §8, §9.2–§9.7, §11; AC 12–16 y 18 por la API).
describe('Inventario: ajustes (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let token: string;
  let cashierToken: string;
  let otherToken: string;
  let pza: string;
  let kg: string;
  let warehouseId: string;

  const post = (path: string, t = token) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const put = (path: string, t = token) =>
    request(server).put(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t = token) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const apply = (id: string, key = newKey(), t = token) =>
    post(`/inventory/adjustments/${id}/apply`, t).set('Idempotency-Key', key);

  /** Borrador que debe responder 201. */
  async function draft(
    body: Record<string, unknown>,
    t = token,
  ): Promise<AdjustmentDetail> {
    const res = await post('/inventory/adjustments', t).send({
      warehouseId,
      ...body,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as AdjustmentDetail;
  }
  /** Borrador y aplicación que deben responder bien. */
  async function applied(body: Record<string, unknown>): Promise<Result> {
    const adjustment = await draft(body);
    const res = await apply(adjustment.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Result;
  }
  const variant = (unit = pza) => createVariantFor(server, token, unit);
  const movementCount = (adjustmentId: string) =>
    prisma.inventoryMovement.count({ where: { adjustmentId } });
  const status = async (id: string) =>
    (
      await prisma.stockAdjustment.findUniqueOrThrow({
        where: { id },
        select: { status: true },
      })
    ).status;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    token = await tokenFor(server, org, admin);
    cashierToken = await tokenFor(server, org, cashier);
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
    pza = await unitId(prisma, org.id, 'pza');
    kg = await unitId(prisma, org.id, 'kg');
    warehouseId = (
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
    await expectReconciled(prisma, otherOrg.id);
    await app.close();
    await prisma.$disconnect();
  });

  describe('AC 13: costo promedio por la API (casos 2, 4 y 7 de §5.2)', () => {
    it.each([
      ['2', 'pza', '3', '10.0000', '4', '11.0000', '7', '10.5714'],
      ['4', 'kg', '2.500', '80.0000', '1.250', '92.0000', '3.750', '84.0000'],
      ['7', 'pza', '3', '12.0000', '2', '10.5714', '5', '11.4286'],
    ])(
      'caso %s (%s): %s a %s + entrada %s a %s → %s a %s',
      async (_case, unit, q0, c0, q1, c1, onHandAfter, average) => {
        const v = await variant(unit === 'kg' ? kg : pza);
        await stockIn(server, token, warehouseId, [
          { variantId: v.id, quantity: q0, unitCost: c0 },
        ]);
        const result = await applied({
          reason: 'correction',
          items: [
            {
              variantId: v.id,
              quantity: q1,
              direction: 'inbound',
              unitCost: c1,
            },
          ],
        });
        expect(result.movements).toEqual([
          expect.objectContaining({
            variantId: v.id,
            warehouseId,
            sequence: 2,
            type: 'adjustment_in',
            quantity: q1,
            onHandAfter,
            line: 1,
            unitCost: c1,
            averageCostAfter: average,
          }),
        ]);
        expect(result.balances).toEqual([
          {
            variantId: v.id,
            warehouseId,
            onHand: onHandAfter,
            averageCost: average,
          },
        ]);
        expect(result.document).toMatchObject({ status: 'applied' });
        expect(result.document.items[0]).toMatchObject({
          quantity: q1,
          onHandAfter,
          unitCost: c1,
          appliedUnitCost: c1,
          currentOnHand: null,
        });
      },
    );
  });

  describe('AC 14: precisión y formato de cantidades', () => {
    it('pza "1.5" → 400 invalid_quantity_precision con line y sku', async () => {
      const v = await variant();
      const res = await post('/inventory/adjustments')
        .send({
          warehouseId,
          reason: 'shrinkage',
          items: [{ variantId: v.id, quantity: '1.5' }],
        })
        .expect(400);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_quantity_precision',
        line: 1,
        sku: v.sku,
        message: `Partida 1 (${v.sku}): la unidad pza admite hasta 0 decimales`,
      });
    });

    it('kg "1.2505" → 400; "1.25" se acepta y sale "1.250"', async () => {
      const v = await variant(kg);
      const bad = await post('/inventory/adjustments')
        .send({
          warehouseId,
          reason: 'shrinkage',
          items: [{ variantId: v.id, quantity: '1.2505' }],
        })
        .expect(400);
      expect(bad.body.errorCode).toBe('invalid_quantity_precision');
      const ok = await draft({
        reason: 'shrinkage',
        items: [{ variantId: v.id, quantity: '1.25' }],
      });
      expect(ok.items[0]).toMatchObject({
        quantity: '1.250',
        direction: 'outbound',
        unit: { symbol: 'kg', precision: 3 },
        currentOnHand: '0.000',
      });
    });

    it.each([[5], ['abc'], ['-1'], ['01'], ['0'], ['10000000']])(
      'quantity %j → 400 validation_failed',
      async (quantity) => {
        const v = await variant();
        const res = await post('/inventory/adjustments')
          .send({
            warehouseId,
            reason: 'shrinkage',
            items: [{ variantId: v.id, quantity }],
          })
          .expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      },
    );
  });

  describe('reglas del documento', () => {
    it('reglas por motivo → 400 validation_failed con la partida', async () => {
      const v = await variant();
      const direction = await post('/inventory/adjustments')
        .send({
          warehouseId,
          reason: 'shrinkage',
          items: [{ variantId: v.id, quantity: '1', direction: 'outbound' }],
        })
        .expect(400);
      expect(direction.body).toMatchObject({
        errorCode: 'validation_failed',
        message: ['Partida 1: el motivo merma no admite direction'],
      });
      const cost = await post('/inventory/adjustments')
        .send({
          warehouseId,
          reason: 'initial_stock',
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(400);
      expect(cost.body.message).toEqual([
        'Partida 1: el motivo existencia inicial requiere unitCost',
      ]);
    });

    it('variantes repetidas con distinta capitalización → 400', async () => {
      const v = await variant();
      const res = await post('/inventory/adjustments')
        .send({
          warehouseId,
          reason: 'shrinkage',
          items: [
            { variantId: v.id, quantity: '1' },
            { variantId: v.id.toUpperCase(), quantity: '2' },
          ],
        })
        .expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
      expect(res.body.message).toContain(
        'Hay variantes repetidas en las partidas',
      );
    });

    it('almacén o variante de otra organización → 400 invalid_warehouse / invalid_variant (line)', async () => {
      const v = await variant();
      const foreignVariant = await createVariantFor(
        server,
        otherToken,
        await unitId(prisma, otherOrg.id, 'pza'),
      );
      const foreignWarehouse = await prisma.warehouse.findFirstOrThrow({
        where: { organizationId: otherOrg.id },
        select: { id: true },
      });
      const wh = await post('/inventory/adjustments')
        .send({
          warehouseId: foreignWarehouse.id,
          reason: 'shrinkage',
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(400);
      expect(wh.body.errorCode).toBe('invalid_warehouse');
      const va = await post('/inventory/adjustments')
        .send({
          warehouseId,
          reason: 'shrinkage',
          items: [
            { variantId: v.id, quantity: '1' },
            { variantId: foreignVariant.id, quantity: '1' },
          ],
        })
        .expect(400);
      expect(va.body).toMatchObject({ errorCode: 'invalid_variant', line: 2 });
    });

    it('notas: trim, vacío = null, más de 500 → 400', async () => {
      const v = await variant();
      const items = [{ variantId: v.id, quantity: '1' }];
      const empty = await draft({ reason: 'damage', notes: '   ', items });
      expect(empty.notes).toBeNull();
      const trimmed = await draft({ reason: 'damage', notes: ' roto ', items });
      expect(trimmed.notes).toBe('roto');
      const long = await post('/inventory/adjustments')
        .send({ warehouseId, reason: 'damage', notes: 'x'.repeat(501), items })
        .expect(400);
      expect(long.body.errorCode).toBe('validation_failed');
    });
  });

  describe('AC 15: ajuste por conteo', () => {
    async function counted(counted: string, stock = '10') {
      const v = await variant();
      await stockIn(server, token, warehouseId, [
        { variantId: v.id, quantity: stock, unitCost: '10.0000' },
      ]);
      const result = await applied({
        reason: 'physical_count',
        items: [{ variantId: v.id, countedQuantity: counted }],
      });
      return { v, result };
    }

    it('existencia 10, contada 8 → esperada 10, diferencia −2 y salida 2 al promedio', async () => {
      const { v, result } = await counted('8');
      expect(result.document.items[0]).toMatchObject({
        expectedQuantity: '10',
        countedQuantity: '8',
        difference: '-2',
        direction: 'outbound',
        quantity: '2',
        onHandAfter: '8',
        appliedUnitCost: '10.0000',
      });
      expect(result.movements).toEqual([
        expect.objectContaining({
          type: 'adjustment_out',
          quantity: '-2',
          unitCost: '10.0000',
          line: 1,
        }),
      ]);
      expect(result.balances).toEqual([
        { variantId: v.id, warehouseId, onHand: '8', averageCost: '10.0000' },
      ]);
    });

    it('contada 12 → entrada 2 sin cambiar el promedio', async () => {
      const { result } = await counted('12');
      expect(result.document.items[0]).toMatchObject({
        difference: '2',
        direction: 'inbound',
        quantity: '2',
      });
      expect(result.movements[0]).toMatchObject({
        type: 'adjustment_in',
        quantity: '2',
        unitCost: '10.0000',
        averageCostAfter: '10.0000',
      });
      expect(result.balances[0]).toMatchObject({
        onHand: '12',
        averageCost: '10.0000',
      });
    });

    it('sin diferencias: applied, movements [] y balances [], igual al repetir; contada 0 sin fila deja la fila en 0', async () => {
      const same = await variant();
      const fresh = await variant();
      await stockIn(server, token, warehouseId, [
        { variantId: same.id, quantity: '10', unitCost: '10.0000' },
      ]);
      const adjustment = await draft({
        reason: 'physical_count',
        items: [
          { variantId: same.id, countedQuantity: '10' },
          { variantId: fresh.id, countedQuantity: '0' },
        ],
      });
      const key = newKey();
      const first = await apply(adjustment.id, key).expect(200);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      expect(first.body.document.status).toBe('applied');
      expect(first.body.movements).toEqual([]);
      expect(first.body.balances).toEqual([]);
      expect(first.body.document.items).toEqual([
        expect.objectContaining({
          expectedQuantity: '10',
          difference: '0',
          quantity: null,
          direction: null,
          onHandAfter: null,
        }),
        expect.objectContaining({
          expectedQuantity: '0',
          countedQuantity: '0',
          difference: '0',
        }),
      ]);
      expect(await onHand(prisma, org.id, fresh.id, warehouseId)).toBe('0.000');
      const again = await apply(adjustment.id, key).expect(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      expect(await movementCount(adjustment.id)).toBe(0);
    });

    it('conteo mixto: balances solo de las partidas con diferencia, por line', async () => {
      const [a, b, c] = [await variant(), await variant(), await variant()];
      await stockIn(server, token, warehouseId, [
        { variantId: a.id, quantity: '5', unitCost: '2.0000' },
        { variantId: b.id, quantity: '5', unitCost: '3.0000' },
        { variantId: c.id, quantity: '5', unitCost: '4.0000' },
      ]);
      const result = await applied({
        reason: 'physical_count',
        items: [
          { variantId: a.id, countedQuantity: '5' },
          { variantId: b.id, countedQuantity: '3' },
          { variantId: c.id, countedQuantity: '7' },
        ],
      });
      expect(result.movements.map((m) => [m.line, m.type, m.quantity])).toEqual(
        [
          [2, 'adjustment_out', '-2'],
          [3, 'adjustment_in', '2'],
        ],
      );
      expect(result.balances).toEqual([
        { variantId: b.id, warehouseId, onHand: '3', averageCost: '3.0000' },
        { variantId: c.id, warehouseId, onHand: '7', averageCost: '4.0000' },
      ]);
    });

    it('sin promedio y diferencia positiva sin costo → 409 unit_cost_required y sigue en borrador', async () => {
      const v = await variant();
      const adjustment = await draft({
        reason: 'physical_count',
        items: [{ variantId: v.id, countedQuantity: '3' }],
      });
      const res = await apply(adjustment.id).expect(409);
      expect(res.body).toMatchObject({
        errorCode: 'unit_cost_required',
        line: 1,
        sku: v.sku,
      });
      expect(await status(adjustment.id)).toBe('draft');
      expect(
        await prisma.inventoryOperation.count({
          where: { adjustmentId: adjustment.id },
        }),
      ).toBe(0);
      // Con costo capturado sí entra a ese costo.
      await put(`/inventory/adjustments/${adjustment.id}`)
        .send({
          warehouseId,
          reason: 'physical_count',
          items: [
            { variantId: v.id, countedQuantity: '3', unitCost: '7.5000' },
          ],
        })
        .expect(200);
      const ok = await apply(adjustment.id).expect(200);
      expect(ok.body.balances[0]).toMatchObject({
        onHand: '3',
        averageCost: '7.5000',
      });
    });
  });

  it('AC 16: existencia inicial con movimientos → 409 initial_stock_exists', async () => {
    const v = await variant();
    await stockIn(server, token, warehouseId, [
      { variantId: v.id, quantity: '2', unitCost: '5.0000' },
    ]);
    const second = await draft({
      reason: 'initial_stock',
      items: [{ variantId: v.id, quantity: '1', unitCost: '5.0000' }],
    });
    const res = await apply(second.id).expect(409);
    expect(res.body).toMatchObject({
      errorCode: 'initial_stock_exists',
      line: 1,
      sku: v.sku,
    });
    expect(await status(second.id)).toBe('draft');
  });

  describe('AC 18: estados y auditoría', () => {
    it('editar reemplaza las partidas; aplicado no se edita ni se cancela; cada transición audita', async () => {
      const [a, b] = [await variant(), await variant()];
      await stockIn(server, token, warehouseId, [
        { variantId: a.id, quantity: '5', unitCost: '1.0000' },
        { variantId: b.id, quantity: '5', unitCost: '1.0000' },
      ]);
      const adjustment = await draft({
        reason: 'damage',
        items: [{ variantId: a.id, quantity: '1' }],
      });
      expect(adjustment).toMatchObject({
        status: 'draft',
        itemCount: 1,
        folio: expect.stringMatching(/^AJ-\d{6,}$/),
      });
      expect(adjustment.items[0].currentOnHand).toBe('5');
      const edited = await put(`/inventory/adjustments/${adjustment.id}`)
        .send({
          warehouseId,
          reason: 'expiry',
          items: [
            { variantId: b.id, quantity: '2' },
            { variantId: a.id, quantity: '1' },
          ],
        })
        .expect(200);
      expect(edited.body).toMatchObject({ reason: 'expiry', itemCount: 2 });
      expect(
        edited.body.items.map(
          (i: { line: number; variant: { id: string } }) => [
            i.line,
            i.variant.id,
          ],
        ),
      ).toEqual([
        [1, b.id],
        [2, a.id],
      ]);
      const result = (await apply(adjustment.id).expect(200)).body as Result;
      expect(result.document).toMatchObject({
        status: 'applied',
        appliedBy: { username: expect.any(String) },
      });
      expect(result.movements.map((m) => m.line)).toEqual([1, 2]);
      const editApplied = await put(`/inventory/adjustments/${adjustment.id}`)
        .send({
          warehouseId,
          reason: 'expiry',
          items: [{ variantId: a.id, quantity: '1' }],
        })
        .expect(409);
      expect(editApplied.body).toMatchObject({
        errorCode: 'invalid_document_state',
        message: 'El documento está aplicado y no admite esta operación',
      });
      const cancelApplied = await post(
        `/inventory/adjustments/${adjustment.id}/cancel`,
      ).expect(409);
      expect(cancelApplied.body.errorCode).toBe('invalid_document_state');
      for (const action of ['created', 'updated', 'applied']) {
        expect(
          await countAudit(
            prisma,
            `stock_adjustments.${action}`,
            adjustment.id,
          ),
        ).toBe(1);
      }
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'stock_adjustments.applied', entityId: adjustment.id },
      });
      expect(audit.metadata).toMatchObject({
        folio: adjustment.folio,
        reason: 'expiry',
        lines: 2,
        movements: 2,
        items: [
          { sku: b.sku, direction: 'outbound', quantity: '2' },
          { sku: a.sku, direction: 'outbound', quantity: '1' },
        ],
      });
      expect(JSON.stringify(audit.metadata)).not.toMatch(/cost/i);
    });

    it('cancelar un borrador lo deja cancelled sin movimientos; después no se aplica', async () => {
      const v = await variant();
      const adjustment = await draft({
        reason: 'correction',
        items: [
          {
            variantId: v.id,
            quantity: '1',
            direction: 'inbound',
            unitCost: '1.0000',
          },
        ],
      });
      const res = await post(
        `/inventory/adjustments/${adjustment.id}/cancel`,
      ).expect(200);
      expect(res.body).toMatchObject({
        status: 'cancelled',
        cancelledBy: { username: expect.any(String) },
      });
      expect(res.body.cancelledAt).not.toBeNull();
      expect(await movementCount(adjustment.id)).toBe(0);
      expect(
        await countAudit(prisma, 'stock_adjustments.cancelled', adjustment.id),
      ).toBe(1);
      const late = await apply(adjustment.id).expect(409);
      expect(late.body.errorCode).toBe('invalid_document_state');
    });

    it('404 adjustment_not_found con un id de otra organización', async () => {
      const v = await createVariantFor(
        server,
        otherToken,
        await unitId(prisma, otherOrg.id, 'pza'),
      );
      const foreignWarehouse = await prisma.warehouse.findFirstOrThrow({
        where: { organizationId: otherOrg.id },
        select: { id: true },
      });
      const foreign = await post('/inventory/adjustments', otherToken)
        .send({
          warehouseId: foreignWarehouse.id,
          reason: 'damage',
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(201);
      const res = await get(`/inventory/adjustments/${foreign.body.id}`).expect(
        404,
      );
      expect(res.body.errorCode).toBe('adjustment_not_found');
      await apply(foreign.body.id).expect(404);
      await post(`/inventory/adjustments/${foreign.body.id}/cancel`).expect(
        404,
      );
    });
  });

  describe('idempotencia al aplicar (§8)', () => {
    it('misma clave: mismo cuerpo, cabecera solo en la repetición, un solo juego de movimientos y auditoría', async () => {
      const v = await variant();
      await stockIn(server, token, warehouseId, [
        { variantId: v.id, quantity: '5', unitCost: '2.0000' },
      ]);
      const adjustment = await draft({
        reason: 'shrinkage',
        items: [{ variantId: v.id, quantity: '2' }],
      });
      const key = newKey();
      const first = await apply(adjustment.id, key).expect(200);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      expect(first.body).not.toHaveProperty('replayed');
      const again = await apply(
        adjustment.id.toUpperCase(),
        key.toUpperCase(),
      ).expect(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      expect(await movementCount(adjustment.id)).toBe(1);
      expect(
        await countAudit(prisma, 'stock_adjustments.applied', adjustment.id),
      ).toBe(1);
      expect(await onHand(prisma, org.id, v.id, warehouseId)).toBe('3.000');
      // Clave nueva sobre un aplicado.
      const fresh = await apply(adjustment.id).expect(409);
      expect(fresh.body.errorCode).toBe('invalid_document_state');
      // La misma clave en otro documento.
      const other = await draft({
        reason: 'shrinkage',
        items: [{ variantId: v.id, quantity: '1' }],
      });
      const reused = await apply(other.id, key).expect(409);
      expect(reused.body.errorCode).toBe('idempotency_key_reused');
      expect(await status(other.id)).toBe('draft');
    });

    it('sin clave o con una clave inválida → 400 validation_failed', async () => {
      const v = await variant();
      const adjustment = await draft({
        reason: 'damage',
        items: [{ variantId: v.id, quantity: '1' }],
      });
      const missing = await post(
        `/inventory/adjustments/${adjustment.id}/apply`,
      ).expect(400);
      expect(missing.body).toMatchObject({
        errorCode: 'validation_failed',
        message: ['Idempotency-Key es obligatoria y debe ser un UUID'],
      });
      await apply(adjustment.id, 'no-es-uuid').expect(400);
      expect(await status(adjustment.id)).toBe('draft');
    });
  });

  it('AC 12: con allow_negative_stock encendido una salida mayor sigue en 409', async () => {
    const negative = await createOrganization(prisma);
    await prisma.organization.update({
      where: { id: negative.id },
      data: { allowNegativeStock: true },
    });
    const admin = await createUser(prisma, {
      organization: negative,
      roles: ['admin'],
    });
    const t = await tokenFor(server, negative, admin);
    const w = await prisma.warehouse.findFirstOrThrow({
      where: { organizationId: negative.id },
      select: { id: true },
    });
    const v = await createVariantFor(
      server,
      t,
      await unitId(prisma, negative.id, 'pza'),
    );
    await stockIn(server, t, w.id, [
      { variantId: v.id, quantity: '2', unitCost: '1.0000' },
    ]);
    const adjustment = await post('/inventory/adjustments', t)
      .send({
        warehouseId: w.id,
        reason: 'shrinkage',
        items: [{ variantId: v.id, quantity: '3' }],
      })
      .expect(201);
    const res = await post(
      `/inventory/adjustments/${adjustment.body.id}/apply`,
      t,
    )
      .set('Idempotency-Key', newKey())
      .expect(409);
    expect(res.body).toMatchObject({
      errorCode: 'insufficient_stock',
      line: 1,
      sku: v.sku,
      available: '2',
    });
    expect(await onHand(prisma, negative.id, v.id, w.id)).toBe('2.000');
    await expectReconciled(prisma, negative.id);
  });

  describe('costos y permisos (§9.7)', () => {
    it('el cajero lee sin claves de costo y no escribe (403)', async () => {
      const v = await variant();
      const adjustment = await draft({
        reason: 'initial_stock',
        items: [{ variantId: v.id, quantity: '1', unitCost: '3.0000' }],
      });
      const res = await get(
        `/inventory/adjustments/${adjustment.id}`,
        cashierToken,
      ).expect(200);
      expect(res.body.items[0]).not.toHaveProperty('unitCost');
      expect(res.body.items[0]).not.toHaveProperty('appliedUnitCost');
      const write = await post('/inventory/adjustments', cashierToken)
        .send({
          warehouseId,
          reason: 'damage',
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(403);
      expect(write.body.errorCode).toBe('permission_denied');
      await apply(adjustment.id, newKey(), cashierToken).expect(403);
    });

    it('inventory.adjust sin inventory.read_costs: unitCost → 403 y nada guardado', async () => {
      const role = await prisma.role.create({
        data: {
          organizationId: org.id,
          code: 'adj_sin_costo',
          name: 'Ajustes sin costo',
        },
      });
      const permissions = await prisma.permission.findMany({
        where: { code: { in: ['inventory.read', 'inventory.adjust'] } },
        select: { id: true },
      });
      await prisma.rolePermission.createMany({
        data: permissions.map((p) => ({
          organizationId: org.id,
          roleId: role.id,
          permissionId: p.id,
        })),
      });
      const user = await createUser(prisma, { organization: org, roles: [] });
      await prisma.userRole.create({
        data: { organizationId: org.id, userId: user.id, roleId: role.id },
      });
      const t = await tokenFor(server, org, user);
      const v = await variant();
      const before = await prisma.stockAdjustment.count({
        where: { organizationId: org.id },
      });
      const res = await post('/inventory/adjustments', t)
        .send({
          warehouseId,
          reason: 'initial_stock',
          items: [{ variantId: v.id, quantity: '1', unitCost: '3.0000' }],
        })
        .expect(403);
      expect(res.body.errorCode).toBe('permission_denied');
      expect(
        await prisma.stockAdjustment.count({
          where: { organizationId: org.id },
        }),
      ).toBe(before);
      await post('/inventory/adjustments', t)
        .send({
          warehouseId,
          reason: 'damage',
          items: [{ variantId: v.id, quantity: '1' }],
        })
        .expect(201);
    });
  });

  describe('listado', () => {
    it('filtra por almacén, estado y motivo, pagina y rechaza fechas sin hora', async () => {
      const res = await get(
        `/inventory/adjustments?warehouseId=${warehouseId}&status=applied&reason=physical_count&pageSize=2`,
      ).expect(200);
      expect(res.body).toMatchObject({ page: 1, pageSize: 2 });
      expect(res.body.total).toBeGreaterThanOrEqual(3);
      expect(res.body.items).toHaveLength(2);
      for (const item of res.body.items) {
        expect(item).toMatchObject({
          status: 'applied',
          reason: 'physical_count',
          warehouse: { id: warehouseId, code: 'principal' },
        });
        expect(item).not.toHaveProperty('items');
      }
      const future = await get(
        '/inventory/adjustments?from=2099-01-01T00:00:00Z',
      ).expect(200);
      expect(future.body).toMatchObject({ items: [], total: 0 });
      const bad = await get('/inventory/adjustments?from=2026-12-01').expect(
        400,
      );
      expect(bad.body.errorCode).toBe('validation_failed');
      const reversed = await get(
        '/inventory/adjustments?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z',
      ).expect(400);
      expect(reversed.body.errorCode).toBe('validation_failed');
    });
  });
});
