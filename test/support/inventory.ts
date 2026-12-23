import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { InventoryReconciliation } from '../../src/modules/inventory/inventory-reconciliation.js';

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
