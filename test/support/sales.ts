import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  Prisma,
  type PrismaClient,
} from '../../src/generated/prisma/client.js';
import { bearer, createProduct } from './catalog.js';
import { createUser, uniqueSuffix, type TestOrganization } from './fixtures.js';
import { newKey } from './inventory.js';

const d = (value: string) => new Prisma.Decimal(value);

/** Una caja con su sesión abierta por (organización, almacén), para `insertBareSale`. */
const bareSessions = new Map<
  string,
  { id: string; cashRegisterId: string; cashierId: string }
>();

let bareFolio = 0;

/**
 * Venta mínima directa en la BD (sin partidas, pagos ni movimientos), para
 * dar el `saleId` que exigen los movimientos `sale` y `sale_cancellation`
 * cuando la prueba llama a `InventoryLedgerService` directo. Crea una vez por
 * almacén una caja y una sesión abierta de un cajero nuevo. `warehouseId`
 * debe ser de `org.branchId`.
 */
export async function insertBareSale(
  prisma: PrismaClient,
  org: TestOrganization,
  warehouseId: string,
): Promise<string> {
  const key = `${org.id}:${warehouseId}`;
  let session = bareSessions.get(key);
  if (!session) {
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const register = await prisma.cashRegister.create({
      data: {
        organizationId: org.id,
        code: `t-${uniqueSuffix()}`.slice(0, 16),
        name: 'Caja de prueba',
        branchId: org.branchId,
        warehouseId,
      },
    });
    const created = await prisma.cashSession.create({
      data: {
        organizationId: org.id,
        cashRegisterId: register.id,
        branchId: org.branchId,
        warehouseId,
        cashierId: cashier.id,
        openingFloat: d('0.00'),
      },
      select: { id: true, cashRegisterId: true, cashierId: true },
    });
    session = created;
    bareSessions.set(key, session);
  }
  bareFolio += 1;
  const folioNumber = 900_000 + bareFolio;
  const sale = await prisma.sale.create({
    data: {
      organizationId: org.id,
      branchId: org.branchId,
      warehouseId,
      cashRegisterId: session.cashRegisterId,
      cashSessionId: session.id,
      cashierId: session.cashierId,
      folio: `PRUEBA-${folioNumber}`,
      folioNumber,
      operationId: randomUUID(),
      lineCount: 1,
      subtotal: d('10.00'),
      discountTotal: d('0.00'),
      taxTotal: d('1.38'),
      total: d('10.00'),
      changeAmount: d('0.00'),
      discountLimitPercent: d('10.00'),
      maxDiscountPercent: d('0.00'),
    },
    select: { id: true },
  });
  return sale.id;
}

const PAYMENT_METHODS = [
  { code: 'cash', name: 'Efectivo', sortOrder: 1 },
  { code: 'card', name: 'Tarjeta', sortOrder: 2 },
  { code: 'transfer', name: 'Transferencia', sortOrder: 3 },
] as const;

/**
 * Formas de pago de la organización (Efectivo, Tarjeta, Transferencia), como
 * las siembra el seed. Idempotente.
 */
export async function createPaymentMethods(
  prisma: PrismaClient,
  org: TestOrganization,
): Promise<void> {
  await prisma.paymentMethod.createMany({
    data: PAYMENT_METHODS.map((method) => ({
      organizationId: org.id,
      ...method,
    })),
    skipDuplicates: true,
  });
}

/**
 * Caja directa en la BD. Sin `warehouseId` usa el almacén predeterminado de
 * `org.branchId`.
 */
export async function createCashRegister(
  prisma: PrismaClient,
  org: TestOrganization,
  options: { warehouseId?: string; code?: string; name?: string } = {},
): Promise<{ id: string; code: string; warehouseId: string }> {
  const warehouseId =
    options.warehouseId ??
    (
      await prisma.warehouse.findFirstOrThrow({
        where: {
          organizationId: org.id,
          branchId: org.branchId,
          isDefault: true,
        },
        select: { id: true },
      })
    ).id;
  return prisma.cashRegister.create({
    data: {
      organizationId: org.id,
      code: options.code ?? `caja-${uniqueSuffix()}`,
      name: options.name ?? 'Caja de prueba',
      branchId: org.branchId,
      warehouseId,
    },
    select: { id: true, code: true, warehouseId: true },
  });
}

/** `POST /cash-sessions` que debe responder 201; devuelve la sesión. */
export async function openSession(
  server: App,
  token: string,
  cashRegisterId: string,
  openingFloat = '0.00',
  key = newKey(),
): Promise<{ id: string } & Record<string, unknown>> {
  const res = await request(server)
    .post('/api/v1/cash-sessions')
    .set(bearer(token))
    .set('Idempotency-Key', key)
    .send({ cashRegisterId, openingFloat });
  if (res.status !== 201) {
    throw new Error(
      `openSession esperaba 201 y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as { id: string } & Record<string, unknown>;
}

export interface SaleBodyItem {
  variantId: string;
  quantity: string;
  discount?: { type: 'percent' | 'amount'; value: string };
}

export interface SaleBodyPayment {
  method: 'cash' | 'card' | 'transfer';
  amount: string;
  reference?: string;
}

/** Cuerpo de `POST /sales`; `extra` agrega `globalDiscount`, `supervisor`, `clientCreatedAt`, … */
export function saleBody(
  items: SaleBodyItem[],
  payments: SaleBodyPayment[],
  expectedTotal: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { items, payments, expectedTotal, ...extra };
}

/** `POST /sales` con `Idempotency-Key`; devuelve la respuesta sin comprobarla. */
export function confirmSale(
  server: App,
  token: string,
  body: Record<string, unknown>,
  key = newKey(),
) {
  return request(server)
    .post('/api/v1/sales')
    .set(bearer(token))
    .set('Idempotency-Key', key)
    .send(body);
}

/** `PUT /variants/:id/price` que debe responder 200 (precio con IVA incluido). */
export async function priceVariant(
  server: App,
  token: string,
  variantId: string,
  price: string,
): Promise<void> {
  const res = await request(server)
    .put(`/api/v1/variants/${variantId}/price`)
    .set(bearer(token))
    .send({ price });
  if (res.status !== 200) {
    throw new Error(
      `priceVariant esperaba 200 y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
}

/**
 * Producto de una variante listo para vender: `POST /products` con precio
 * (IVA incluido) y perfil de IVA; `price: null` lo deja sin precio.
 */
export async function createSellable(
  server: App,
  token: string,
  unitId: string,
  options: {
    price?: string | null;
    taxProfile?: 'IVA_16' | 'IVA_8' | 'IVA_0' | 'EXENTO';
    name?: string;
    sku?: string;
    barcodes?: string[];
  } = {},
): Promise<{ id: string; sku: string; productId: string }> {
  const price = options.price === undefined ? '10.00' : options.price;
  const product = await createProduct(server, token, {
    unitId,
    taxProfile: options.taxProfile ?? 'IVA_16',
    ...(options.name ? { name: options.name } : {}),
    variants: [
      {
        ...(price === null ? {} : { price }),
        ...(options.sku ? { sku: options.sku } : {}),
        ...(options.barcodes ? { barcodes: options.barcodes } : {}),
      },
    ],
  });
  const [variant] = product.variants;
  return { id: variant.id, sku: variant.sku, productId: product.id };
}

/** Filas que escribe una venta, para comprobar que nada quedó guardado. */
export async function commerceCounts(
  prisma: PrismaClient,
  organizationId: string,
): Promise<Record<string, number>> {
  const where = { organizationId };
  return {
    sales: await prisma.sale.count({ where }),
    saleItems: await prisma.saleItem.count({ where }),
    payments: await prisma.payment.count({ where }),
    paymentTransactions: await prisma.paymentTransaction.count({ where }),
    cashMovements: await prisma.cashMovement.count({ where }),
    inventoryMovements: await prisma.inventoryMovement.count({ where }),
    inventories: await prisma.inventory.count({ where }),
    commerceOperations: await prisma.commerceOperation.count({ where }),
    // Σ next_value de los folios de venta: un rollback no deja hueco.
    saleSequences: Number(
      (
        await prisma.sequence.aggregate({
          where: { organizationId, code: { startsWith: 'sale:' } },
          _sum: { nextValue: true },
        })
      )._sum.nextValue ?? 0,
    ),
  };
}
