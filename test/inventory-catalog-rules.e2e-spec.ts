import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type {
  AdjustmentDetail,
  TransferDetail,
  VariantStock,
} from '../src/modules/inventory/inventory.types.js';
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
  createVariantFor,
  createWarehouse,
  expectReconciled,
  newKey,
  stockIn,
} from './support/inventory.js';

// Reglas del catálogo que dependen del inventario (design §5.9, §5.10, §9.4;
// AC 21 y AC 23).
describe('Inventario: reglas del catálogo (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let token: string;
  let pza: string;
  let kg: string;
  let principal: string;
  let second: string;

  const get = (path: string) =>
    request(server).get(`/api/v1${path}`).set(bearer(token));
  const post = (path: string) =>
    request(server).post(`/api/v1${path}`).set(bearer(token));
  const put = (path: string) =>
    request(server).put(`/api/v1${path}`).set(bearer(token));
  const patch = (path: string) =>
    request(server).patch(`/api/v1${path}`).set(bearer(token));

  /** Unidad nueva de la organización (sin productos). */
  async function createUnit(
    allowsFraction: boolean,
    precision: number,
  ): Promise<string> {
    const code = `u${uniqueSuffix()}`;
    const res = await post('/units').send({
      code,
      name: `Unidad ${code}`,
      symbol: code.slice(0, 10),
      allowsFraction,
      precision,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  }

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    token = await tokenFor(server, org, admin);
    pza = await unitId(prisma, org.id, 'pza');
    kg = await unitId(prisma, org.id, 'kg');
    principal = (
      await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: { organizationId: org.id, code: 'principal' },
        },
        select: { id: true },
      })
    ).id;
    second = (await createWarehouse(server, token, org.branchId, 'segundo')).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  describe('AC 21: unidad bloqueada con movimientos', () => {
    it('cambiar la unidad de un producto con movimientos → 409 unit_change_blocked; sin movimientos → 200', async () => {
      const moved = await createVariantFor(server, token, pza);
      await stockIn(server, token, principal, [
        { variantId: moved.id, quantity: '3', unitCost: '10.0000' },
      ]);
      const blocked = await patch(`/products/${moved.productId}`).send({
        unitId: kg,
      });
      expect(blocked.status).toBe(409);
      expect(blocked.body).toMatchObject({
        errorCode: 'unit_change_blocked',
        message:
          'No se puede cambiar la unidad: el producto ya tiene movimientos de inventario',
      });
      const product = await prisma.product.findUniqueOrThrow({
        where: { id: moved.productId },
      });
      expect(product.unitId).toBe(pza);
      // La misma unidad (aun en mayúsculas) no es un cambio.
      const same = await patch(`/products/${moved.productId}`).send({
        unitId: pza.toUpperCase(),
        name: `Renombrado ${uniqueSuffix()}`,
      });
      expect(same.status, JSON.stringify(same.body)).toBe(200);

      const fresh = await createVariantFor(server, token, pza);
      const allowed = await patch(`/products/${fresh.productId}`).send({
        unitId: kg,
      });
      expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
      expect(allowed.body.unit.id).toBe(kg);
    });

    it('bajar la precisión de una unidad usada → 409 unit_in_use; subirla → 200', async () => {
      const unit = await createUnit(true, 2);
      const v = await createVariantFor(server, token, unit);
      await stockIn(server, token, principal, [
        { variantId: v.id, quantity: '1.25', unitCost: '4.0000' },
      ]);
      for (const body of [
        { precision: 1 },
        { allowsFraction: false, precision: 0 },
      ]) {
        const res = await patch(`/units/${unit}`).send(body);
        expect(res.status, JSON.stringify(body)).toBe(409);
        expect(res.body).toMatchObject({
          errorCode: 'unit_in_use',
          message:
            'No se puede reducir la precisión: hay productos con esta unidad que ya tienen movimientos de inventario',
        });
      }
      const raised = await patch(`/units/${unit}`).send({ precision: 3 });
      expect(raised.status, JSON.stringify(raised.body)).toBe(200);
      expect(raised.body.precision).toBe(3);
      // Otros campos de la unidad usada se siguen editando.
      const renamed = await patch(`/units/${unit}`).send({ name: 'Otra' });
      expect(renamed.status).toBe(200);
    });

    it('una unidad sin movimientos baja su precisión (200)', async () => {
      const unit = await createUnit(true, 3);
      await createVariantFor(server, token, unit);
      const res = await patch(`/units/${unit}`).send({ precision: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
  });

  describe('§9.4: cantidades guardadas con más decimales que la unidad vigente', () => {
    it('borrador y transferencia cancelada de "1.5" tras bajar a precisión 0', async () => {
      const unit = await createUnit(true, 3);
      const v = await createVariantFor(server, token, unit);
      const draft = await post('/inventory/adjustments').send({
        warehouseId: principal,
        reason: 'correction',
        items: [
          {
            variantId: v.id,
            quantity: '1.5',
            direction: 'inbound',
            unitCost: '2.0000',
          },
        ],
      });
      expect(draft.status, JSON.stringify(draft.body)).toBe(201);
      const transfer = await post('/inventory/transfers').send({
        sourceWarehouseId: principal,
        destinationWarehouseId: second,
        items: [{ variantId: v.id, quantity: '1.5' }],
      });
      expect(transfer.status, JSON.stringify(transfer.body)).toBe(201);
      expect(
        (await post(`/inventory/transfers/${transfer.body.id}/cancel`)).status,
      ).toBe(200);

      const lowered = await patch(`/units/${unit}`).send({
        allowsFraction: false,
        precision: 0,
      });
      expect(lowered.status, JSON.stringify(lowered.body)).toBe(200);

      const shown = await get(`/inventory/adjustments/${draft.body.id}`);
      expect((shown.body as AdjustmentDetail).items[0]).toMatchObject({
        quantity: '1.5',
        unit: { precision: 0 },
      });
      const cancelled = await get(`/inventory/transfers/${transfer.body.id}`);
      expect((cancelled.body as TransferDetail).items[0].quantity).toBe('1.5');

      const applied = await post(
        `/inventory/adjustments/${draft.body.id}/apply`,
      ).set('Idempotency-Key', newKey());
      expect(applied.status).toBe(400);
      expect(applied.body).toMatchObject({
        errorCode: 'invalid_quantity_precision',
        line: 1,
        sku: v.sku,
      });
      expect(
        await prisma.inventoryMovement.count({ where: { variantId: v.id } }),
      ).toBe(0);
    });

    it('mínimo "1.500" en kg y cambio a pza: se muestra "1.5" y fijar "1.5" da 400 con sku sin line', async () => {
      const v = await createVariantFor(server, token, kg);
      const minimumPath = `/inventory/variants/${v.id}/warehouses/${principal}/minimum`;
      expect(
        (await put(minimumPath).send({ minimumQuantity: '1.500' })).status,
      ).toBe(200);
      const changed = await patch(`/products/${v.productId}`).send({
        unitId: pza,
      });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);

      const stock = await get(`/inventory/variants/${v.id}/stock`);
      const entry = (stock.body as VariantStock).warehouses.find(
        (w) => w.warehouse.id === principal,
      )!;
      expect(entry).toMatchObject({ minimum: '1.5', onHand: '0' });

      const rejected = await put(minimumPath).send({ minimumQuantity: '1.5' });
      expect(rejected.status).toBe(400);
      expect(rejected.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: `${v.sku}: la unidad pza admite hasta 0 decimales`,
        errorCode: 'invalid_quantity_precision',
        sku: v.sku,
      });
    });
  });

  describe('AC 23: lotes deshabilitados', () => {
    it('tracksLots en el cuerpo → 400 y ausente en las respuestas', async () => {
      const created = await post('/products').send({
        name: `Con lotes ${uniqueSuffix()}`,
        unitId: pza,
        tracksLots: true,
      });
      expect(created.status).toBe(400);
      expect(created.body.errorCode).toBe('validation_failed');

      const v = await createVariantFor(server, token, pza);
      const edited = await patch(`/products/${v.productId}`).send({
        tracksLots: true,
      });
      expect(edited.status).toBe(400);
      expect(edited.body.errorCode).toBe('validation_failed');

      const detail = await get(`/products/${v.productId}`);
      expect(detail.status).toBe(200);
      expect(Object.keys(detail.body)).not.toContain('tracksLots');
      const list = await get('/products').query({ search: v.sku });
      expect(Object.keys(list.body.items[0])).not.toContain('tracksLots');
      const stock = await get(`/inventory/products/${v.productId}/stock`);
      expect(JSON.stringify(stock.body)).not.toContain('tracksLots');
    });
  });
});
