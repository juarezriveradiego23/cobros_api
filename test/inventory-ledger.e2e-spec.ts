import {
  BadRequestException,
  ConflictException,
  HttpException,
  type INestApplication,
} from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import {
  InventoryLedgerService,
  stockKey,
  type LedgerLine,
} from '../src/modules/inventory/inventory-ledger.service.js';
import { createTestApp } from './support/app.js';
import { createProduct, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import { expectReconciled, onHand } from './support/inventory.js';
import { insertBareSale } from './support/sales.js';

const d = (value: string) => new Prisma.Decimal(value);

/** Entrada sin documento con costo (sale_return, tipo reservado; D20 de compras). */
const receipt = (
  variantId: string,
  warehouseId: string,
  quantity: string,
  unitCost?: string,
  line?: number,
): LedgerLine => ({
  direction: 'inbound',
  type: 'sale_return',
  variantId,
  warehouseId,
  quantity: d(quantity),
  ...(unitCost === undefined ? {} : { unitCost: d(unitCost) }),
  ...(line === undefined ? {} : { line }),
});

const sale = (
  variantId: string,
  warehouseId: string,
  quantity: string,
  line?: number,
): LedgerLine => ({
  direction: 'outbound',
  type: 'supplier_return',
  variantId,
  warehouseId,
  quantity: d(quantity),
  ...(line === undefined ? {} : { line }),
});

// InventoryLedgerService dentro de transacciones ajenas (design §6, §13.2):
// atomicidad, recálculo del promedio, reservas, bloqueos repetidos, ids en
// mayúsculas (NIT N2) y el trigger del libro inmutable.
describe('Inventario: InventoryLedgerService (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let ledger: InventoryLedgerService;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let warehouseId: string;
  let token: string;
  let unitPza: string;
  let unitKg: string;

  /** Variante nueva (un producto con una variante) en la organización principal. */
  async function newVariant(
    unit = unitPza,
  ): Promise<{ id: string; sku: string }> {
    const product = await createProduct(app.getHttpServer(), token, {
      unitId: unit,
    });
    const [variant] = product.variants;
    return { id: variant.id, sku: variant.sku };
  }

  const record = (
    lines: LedgerLine[],
    extra: { actorId?: string | null } = {},
  ) =>
    prisma.$transaction((tx) =>
      ledger.record(tx, {
        organizationId: org.id,
        actorId: extra.actorId ?? null,
        source: {},
        lines,
      }),
    );

  const movementCount = (variantId: string) =>
    prisma.inventoryMovement.count({
      where: { organizationId: org.id, variantId },
    });

  async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (e) {
      return e;
    }
    throw new Error('se esperaba un error');
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    ledger = app.get(InventoryLedgerService);
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    token = await tokenFor(app.getHttpServer(), org, admin);
    unitPza = await unitId(prisma, org.id, 'pza');
    unitKg = await unitId(prisma, org.id, 'kg');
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

  it('record y luego throw: sin movimientos ni cambio de saldo (AC 10)', async () => {
    const variant = await newVariant();
    await record([receipt(variant.id, warehouseId, '5', '10.0000')]);
    const before = await movementCount(variant.id);

    await expect(
      prisma.$transaction(async (tx) => {
        await ledger.record(tx, {
          organizationId: org.id,
          actorId: null,
          source: {},
          lines: [sale(variant.id, warehouseId, '2')],
        });
        throw new Error('falla del llamador');
      }),
    ).rejects.toThrow('falla del llamador');

    expect(await movementCount(variant.id)).toBe(before);
    expect(await onHand(prisma, org.id, variant.id, warehouseId)).toBe('5.000');
  });

  it('confirmada: quedan el movimiento y el saldo (AC 10)', async () => {
    const variant = await newVariant();
    const actor = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const { movements, balances } = await record(
      [receipt(variant.id, warehouseId, '5', '12.0000', 1)],
      { actorId: actor.id },
    );
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({
      variantId: variant.id,
      warehouseId,
      sequence: 1,
      type: 'sale_return',
      line: 1,
    });
    expect(movements[0].quantity.toFixed(3)).toBe('5.000');
    expect(balances).toHaveLength(1);
    expect(balances[0].onHand.toFixed(3)).toBe('5.000');
    expect(balances[0].averageCost?.toFixed(4)).toBe('12.0000');
    expect(balances[0].lastMovementSeq).toBe(1);

    const stored = await prisma.inventoryMovement.findFirstOrThrow({
      where: { organizationId: org.id, variantId: variant.id },
    });
    expect(stored.createdById).toBe(actor.id);
    expect(stored.onHandAfter.toFixed(3)).toBe('5.000');
    expect(await onHand(prisma, org.id, variant.id, warehouseId)).toBe('5.000');
  });

  it('lock y luego record sobre las mismas claves: no espera ni cambia updated_at antes del UPDATE', async () => {
    const variant = await newVariant();
    await record([receipt(variant.id, warehouseId, '3', '10.0000')]);
    const stored = await prisma.inventory.findUniqueOrThrow({
      where: {
        organizationId_variantId_warehouseId: {
          organizationId: org.id,
          variantId: variant.id,
          warehouseId,
        },
      },
    });

    const result = await prisma.$transaction(
      async (tx) => {
        const key = stockKey(warehouseId, variant.id);
        const first = await ledger.lock(tx, org.id, [
          { variantId: variant.id, warehouseId },
        ]);
        const second = await ledger.lock(tx, org.id, [
          { variantId: variant.id, warehouseId },
        ]);
        const recorded = await ledger.record(tx, {
          organizationId: org.id,
          actorId: null,
          source: {},
          lines: [sale(variant.id, warehouseId, '1')],
        });
        return {
          first: first.get(key)!.updatedAt,
          second: second.get(key)!.updatedAt,
          after: recorded.balances[0].updatedAt,
        };
      },
      { timeout: 5_000 },
    );
    expect(result.first.getTime()).toBe(stored.updatedAt.getTime());
    expect(result.second.getTime()).toBe(stored.updatedAt.getTime());
    expect(result.after.getTime()).toBeGreaterThanOrEqual(
      stored.updatedAt.getTime(),
    );
    expect(await onHand(prisma, org.id, variant.id, warehouseId)).toBe('2.000');
  });

  it('record con lines: [] lanza Error (bug del llamador)', async () => {
    const error = await rejectionOf(record([]));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(HttpException);
  });

  it('sale_return sin documento suma y recalcula el promedio (AC 11)', async () => {
    const variant = await newVariant();
    await record([receipt(variant.id, warehouseId, '3', '10.0000')]);
    const { movements, balances } = await record([
      receipt(variant.id, warehouseId, '4', '11.0000'),
    ]);
    expect(movements[0].sequence).toBe(2);
    expect(movements[0].unitCost?.toFixed(4)).toBe('11.0000');
    expect(movements[0].averageCostAfter?.toFixed(4)).toBe('10.5714');
    expect(balances[0].onHand.toFixed(3)).toBe('7.000');
    expect(balances[0].averageCost?.toFixed(4)).toBe('10.5714');
    const stored = await prisma.inventoryMovement.findFirstOrThrow({
      where: { id: movements[0].id },
    });
    expect(stored.adjustmentId).toBeNull();
    expect(stored.transferId).toBeNull();
  });

  it('varias líneas con la misma clave se aplican en orden, cada una con su sequence', async () => {
    const variant = await newVariant(unitKg);
    const { movements, balances } = await record([
      receipt(variant.id, warehouseId, '2.500', '80.0000', 1),
      receipt(variant.id, warehouseId, '1.25', '92.0000', 2),
      sale(variant.id, warehouseId, '0.750', 3),
    ]);
    expect(movements.map((m) => [m.line, m.sequence])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(movements[1].averageCostAfter?.toFixed(4)).toBe('84.0000');
    expect(movements[2].quantity.toFixed(3)).toBe('-0.750');
    expect(movements[2].unitCost?.toFixed(4)).toBe('84.0000');
    expect(balances).toHaveLength(1);
    expect(balances[0].onHand.toFixed(3)).toBe('3.000');
  });

  it('errores con partida: precisión, sin costo, existencia insuficiente, variante y almacén', async () => {
    const pza = await newVariant();
    const empty = await newVariant();
    await record([receipt(pza.id, warehouseId, '2', '10.0000')]);

    const precision = (await rejectionOf(
      record([receipt(pza.id, warehouseId, '1.5', '1.0000', 4)]),
    )) as HttpException;
    expect(precision).toBeInstanceOf(BadRequestException);
    expect(precision.getResponse()).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: `Partida 4 (${pza.sku}): la unidad pza admite hasta 0 decimales`,
      errorCode: 'invalid_quantity_precision',
      line: 4,
      sku: pza.sku,
    });

    const noCost = (await rejectionOf(
      record([receipt(empty.id, warehouseId, '1', undefined, 2)]),
    )) as HttpException;
    expect(noCost.getResponse()).toMatchObject({
      statusCode: 409,
      errorCode: 'unit_cost_required',
      line: 2,
      sku: empty.sku,
    });

    const insufficient = (await rejectionOf(
      record([sale(pza.id, warehouseId, '3', 1)]),
    )) as HttpException;
    expect(insufficient).toBeInstanceOf(ConflictException);
    expect(insufficient.getResponse()).toEqual({
      statusCode: 409,
      error: 'Conflict',
      message: `Partida 1 (${pza.sku}): no hay existencia suficiente; disponible 2`,
      errorCode: 'insufficient_stock',
      line: 1,
      sku: pza.sku,
      available: '2',
    });

    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    const foreignProduct = await createProduct(
      app.getHttpServer(),
      await tokenFor(app.getHttpServer(), otherOrg, otherAdmin),
      { unitId: await unitId(prisma, otherOrg.id, 'pza') },
    );
    const invalid = (await rejectionOf(
      record([
        receipt(pza.id, warehouseId, '1', '1.0000', 1),
        receipt(foreignProduct.variants[0].id, warehouseId, '1', '1.0000', 2),
      ]),
    )) as HttpException;
    expect(invalid.getResponse()).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'La partida 2: la variante no existe',
      errorCode: 'invalid_variant',
      line: 2,
    });

    const foreignWarehouse = await prisma.warehouse.findFirstOrThrow({
      where: { organizationId: otherOrg.id },
      select: { id: true },
    });
    const invalidWarehouse = (await rejectionOf(
      record([receipt(pza.id, foreignWarehouse.id, '1', '1.0000', 1)]),
    )) as HttpException;
    expect(invalidWarehouse.getStatus()).toBe(400);
    expect(invalidWarehouse.errorCode).toBe('invalid_warehouse');

    // Nada de lo anterior dejó movimientos.
    expect(await movementCount(pza.id)).toBe(1);
    expect(await movementCount(empty.id)).toBe(0);
  });

  it('reserve más que el disponible 409; disponible = existencia − reservado; release no baja de 0 (AC 17)', async () => {
    const variant = await newVariant();
    await record([receipt(variant.id, warehouseId, '10', '5.0000')]);
    const input = {
      organizationId: org.id,
      variantId: variant.id,
      warehouseId,
    };

    const reserved = await prisma.$transaction((tx) =>
      ledger.reserve(tx, { ...input, quantity: d('7') }),
    );
    expect(reserved.reservedQuantity.toFixed(3)).toBe('7.000');
    expect(reserved.onHand.toFixed(3)).toBe('10.000');

    const tooMuch = (await rejectionOf(
      prisma.$transaction((tx) =>
        ledger.reserve(tx, { ...input, quantity: d('4') }),
      ),
    )) as HttpException;
    expect(tooMuch).toBeInstanceOf(ConflictException);
    expect(tooMuch.getResponse()).toMatchObject({
      errorCode: 'insufficient_stock',
      sku: variant.sku,
      available: '3',
    });

    // Una salida con limit 'available' respeta lo reservado.
    const limited = (await rejectionOf(
      prisma.$transaction((tx) =>
        ledger.record(tx, {
          organizationId: org.id,
          actorId: null,
          source: {},
          lines: [sale(variant.id, warehouseId, '4', 1)],
          limit: 'available',
        }),
      ),
    )) as HttpException;
    expect(limited.getResponse()).toMatchObject({
      errorCode: 'insufficient_stock',
      available: '3',
    });

    const released = await prisma.$transaction((tx) =>
      ledger.release(tx, { ...input, quantity: d('9') }),
    );
    expect(released.reservedQuantity.toFixed(3)).toBe('0.000');
    expect(await movementCount(variant.id)).toBe(1);
  });

  it('NIT N2: ids en mayúsculas → claves y movimientos en minúsculas', async () => {
    const variant = await newVariant();
    const upperVariant = variant.id.toUpperCase();
    const upperWarehouse = warehouseId.toUpperCase();

    const keys = await prisma.$transaction((tx) =>
      ledger.lock(tx, org.id, [
        { variantId: upperVariant, warehouseId: upperWarehouse, line: 2 },
        { variantId: variant.id, warehouseId, line: 1 },
      ]),
    );
    expect([...keys.keys()]).toEqual([stockKey(warehouseId, variant.id)]);
    const locked = keys.get(stockKey(warehouseId, variant.id))!;
    expect(locked.variantId).toBe(variant.id);
    expect(locked.warehouseId).toBe(warehouseId);

    const { movements, balances } = await record([
      receipt(upperVariant, upperWarehouse, '2', '3.0000', 1),
      receipt(variant.id, warehouseId, '1', '3.0000', 2),
    ]);
    expect(
      movements.map((m) => [m.variantId, m.warehouseId, m.sequence]),
    ).toEqual([
      [variant.id, warehouseId, 1],
      [variant.id, warehouseId, 2],
    ]);
    expect(balances).toHaveLength(1);
    expect(balances[0].variantId).toBe(variant.id);
    expect(balances[0].onHand.toFixed(3)).toBe('3.000');
    expect(
      await prisma.inventory.count({
        where: { organizationId: org.id, variantId: variant.id },
      }),
    ).toBe(1);
  });

  describe('ventas (design §12.1)', () => {
    const insertSale = () => insertBareSale(prisma, org, warehouseId);
    const recordSale = (
      saleId: string,
      lines: LedgerLine[],
      allowNegative = false,
    ) =>
      prisma.$transaction((tx) =>
        ledger.record(tx, {
          organizationId: org.id,
          actorId: null,
          source: { saleId },
          lines,
          allowNegative,
        }),
      );
    const saleLine = (variantId: string, quantity: string): LedgerLine => ({
      direction: 'outbound',
      type: 'sale',
      variantId,
      warehouseId,
      quantity: d(quantity),
    });
    const cancellation = (
      variantId: string,
      quantity: string,
      unitCost: string | null,
    ): LedgerLine => ({
      direction: 'inbound',
      type: 'sale_cancellation',
      variantId,
      warehouseId,
      quantity: d(quantity),
      unitCost: unitCost === null ? null : d(unitCost),
    });
    async function setAllowNegative(value: boolean) {
      await prisma.organization.update({
        where: { id: org.id },
        data: { allowNegativeStock: value },
      });
    }

    it('sale o sale_cancellation sin saleId, otro tipo con saleId y unitCost null fuera de sale_cancellation → Error sin escribir', async () => {
      const variant = await newVariant();
      const saleId = await insertSale();
      const errors = [
        await rejectionOf(record([saleLine(variant.id, '1')])),
        await rejectionOf(record([cancellation(variant.id, '1', '1.0000')])),
        await rejectionOf(
          recordSale(saleId, [receipt(variant.id, warehouseId, '1', '1.0000')]),
        ),
        await rejectionOf(
          record([
            {
              direction: 'inbound',
              type: 'sale_return',
              variantId: variant.id,
              warehouseId,
              quantity: d('1'),
              unitCost: null,
            },
          ]),
        ),
      ];
      for (const error of errors) {
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(HttpException);
      }
      expect(await movementCount(variant.id)).toBe(0);
    });

    it('N1 y N10: venta sin promedio deja −2 sin costo; la entrada con costo la resuelve y la cancelación entra al costo resuelto', async () => {
      const variant = await newVariant();
      const saleId = await insertSale();
      await setAllowNegative(true);
      try {
        const sold = await recordSale(
          saleId,
          [saleLine(variant.id, '2')],
          true,
        );
        expect(sold.movements[0].unitCost).toBeNull();
        expect(sold.balances[0].onHand.toFixed(3)).toBe('-2.000');
        expect(sold.balances[0].averageCost).toBeNull();
        expect(sold.resolutions).toEqual([]);
      } finally {
        await setAllowNegative(false);
      }
      const received = await record([
        receipt(variant.id, warehouseId, '5', '15.0000'),
      ]);
      expect(
        received.resolutions.map((r) => [
          r.quantity.toFixed(3),
          r.unitCost.toFixed(4),
          r.amount.toFixed(2),
          r.inboundMovementId,
        ]),
      ).toEqual([['2.000', '15.0000', '30.00', received.movements[0].id]]);
      const { movements, balances, resolutions } = await recordSale(saleId, [
        cancellation(variant.id, '2', null),
      ]);
      expect(movements[0].type).toBe('sale_cancellation');
      expect(movements[0].unitCost?.toFixed(4)).toBe('15.0000');
      expect(movements[0].averageCostAfter?.toFixed(4)).toBe('15.0000');
      expect(balances[0].onHand.toFixed(3)).toBe('5.000');
      expect(resolutions).toEqual([]);
      const stored = await prisma.inventoryMovement.findMany({
        where: { organizationId: org.id, variantId: variant.id, saleId },
        orderBy: { sequence: 'asc' },
        select: { type: true, saleId: true, adjustmentId: true },
      });
      expect(stored).toEqual([
        { type: 'sale', saleId, adjustmentId: null },
        { type: 'sale_cancellation', saleId, adjustmentId: null },
      ]);
    });

    it('N10 sin entrada previa: la cancelación entra sin costo y el promedio sigue en null', async () => {
      const variant = await newVariant();
      const saleId = await insertSale();
      await setAllowNegative(true);
      try {
        await recordSale(saleId, [saleLine(variant.id, '2')], true);
      } finally {
        await setAllowNegative(false);
      }
      const { movements, balances, resolutions } = await recordSale(saleId, [
        cancellation(variant.id, '2', null),
      ]);
      expect(movements[0].unitCost).toBeNull();
      expect(balances[0].onHand.toFixed(3)).toBe('0.000');
      expect(balances[0].averageCost).toBeNull();
      expect(resolutions).toEqual([]);
    });

    it('sin allowNegative (o con el flag apagado) la venta respeta la existencia', async () => {
      const variant = await newVariant();
      const saleId = await insertSale();
      for (const allowNegative of [false, true]) {
        const error = await rejectionOf(
          recordSale(saleId, [saleLine(variant.id, '1')], allowNegative),
        );
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          errorCode: 'insufficient_stock',
        });
      }
      expect(await movementCount(variant.id)).toBe(0);
    });

    it('RF-53: existencia inicial tras vender se admite; con un movimiento que no es de venta, 409', async () => {
      const adjustment = async (n: number) =>
        (
          await prisma.stockAdjustment.create({
            data: {
              organizationId: org.id,
              warehouseId,
              folio: `AJ-9${String(n).padStart(6, '0')}`,
              reason: 'initial_stock',
            },
            select: { id: true },
          })
        ).id;
      const initial = (variantId: string): LedgerLine => ({
        direction: 'inbound',
        type: 'initial_stock',
        variantId,
        warehouseId,
        quantity: d('5'),
        unitCost: d('12.0000'),
      });
      const recordInitial = (adjustmentId: string, variantId: string) =>
        prisma.$transaction((tx) =>
          ledger.record(tx, {
            organizationId: org.id,
            actorId: null,
            source: { adjustmentId },
            lines: [initial(variantId)],
          }),
        );
      const soldOnly = await newVariant();
      const saleId = await insertSale();
      await setAllowNegative(true);
      try {
        await recordSale(saleId, [saleLine(soldOnly.id, '2')], true);
      } finally {
        await setAllowNegative(false);
      }
      const { balances } = await recordInitial(
        await adjustment(1),
        soldOnly.id,
      );
      expect(balances[0].onHand.toFixed(3)).toBe('3.000');
      expect(balances[0].averageCost?.toFixed(4)).toBe('12.0000');

      const withReceipt = await newVariant();
      await record([receipt(withReceipt.id, warehouseId, '1', '1.0000')]);
      const error = await rejectionOf(
        recordInitial(await adjustment(2), withReceipt.id),
      );
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        errorCode: 'initial_stock_exists',
      });
    });
  });

  describe('compras (design de compras §5.10, D20)', () => {
    const purchaseLine = (variantId: string, quantity: string): LedgerLine => ({
      direction: 'inbound',
      type: 'purchase_receipt',
      variantId,
      warehouseId,
      quantity: d(quantity),
      unitCost: d('10.0000'),
    });

    /** Orden parcialmente recibida con una recepción de 2 de 4 pza a 10.0000 IVA_16, insertada a mano. */
    async function insertReceipt(variantId: string): Promise<string> {
      const actor = await createUser(prisma, {
        organization: org,
        roles: ['admin'],
      });
      const variant = await prisma.productVariant.findUniqueOrThrow({
        where: { id: variantId },
        select: {
          sku: true,
          name: true,
          product: {
            select: {
              id: true,
              name: true,
              unit: { select: { code: true, symbol: true, precision: true } },
            },
          },
        },
      });
      const supplier = await prisma.supplier.create({
        data: {
          organizationId: org.id,
          legalName: 'Proveedor del ledger',
          searchText: 'proveedor del ledger',
        },
      });
      const now = new Date();
      const order = await prisma.purchaseOrder.create({
        data: {
          organizationId: org.id,
          branchId: org.branchId,
          warehouseId,
          supplierId: supplier.id,
          folio: 'OC-LEDGER-000001',
          status: 'partially_received',
          lineCount: 1,
          subtotal: d('40.00'),
          discountTotal: d('0.00'),
          taxTotal: d('6.40'),
          total: d('46.40'),
          createdById: actor.id,
          authorizedById: actor.id,
          authorizedAt: now,
          createdAt: now,
        },
      });
      const item = await prisma.purchaseItem.create({
        data: {
          organizationId: org.id,
          purchaseOrderId: order.id,
          lineNumber: 1,
          variantId,
          productId: variant.product.id,
          sku: variant.sku,
          productName: variant.product.name,
          variantName: variant.name,
          unitCode: variant.product.unit.code,
          unitSymbol: variant.product.unit.symbol,
          unitPrecision: variant.product.unit.precision,
          quantity: d('4'),
          unitCost: d('10.0000'),
          taxProfile: 'IVA_16',
          taxRate: d('0.16'),
          grossAmount: d('40.00'),
          discountAmount: d('0.00'),
          netAmount: d('40.00'),
          taxAmount: d('6.40'),
          totalAmount: d('46.40'),
          inventoryUnitCost: d('10.0000'),
          receivedQuantity: d('2'),
        },
      });
      const receipt = await prisma.goodsReceipt.create({
        data: {
          organizationId: org.id,
          branchId: org.branchId,
          warehouseId,
          purchaseOrderId: order.id,
          supplierId: supplier.id,
          folio: 'RC-LEDGER-000001',
          receivedOn: new Date(now.toISOString().slice(0, 10)),
          paymentTerms: 'cash',
          subtotal: d('20.00'),
          discountTotal: d('0.00'),
          taxTotal: d('3.20'),
          total: d('23.20'),
          createdById: actor.id,
        },
      });
      await prisma.goodsReceiptItem.create({
        data: {
          organizationId: org.id,
          goodsReceiptId: receipt.id,
          purchaseOrderId: order.id,
          purchaseItemId: item.id,
          variantId,
          lineNumber: 1,
          quantity: d('2'),
          unitCost: d('10.0000'),
          taxProfile: 'IVA_16',
          taxRate: d('0.16'),
          grossAmount: d('20.00'),
          discountAmount: d('0.00'),
          netAmount: d('20.00'),
          taxAmount: d('3.20'),
          totalAmount: d('23.20'),
        },
      });
      return receipt.id;
    }

    it('purchase_receipt sin goodsReceiptId → Error sin escribir', async () => {
      const variant = await newVariant();
      const error = await rejectionOf(record([purchaseLine(variant.id, '1')]));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(HttpException);
      expect(await movementCount(variant.id)).toBe(0);
    });

    it('purchase_receipt con goodsReceiptId: movimiento con goods_receipt_id y sin otro documento', async () => {
      const variant = await newVariant();
      const goodsReceiptId = await insertReceipt(variant.id);
      const { movements, balances } = await prisma.$transaction((tx) =>
        ledger.record(tx, {
          organizationId: org.id,
          actorId: null,
          source: { goodsReceiptId },
          lines: [purchaseLine(variant.id, '2')],
        }),
      );
      expect(movements[0]).toMatchObject({ type: 'purchase_receipt' });
      expect(balances[0].onHand.toFixed(3)).toBe('2.000');
      expect(balances[0].averageCost?.toFixed(4)).toBe('10.0000');
      const stored = await prisma.inventoryMovement.findFirstOrThrow({
        where: { id: movements[0].id },
      });
      expect(stored).toMatchObject({
        goodsReceiptId,
        adjustmentId: null,
        transferId: null,
        saleId: null,
      });
      // Un tipo reservado no admite la recepción como documento.
      const reserved = await rejectionOf(
        prisma.$transaction((tx) =>
          ledger.record(tx, {
            organizationId: org.id,
            actorId: null,
            source: { goodsReceiptId },
            lines: [receipt(variant.id, warehouseId, '1', '10.0000')],
          }),
        ),
      );
      expect(reserved).toBeInstanceOf(Error);
      expect(reserved).not.toBeInstanceOf(HttpException);
    });
  });

  it('UPDATE y DELETE directos sobre inventory_movements fallan con el mensaje del trigger (AC 9)', async () => {
    const variant = await newVariant();
    const { movements } = await record([
      receipt(variant.id, warehouseId, '1', '1.0000'),
    ]);
    const id = movements[0].id;

    await expect(
      prisma.$executeRaw`UPDATE inventory_movements SET quantity = 2 WHERE id = ${id}::uuid`,
    ).rejects.toThrow(
      /inventory_movements es de solo inserción \(UPDATE rechazado\)/,
    );
    await expect(
      prisma.$executeRaw`DELETE FROM inventory_movements WHERE id = ${id}::uuid`,
    ).rejects.toThrow(
      /inventory_movements es de solo inserción \(DELETE rechazado\)/,
    );
    expect(await movementCount(variant.id)).toBe(1);
  });
});
