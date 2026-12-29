import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import { InventoryLedgerService } from '../src/modules/inventory/inventory-ledger.service.js';
import type {
  KardexPage,
  ProductStock,
  StockEntry,
  StockPage,
  VariantOptionPage,
  VariantStock,
} from '../src/modules/inventory/inventory.types.js';
import { createTestApp } from './support/app.js';
import { bearer, createProduct, tokenFor, unitId } from './support/catalog.js';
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
  stockIn,
} from './support/inventory.js';
import { insertBareSale } from './support/sales.js';

// Consultas: existencias, buscador, kardex y mínimos (design §5.8, §9.2,
// §9.3.2, §9.4; AC 22 y NIT N3).
describe('Inventario: consultas (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let token: string;
  let cashierToken: string;
  let pza: string;
  let kg: string;
  let principal: string;
  let second: string;

  const get = (path: string, t = token) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const put = (path: string, t = token) =>
    request(server).put(`/api/v1${path}`).set(bearer(t));
  const post = (path: string, t = token) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const minimum = (variantId: string, warehouseId: string) =>
    `/inventory/variants/${variantId}/warehouses/${warehouseId}/minimum`;
  const kardexPath = (variantId: string, warehouseId = principal) =>
    `/inventory/variants/${variantId}/warehouses/${warehouseId}/kardex`;

  async function applyAdjustment(
    variantId: string,
    reason: string,
    item: Record<string, unknown>,
  ): Promise<void> {
    const created = await post('/inventory/adjustments').send({
      warehouseId: principal,
      reason,
      items: [{ variantId, ...item }],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const applied = await post(
      `/inventory/adjustments/${created.body.id}/apply`,
    ).set('Idempotency-Key', newKey());
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
  }

  const inventoryRow = (variantId: string, warehouseId: string) =>
    prisma.inventory.findUnique({
      where: {
        organizationId_variantId_warehouseId: {
          organizationId: org.id,
          variantId,
          warehouseId,
        },
      },
    });

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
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

  describe('kardex', () => {
    let variantId: string;

    beforeAll(async () => {
      variantId = (await createVariantFor(server, token, pza)).id;
      await stockIn(server, token, principal, [
        { variantId, quantity: '10', unitCost: '10.0000' },
      ]);
      await applyAdjustment(variantId, 'correction', {
        quantity: '2',
        direction: 'inbound',
        unitCost: '13.0000',
      });
      await applyAdjustment(variantId, 'shrinkage', { quantity: '1' });
      await applyAdjustment(variantId, 'correction', {
        quantity: '3',
        direction: 'outbound',
      });
      await applyAdjustment(variantId, 'correction', {
        quantity: '1',
        direction: 'inbound',
      });
    });

    it('paginado estable en asc y desc; saldo del último renglón = existencia', async () => {
      const pages = async (order: 'asc' | 'desc') => {
        const sequences: number[][] = [];
        let last: KardexPage | undefined;
        for (const page of [1, 2, 3]) {
          const res = await get(
            `${kardexPath(variantId)}?pageSize=2&page=${page}&order=${order}`,
          );
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          last = res.body as KardexPage;
          expect(last.total).toBe(5);
          sequences.push(last.items.map((i) => i.sequence));
        }
        return { sequences, last: last! };
      };
      const asc = await pages('asc');
      expect(asc.sequences).toEqual([[1, 2], [3, 4], [5]]);
      const desc = await pages('desc');
      expect(desc.sequences).toEqual([[5, 4], [3, 2], [1]]);

      const lastRow = asc.last.items.at(-1)!;
      expect(lastRow.onHandAfter).toBe('9');
      expect(asc.last.balance.onHand).toBe('9');
      expect(asc.last.balance.warehouse.id).toBe(principal);
      expect(asc.last).toMatchObject({
        variant: { id: variantId },
        unit: { symbol: 'pza', precision: 0 },
      });
    });

    it('cantidades con signo, documento, actor y costos con el permiso', async () => {
      const res = await get(`${kardexPath(variantId)}?pageSize=5`);
      const page = res.body as KardexPage;
      expect(page.items.map((i) => [i.type, i.direction, i.quantity])).toEqual([
        ['initial_stock', 'inbound', '10'],
        ['adjustment_in', 'inbound', '2'],
        ['adjustment_out', 'outbound', '-1'],
        ['adjustment_out', 'outbound', '-3'],
        ['adjustment_in', 'inbound', '1'],
      ]);
      expect(page.items[0].document).toMatchObject({ type: 'adjustment' });
      expect(page.items[0].document!.folio).toMatch(/^AJ-\d{6}$/);
      expect(page.items[0].actor).not.toBeNull();
      expect(page.items[1]).toMatchObject({
        unitCost: '13.0000',
        averageCostAfter: '10.5000',
      });
      expect(page.balance).toMatchObject({ averageCost: '10.5000' });
    });

    it('el cajero lee el kardex sin claves de costo', async () => {
      const res = await get(kardexPath(variantId), cashierToken);
      expect(res.status).toBe(200);
      const page = res.body as KardexPage;
      expect(Object.keys(page.items[0])).not.toContain('unitCost');
      expect(Object.keys(page.items[0])).not.toContain('averageCostAfter');
      expect(Object.keys(page.balance)).not.toContain('averageCost');
      expect(Object.keys(page.balance)).not.toContain('stockValue');
    });

    it('filtros de tipos y fechas', async () => {
      const byType = await get(`${kardexPath(variantId)}?types=adjustment_out`);
      expect(byType.body.total).toBe(2);
      const two = await get(
        `${kardexPath(variantId)}?types=initial_stock,adjustment_in`,
      );
      expect(two.body.total).toBe(3);

      const hour = 3_600_000;
      const before = new Date(Date.now() - hour).toISOString();
      const after = new Date(Date.now() + hour).toISOString();
      const inRange = await get(kardexPath(variantId)).query({
        from: before,
        to: after,
      });
      expect(inRange.body.total).toBe(5);
      const future = await get(kardexPath(variantId)).query({ from: after });
      expect(future.status).toBe(200);
      expect(future.body.total).toBe(0);
      expect(future.body.balance.onHand).toBe('9');
      const past = await get(kardexPath(variantId)).query({ to: before });
      expect(past.body.total).toBe(0);
    });

    it.each([
      ['from=2026-12-01'],
      ['from=2026-12-01T06:00:00'],
      ['types=robo'],
      ['order=up'],
      ['from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z'],
    ])('query inválida %s → 400 validation_failed', async (query) => {
      const res = await get(`${kardexPath(variantId)}?${query}`);
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('validation_failed');
    });

    it('404 con una variante o un almacén que no existen', async () => {
      const noVariant = await get(kardexPath(randomUUID()));
      expect(noVariant.status).toBe(404);
      expect(noVariant.body.errorCode).toBe('variant_not_found');
      const noWarehouse = await get(kardexPath(variantId, randomUUID()));
      expect(noWarehouse.status).toBe(404);
      expect(noWarehouse.body.errorCode).toBe('warehouse_not_found');
    });
  });

  describe('existencias (AC 22)', () => {
    const suffix = uniqueSuffix();
    const sku = `QRY-${suffix}`.toUpperCase();
    const barcode = `75${parseInt(suffix, 16)}`.padEnd(13, '7');
    let productId: string;
    let red: string;
    let blue: string;
    let other: string;
    let kgVariant: string;

    beforeAll(async () => {
      const product = await createProduct(server, token, {
        unitId: pza,
        name: `Jamón Serrano ${suffix}`,
        variants: [
          { name: 'Rojo', sku, barcodes: [barcode] },
          { name: 'Azul', sku: `${sku}-AZ` },
        ],
      });
      productId = product.id;
      red = product.variants.find((v) => v.name === 'Rojo')!.id;
      blue = product.variants.find((v) => v.name === 'Azul')!.id;
      other = (await createVariantFor(server, token, pza)).id;
      kgVariant = (await createVariantFor(server, token, kg)).id;
      await stockIn(server, token, principal, [
        { variantId: red, quantity: '24', unitCost: '11.5000' },
        { variantId: other, quantity: '3', unitCost: '1.0000' },
        { variantId: kgVariant, quantity: '12.5', unitCost: '28.3000' },
      ]);
      await stockIn(server, token, second, [
        { variantId: red, quantity: '5', unitCost: '12.0000' },
      ]);
    });

    const stock = async (query: Record<string, string | number>) => {
      const res = await get('/inventory/stock').query(query);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as StockPage;
    };

    it('por nombre parcial sin acentos, SKU (prefijo, sin mayúsculas) y código', async () => {
      const byName = await stock({ search: `jamon serr` });
      expect(byName.items.map((i) => [i.variant.id, i.warehouse.code])).toEqual(
        [
          [red, 'principal'],
          [red, 'segundo'],
        ],
      );
      expect(byName.total).toBe(2);
      expect(byName.items[0]).toMatchObject({
        product: { id: productId, name: `Jamón Serrano ${suffix}` },
        variant: { sku },
        unit: { symbol: 'pza', precision: 0 },
        onHand: '24',
        reserved: '0',
        available: '24',
        minimum: null,
        belowMinimum: false,
        averageCost: '11.5000',
        stockValue: '276.00',
      });
      expect(byName.items[0].inventoryId).toEqual(expect.any(String));

      const bySku = await stock({ search: sku.toLowerCase().slice(0, 8) });
      expect(bySku.items.map((i) => i.variant.id)).toEqual([red, red]);
      const byCode = await stock({ search: barcode.slice(0, 6) });
      expect(byCode.items.map((i) => i.variant.id)).toContain(red);
      expect(byCode.items.every((i) => i.variant.id === red)).toBe(true);
    });

    it('search=% y search=_ se buscan como texto: no devuelven todo', async () => {
      const all = await stock({});
      expect(all.total).toBeGreaterThan(3);
      expect((await stock({ search: '%' })).total).toBe(0);
      expect((await stock({ search: '_' })).total).toBe(0);
    });

    it('por almacén, paginado y con el orden p.name, v.name, w.code', async () => {
      const onlySecond = await stock({ warehouseId: second });
      expect(onlySecond.items.map((i) => i.variant.id)).toEqual([red]);
      const page = await stock({ pageSize: 1, page: 2 });
      expect(page).toMatchObject({ page: 2, pageSize: 1 });
      expect(page.items).toHaveLength(1);
      const foreign = await stock({ warehouseId: randomUUID() });
      expect(foreign).toMatchObject({ items: [], total: 0 });
    });

    it('fracciones con la precisión de la unidad', async () => {
      const res = await get(`/inventory/variants/${kgVariant}/stock`);
      const entry = (res.body as VariantStock).warehouses.find(
        (w) => w.warehouse.id === principal,
      )!;
      expect(entry).toMatchObject({ onHand: '12.500', stockValue: '353.75' });
    });

    it('bajo mínimo y nonZero', async () => {
      const res = await put(minimum(red, principal)).send({
        minimumQuantity: '30',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        minimum: '30',
        belowMinimum: true,
        onHand: '24',
      });
      // Fila nueva en 0 con mínimo (sin movimiento): sale sin nonZero, no con nonZero.
      const created = await put(minimum(blue, principal)).send({
        minimumQuantity: '0',
      });
      expect(created.status).toBe(200);

      const below = await stock({ belowMinimum: 'true' });
      expect(below.items.map((i) => [i.variant.id, i.warehouse.id])).toEqual([
        [red, principal],
      ]);
      const product = await stock({ search: `jamon serr` });
      expect(product.items.map((i) => i.variant.id)).toContain(blue);
      const nonZero = await stock({ search: `jamon serr`, nonZero: 'true' });
      expect(nonZero.items.map((i) => i.variant.id)).not.toContain(blue);
      expect(nonZero.total).toBe(2);
    });

    it('negative=true: solo existencias < 0, con isNegative; kardex con el documento de la venta (§12.3)', async () => {
      const variant = (await createVariantFor(server, token, pza)).id;
      const saleId = await insertBareSale(prisma, org, principal);
      const folio = (
        await prisma.sale.findUniqueOrThrow({
          where: { id: saleId },
          select: { folio: true },
        })
      ).folio;
      await prisma.organization.update({
        where: { id: org.id },
        data: { allowNegativeStock: true },
      });
      try {
        await prisma.$transaction((tx) =>
          app.get(InventoryLedgerService).record(tx, {
            organizationId: org.id,
            actorId: null,
            source: { saleId },
            lines: [
              {
                direction: 'outbound',
                type: 'sale',
                variantId: variant,
                warehouseId: principal,
                quantity: new Prisma.Decimal('2'),
              },
            ],
            allowNegative: true,
          }),
        );
      } finally {
        await prisma.organization.update({
          where: { id: org.id },
          data: { allowNegativeStock: false },
        });
      }
      const negative = await stock({ negative: 'true' });
      expect(
        negative.items.map((i) => [i.variant.id, i.onHand, i.isNegative]),
      ).toEqual([[variant, '-2', true]]);
      expect(negative.total).toBe(1);
      const all = await stock({ search: 'jamon serr' });
      expect(all.items.every((i) => i.isNegative === false)).toBe(true);
      const both = await stock({ negative: 'false', search: 'jamon serr' });
      expect(both.total).toBe(all.total);
      const kardex = await get(kardexPath(variant));
      expect(kardex.status, JSON.stringify(kardex.body)).toBe(200);
      expect((kardex.body as KardexPage).items).toMatchObject([
        {
          type: 'sale',
          direction: 'outbound',
          quantity: '-2',
          onHandAfter: '-2',
          document: { type: 'sale', id: saleId, folio },
          unitCost: null,
        },
      ]);
    });
    it('el cajero lee existencias sin claves de costo', async () => {
      const res = await get('/inventory/stock', cashierToken).query({
        search: 'jamon serr',
      });
      expect(res.status).toBe(200);
      for (const item of (res.body as StockPage).items) {
        expect(Object.keys(item)).not.toContain('averageCost');
        expect(Object.keys(item)).not.toContain('stockValue');
      }
    });

    it('query inválida → 400', async () => {
      for (const query of [
        { belowMinimum: 'yes' },
        { negative: 'x' },
        { warehouseId: 'abc' },
        { pageSize: '101' },
        { search: '' },
      ]) {
        const res = await get('/inventory/stock').query(query);
        expect(res.status, JSON.stringify(query)).toBe(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
    });

    it('por variante: una entrada por almacén activo, por code, cero sin fila', async () => {
      const inactive = await createWarehouse(
        server,
        token,
        org.branchId,
        `inactivo-${suffix.slice(0, 4)}`,
      );
      const off = await post(`/warehouses/${inactive.id}/deactivate`);
      expect(off.status).toBe(200);

      const res = await get(`/inventory/variants/${blue}/stock`);
      expect(res.status).toBe(200);
      const body = res.body as VariantStock;
      expect(body.variant.id).toBe(blue);
      expect(body.warehouses.map((w) => w.warehouse.code)).toEqual([
        'principal',
        'segundo',
      ]);
      expect(body.warehouses[1]).toEqual({
        warehouse: expect.objectContaining({ id: second }),
        onHand: '0',
        reserved: '0',
        available: '0',
        minimum: null,
        belowMinimum: false,
        isNegative: false,
        updatedAt: null,
        averageCost: null,
        stockValue: '0.00',
      } satisfies StockEntry);

      const missing = await get(`/inventory/variants/${randomUUID()}/stock`);
      expect(missing.status).toBe(404);
      expect(missing.body.errorCode).toBe('variant_not_found');
    });

    it('por producto: todas las variantes en una petición', async () => {
      const res = await get(`/inventory/products/${productId}/stock`);
      expect(res.status).toBe(200);
      const body = res.body as ProductStock;
      expect(body.product.id).toBe(productId);
      expect(body.unit).toEqual({ symbol: 'pza', precision: 0 });
      expect(body.variants.map((v) => v.variant.name)).toEqual([
        'Azul',
        'Rojo',
      ]);
      const redStock = body.variants[1].warehouses.map((w) => [
        w.warehouse.code,
        w.onHand,
      ]);
      expect(redStock).toEqual([
        ['principal', '24'],
        ['segundo', '5'],
      ]);
      const missing = await get(`/inventory/products/${randomUUID()}/stock`);
      expect(missing.status).toBe(404);
      expect(missing.body.errorCode).toBe('product_not_found');
    });

    it('buscador por almacén: existencia del almacén, 0 sin fila, código principal e inactivas', async () => {
      const path = `/inventory/warehouses/${second}/variants`;
      const res = await get(path).query({ search: 'jamon serr' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const body = res.body as VariantOptionPage;
      expect(body.items.map((i) => [i.variant.name, i.onHand])).toEqual([
        ['Azul', '0'],
        ['Rojo', '5'],
      ]);
      expect(body.items[1]).toMatchObject({
        primaryBarcode: barcode,
        available: '5',
        averageCost: '12.0000',
      });
      expect(body.items[0].primaryBarcode).toBeNull();
      expect(body.items[0].averageCost).toBeNull();

      await prisma.productVariant.update({
        where: { id: blue },
        data: { isActive: false },
      });
      try {
        const active = await get(path).query({ search: 'jamon serr' });
        expect(
          active.body.items.map(
            (i: { variant: { id: string } }) => i.variant.id,
          ),
        ).toEqual([red]);
        const all = await get(path).query({
          search: 'jamon serr',
          includeInactive: 'true',
        });
        expect(all.body.total).toBe(2);
      } finally {
        await prisma.productVariant.update({
          where: { id: blue },
          data: { isActive: true },
        });
      }

      const hidden = await get(path, cashierToken).query({
        search: 'jamon serr',
      });
      expect(Object.keys(hidden.body.items[0])).not.toContain('averageCost');
      expect((await get(path).query({ search: '%' })).body.total).toBe(0);

      const missing = await get(
        `/inventory/warehouses/${randomUUID()}/variants`,
      );
      expect(missing.status).toBe(404);
      expect(missing.body.errorCode).toBe('warehouse_not_found');
    });
  });

  describe('mínimos (§5.8)', () => {
    it('crea la fila sin movimiento, audita y no repite la auditoría con el mismo valor', async () => {
      const v = await createVariantFor(server, token, kg);
      const res = await put(minimum(v.id, principal)).send({
        minimumQuantity: '5',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        warehouse: { id: principal },
        onHand: '0.000',
        minimum: '5.000',
        belowMinimum: true,
        averageCost: null,
        stockValue: '0.00',
      });
      expect(res.body.updatedAt).toEqual(expect.any(String));
      const row = await inventoryRow(v.id, principal);
      expect(row).toMatchObject({ lastMovementSeq: 0 });
      expect(row!.minimumQuantity!.toFixed(3)).toBe('5.000');
      expect(
        await prisma.inventoryMovement.count({ where: { variantId: v.id } }),
      ).toBe(0);
      expect(await countAudit(prisma, 'inventories.minimum_set', row!.id)).toBe(
        1,
      );
      const log = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'inventories.minimum_set', entityId: row!.id },
      });
      expect(log.metadata).toEqual({
        variantId: v.id,
        warehouseId: principal,
        before: null,
        after: '5.000',
      });

      const same = await put(minimum(v.id, principal)).send({
        minimumQuantity: '5.000',
      });
      expect(same.status).toBe(200);
      expect(same.body.updatedAt).toBe(res.body.updatedAt);
      expect(await countAudit(prisma, 'inventories.minimum_set', row!.id)).toBe(
        1,
      );

      const cleared = await put(minimum(v.id, principal)).send({
        minimumQuantity: null,
      });
      expect(cleared.status).toBe(200);
      expect(cleared.body).toMatchObject({
        minimum: null,
        belowMinimum: false,
      });
      expect(await countAudit(prisma, 'inventories.minimum_set', row!.id)).toBe(
        2,
      );
    });

    it('N3: null sin fila → 200 en cero con updatedAt null y sin fila nueva', async () => {
      const v = await createVariantFor(server, token, pza);
      const res = await put(minimum(v.id, second)).send({
        minimumQuantity: null,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({
        warehouse: expect.objectContaining({ id: second, code: 'segundo' }),
        onHand: '0',
        reserved: '0',
        available: '0',
        minimum: null,
        belowMinimum: false,
        isNegative: false,
        updatedAt: null,
        averageCost: null,
        stockValue: '0.00',
      });
      expect(await inventoryRow(v.id, second)).toBeNull();
    });

    it('ids de la ruta en mayúsculas (N2)', async () => {
      const v = await createVariantFor(server, token, pza);
      const res = await put(
        minimum(v.id.toUpperCase(), second.toUpperCase()),
      ).send({ minimumQuantity: '2' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        minimum: '2',
        warehouse: { id: second },
      });
      expect(
        (await inventoryRow(v.id, second))!.minimumQuantity!.toFixed(0),
      ).toBe('2');
    });

    it('precisión: 400 invalid_quantity_precision con sku y sin line', async () => {
      const v = await createVariantFor(server, token, pza);
      const res = await put(minimum(v.id, principal)).send({
        minimumQuantity: '1.5',
      });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: `${v.sku}: la unidad pza admite hasta 0 decimales`,
        errorCode: 'invalid_quantity_precision',
        sku: v.sku,
      });
      const k = await createVariantFor(server, token, kg);
      const fraction = await put(minimum(k.id, principal)).send({
        minimumQuantity: '1.2505',
      });
      expect(fraction.status).toBe(400);
      expect(fraction.body.errorCode).toBe('invalid_quantity_precision');
    });

    it('cuerpo inválido 400, ids ajenos 404 y almacén inactivo 409', async () => {
      const v = await createVariantFor(server, token, pza);
      for (const body of [
        {},
        { minimumQuantity: 5 },
        { minimumQuantity: '-1' },
      ]) {
        const res = await put(minimum(v.id, principal)).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
      const noVariant = await put(minimum(randomUUID(), principal)).send({
        minimumQuantity: '1',
      });
      expect(noVariant.status).toBe(404);
      expect(noVariant.body.errorCode).toBe('variant_not_found');
      const noWarehouse = await put(minimum(v.id, randomUUID())).send({
        minimumQuantity: '1',
      });
      expect(noWarehouse.status).toBe(404);
      expect(noWarehouse.body.errorCode).toBe('warehouse_not_found');

      const closed = await createWarehouse(
        server,
        token,
        org.branchId,
        `cerrado-${uniqueSuffix().slice(0, 4)}`,
      );
      expect((await post(`/warehouses/${closed.id}/deactivate`)).status).toBe(
        200,
      );
      const inactive = await put(minimum(v.id, closed.id)).send({
        minimumQuantity: '1',
      });
      expect(inactive.status).toBe(409);
      expect(inactive.body.errorCode).toBe('invalid_warehouse');
      expect(await inventoryRow(v.id, closed.id)).toBeNull();
    });

    it('el cajero no fija mínimos (403)', async () => {
      const v = await createVariantFor(server, token, pza);
      const res = await put(minimum(v.id, principal), cashierToken).send({
        minimumQuantity: '1',
      });
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('permission_denied');
    });
  });
});
