import { Prisma } from '../../../generated/prisma/client.js';
import { MAX_QUANTITY } from './quantity.js';

type Decimal = Prisma.Decimal;

export const ADJUSTMENT_REASONS = [
  'physical_count',
  'shrinkage',
  'damage',
  'expiry',
  'initial_stock',
  'correction',
] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export type StockDirection = 'inbound' | 'outbound';

/** Nombre del motivo en los mensajes. */
const REASON_LABELS: Record<AdjustmentReason, string> = {
  physical_count: 'conteo físico',
  shrinkage: 'merma',
  damage: 'daño',
  expiry: 'caducidad',
  initial_stock: 'existencia inicial',
  correction: 'corrección',
};

/** Partida tal como llega en el cuerpo; `null` y ausente cuentan igual. */
export interface AdjustmentItemFields {
  quantity?: unknown;
  direction?: unknown;
  countedQuantity?: unknown;
  unitCost?: unknown;
}

type Field = keyof AdjustmentItemFields;

/** Obligatorios y prohibidos por motivo (design §5.5). */
const RULES: Record<
  AdjustmentReason,
  { required: readonly Field[]; forbidden: readonly Field[] }
> = {
  physical_count: {
    required: ['countedQuantity'],
    forbidden: ['quantity', 'direction'],
  },
  shrinkage: {
    required: ['quantity'],
    forbidden: ['direction', 'countedQuantity', 'unitCost'],
  },
  damage: {
    required: ['quantity'],
    forbidden: ['direction', 'countedQuantity', 'unitCost'],
  },
  expiry: {
    required: ['quantity'],
    forbidden: ['direction', 'countedQuantity', 'unitCost'],
  },
  initial_stock: {
    required: ['quantity', 'unitCost'],
    forbidden: ['direction', 'countedQuantity'],
  },
  correction: {
    required: ['quantity', 'direction'],
    forbidden: ['countedQuantity'],
  },
};

const present = (item: AdjustmentItemFields, field: Field) =>
  item[field] !== undefined && item[field] !== null;

/**
 * Problema de la partida `line` según su motivo, o `null` si cumple. El
 * servicio lo convierte en 400 `validation_failed`.
 */
export function adjustmentItemProblem(
  reason: AdjustmentReason,
  item: AdjustmentItemFields,
  line: number,
): string | null {
  const label = REASON_LABELS[reason];
  const rules = RULES[reason];
  for (const field of rules.required) {
    if (!present(item, field)) {
      return `Partida ${line}: el motivo ${label} requiere ${field}`;
    }
  }
  for (const field of rules.forbidden) {
    if (present(item, field)) {
      return `Partida ${line}: el motivo ${label} no admite ${field}`;
    }
  }
  if (reason === 'correction' && item.direction === 'outbound') {
    if (present(item, 'unitCost')) {
      return `Partida ${line}: una corrección de salida no admite unitCost`;
    }
  }
  return null;
}

/** ¿La partida admite `unitCost` con ese motivo y dirección? */
export function admitsUnitCost(
  reason: AdjustmentReason,
  direction: unknown,
): boolean {
  if (RULES[reason].forbidden.includes('unitCost')) {
    return false;
  }
  return !(reason === 'correction' && direction === 'outbound');
}

/**
 * Edición de un borrador por quien no tiene `inventory.read_costs` (NIT-1):
 * esa persona no ve el costo y no puede mandarlo, así que una partida sin
 * `unitCost` conserva el costo que ya tenía la partida de la misma variante
 * (`previous`, por id en minúsculas). Si el motivo o la dirección nuevos ya
 * no admiten costo, se descarta.
 */
export function keepPreviousCosts<
  T extends AdjustmentItemFields & { variantId: string },
>(
  reason: AdjustmentReason,
  items: readonly T[],
  previous: ReadonlyMap<string, string>,
): T[] {
  return items.map((item) => {
    const cost = previous.get(item.variantId.toLowerCase());
    if (
      cost === undefined ||
      present(item, 'unitCost') ||
      !admitsUnitCost(reason, item.direction)
    ) {
      return item;
    }
    return { ...item, unitCost: cost };
  });
}

/**
 * Dirección y tipo de movimiento de una partida que no es de conteo:
 * merma, daño y caducidad salen; la existencia inicial entra; la corrección
 * usa la dirección capturada.
 */
export function adjustmentMovement(
  reason: Exclude<AdjustmentReason, 'physical_count'>,
  direction?: StockDirection,
):
  | { direction: 'inbound'; type: 'initial_stock' | 'adjustment_in' }
  | { direction: 'outbound'; type: 'adjustment_out' } {
  switch (reason) {
    case 'initial_stock':
      return { direction: 'inbound', type: 'initial_stock' };
    case 'correction':
      return direction === 'inbound'
        ? { direction: 'inbound', type: 'adjustment_in' }
        : { direction: 'outbound', type: 'adjustment_out' };
    default:
      return { direction: 'outbound', type: 'adjustment_out' };
  }
}

export type CountPlan =
  | {
      difference: Decimal;
      /** `null` si la diferencia es 0 (sin movimiento). */
      direction: StockDirection | null;
      quantity: Decimal | null;
    }
  | { problem: string };

/**
 * Conteo físico (design §5.5): `difference = counted − expected`. Positiva →
 * entrada de la diferencia; negativa → salida; 0 → sin movimiento. Una baja
 * mayor que `MAX_QUANTITY` es un problema de la partida `line`.
 */
export function planCount(
  expected: Decimal,
  counted: Decimal,
  line: number,
): CountPlan {
  const difference = counted.minus(expected);
  if (difference.isZero()) {
    return { difference, direction: null, quantity: null };
  }
  if (difference.greaterThan(0)) {
    return { difference, direction: 'inbound', quantity: difference };
  }
  const quantity = difference.negated();
  if (quantity.greaterThan(MAX_QUANTITY)) {
    return {
      problem: `Partida ${line}: la diferencia supera 9,999,999.999; registra la baja con varios ajustes de salida`,
    };
  }
  return { difference, direction: 'outbound', quantity };
}
