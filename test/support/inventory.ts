import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { InventoryReconciliation } from '../../src/modules/inventory/inventory-reconciliation.js';
import type { WarehouseInfo } from '../../src/modules/inventory/inventory.types.js';
import { bearer } from './catalog.js';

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
