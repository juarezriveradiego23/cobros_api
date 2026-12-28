import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { InventoryReconciliation } from '../../src/modules/inventory/inventory-reconciliation.js';
import type {
  AdjustmentDetail,
  OperationResult,
  WarehouseInfo,
} from '../../src/modules/inventory/inventory.types.js';
import { bearer, createProduct } from './catalog.js';

/**
 * Existencia de la variante en el almacén como texto de 3 decimales
 * (`"5.000"`), o `null` si no hay fila de saldo.
 */
export async function onHand(
  prisma: PrismaClient,
  organizationId: string,
  variantId: string,
  warehouseId: string,
): Promise<string | null> {
  const row = await prisma.inventory.findUnique({
    where: {
      organizationId_variantId_warehouseId: {
        organizationId,
        variantId,
        warehouseId,
      },
    },
    select: { onHand: true },
  });
  return row ? row.onHand.toFixed(3) : null;
}

/**
 * `POST /warehouses` que debe responder 201. El nombre por defecto sale del
 * código; `extra` puede traer `name` o `isDefault`.
 */
export async function createWarehouse(
  server: App,
  token: string,
  branchId: string,
  code: string,
  extra: { name?: string; isDefault?: boolean } = {},
): Promise<WarehouseInfo> {
  const res = await request(server)
    .post('/api/v1/warehouses')
    .set(bearer(token))
    .send({ code, name: `Almacén ${code}`, branchId, ...extra });
  if (res.status !== 201) {
    throw new Error(
      `createWarehouse esperaba 201 y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as WarehouseInfo;
}

/** Variante nueva: un producto de una sola variante con la unidad `unit` (id). */
export async function createVariantFor(
  server: App,
  token: string,
  unit: string,
): Promise<{ id: string; sku: string; productId: string }> {
  const product = await createProduct(server, token, { unitId: unit });
  const [variant] = product.variants;
  return { id: variant.id, sku: variant.sku, productId: product.id };
}

/**
 * Existencia inicial por HTTP: crea un ajuste `initial_stock` y lo aplica
 * (los dos deben responder bien). Devuelve el resultado de aplicar.
 */
export async function stockIn(
  server: App,
  token: string,
  warehouseId: string,
  items: { variantId: string; quantity: string; unitCost: string }[],
): Promise<OperationResult<AdjustmentDetail>> {
  const created = await request(server)
    .post('/api/v1/inventory/adjustments')
    .set(bearer(token))
    .send({ warehouseId, reason: 'initial_stock', items });
  if (created.status !== 201) {
    throw new Error(
      `stockIn esperaba 201 y recibió ${created.status}: ${JSON.stringify(created.body)}`,
    );
  }
  const applied = await request(server)
    .post(`/api/v1/inventory/adjustments/${created.body.id}/apply`)
    .set(bearer(token))
    .set('Idempotency-Key', newKey());
  if (applied.status !== 200) {
    throw new Error(
      `stockIn esperaba 200 al aplicar y recibió ${applied.status}: ${JSON.stringify(applied.body)}`,
    );
  }
  return applied.body as OperationResult<AdjustmentDetail>;
}

/** Clave de idempotencia nueva. */
export const newKey = (): string => randomUUID();

/** La conciliación de la organización no encuentra diferencias (AC 8). */
export async function expectReconciled(
  prisma: PrismaClient,
  organizationId: string,
): Promise<void> {
  const issues = await new InventoryReconciliation().check(
    prisma,
    organizationId,
  );
  expect(issues).toEqual([]);
}
