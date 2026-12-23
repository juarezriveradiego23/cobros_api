import { Prisma } from '../../generated/prisma/client.js';
import { fitsPrecision } from './domain/quantity.js';
import {
  invalidQuantityPrecision,
  invalidVariant,
} from './inventory-errors.js';
import type { Tx } from './inventory-tx.js';

/** Partida de un borrador para la validación temprana. */
export interface DraftItem {
  variantId: string;
  /** Cantidad capturada (la del conteo en un conteo físico); `null` si no hay. */
  quantity: string | null | undefined;
  line: number;
}

/**
 * Validación temprana al guardar un borrador (design §5.1, §7.1): variantes
 * de la organización (400 `invalid_variant` con la partida) y precisión de la
 * unidad vigente (400 `invalid_quantity_precision`), con lecturas simples y
 * sin bloquear nada. Aplicar, enviar y recibir lo vuelven a validar con
 * bloqueo en el ledger.
 */
export async function validateDraftItems(
  tx: Tx,
  organizationId: string,
  items: readonly DraftItem[],
): Promise<void> {
  const ids = [...new Set(items.map((item) => item.variantId.toLowerCase()))];
  const variants = await tx.productVariant.findMany({
    where: { organizationId, id: { in: ids } },
    select: {
      id: true,
      sku: true,
      product: {
        select: { unit: { select: { symbol: true, precision: true } } },
      },
    },
  });
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  for (const item of items) {
    if (!byId.has(item.variantId.toLowerCase())) {
      throw invalidVariant(item.line);
    }
  }
  for (const item of items) {
    if (item.quantity === null || item.quantity === undefined) {
      continue;
    }
    const variant = byId.get(item.variantId.toLowerCase())!;
    const unit = variant.product.unit;
    if (!fitsPrecision(new Prisma.Decimal(item.quantity), unit.precision)) {
      throw invalidQuantityPrecision(
        item.line,
        variant.sku,
        unit.symbol,
        unit.precision,
      );
    }
  }
}
