import { Prisma } from '../../../generated/prisma/client.js';

type Decimal = Prisma.Decimal;

/**
 * Aritmética del costo (design §5.2). Con la precisión de 20 dígitos de
 * `Prisma.Decimal`, `Q·P` de saldos grandes pierde dígitos; con 40 es exacto.
 * El redondeo (ROUND_HALF_UP) se aplica solo al final de cada cálculo.
 */
const Calc = Prisma.Decimal.clone({
  precision: 40,
  rounding: Prisma.Decimal.ROUND_HALF_UP,
});

/** Costo capturado: texto de 0 a 9999999.9999 con hasta 4 decimales. */
export const COST_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,4})?$/;

/** El costo como `Decimal` si `value` es un texto que cumple `COST_PATTERN`; si no, `undefined`. */
export function parseUnitCost(value: unknown): Decimal | undefined {
  if (typeof value !== 'string' || !COST_PATTERN.test(value)) {
    return undefined;
  }
  return new Prisma.Decimal(value);
}

/** Redondea un resultado del clon a `places` decimales y lo devuelve como `Prisma.Decimal`. */
function round(value: InstanceType<typeof Calc>, places: number): Decimal {
  return new Prisma.Decimal(value.toFixed(places));
}

/** Lo que las reglas de costo necesitan del saldo (en memoria). */
export interface CostBalance {
  onHand: Decimal;
  reservedQuantity: Decimal;
  averageCost: Decimal | null;
}

export type InboundPlan =
  | { unitCost: Decimal; onHandAfter: Decimal; averageCostAfter: Decimal }
  | { problem: 'unit_cost_required' };

/**
 * Entrada de `quantity`. Con costo `c`: si la existencia es ≤ 0 o el saldo no
 * tiene promedio, el promedio pasa a ser `c`; si no,
 * `redondear((Q·P + q·c) / (Q + q), 4)`. Sin costo: usa el promedio vigente
 * (y no lo cambia); sin promedio → `unit_cost_required`.
 */
export function planInbound(
  balance: CostBalance,
  quantity: Decimal,
  capturedCost: Decimal | null,
): InboundPlan {
  const onHandAfter = balance.onHand.plus(quantity);
  const average = balance.averageCost;
  if (capturedCost === null) {
    if (average === null) {
      return { problem: 'unit_cost_required' };
    }
    return { unitCost: average, onHandAfter, averageCostAfter: average };
  }
  if (balance.onHand.lessThanOrEqualTo(0) || average === null) {
    return {
      unitCost: capturedCost,
      onHandAfter,
      averageCostAfter: round(new Calc(capturedCost), 4),
    };
  }
  const q = new Calc(quantity);
  const total = new Calc(balance.onHand)
    .times(new Calc(average))
    .plus(q.times(new Calc(capturedCost)));
  const averageCostAfter = round(
    total.dividedBy(new Calc(balance.onHand).plus(q)),
    4,
  );
  return { unitCost: capturedCost, onHandAfter, averageCostAfter };
}

/**
 * Entrada sin costo que no exige promedio (solo `sale_cancellation` de una
 * venta que salió sin costo, design §12.1): el movimiento queda sin costo y
 * el promedio no cambia (puede seguir en `null`).
 */
export function planInboundWithoutCost(
  balance: CostBalance,
  quantity: Decimal,
): { unitCost: null; onHandAfter: Decimal; averageCostAfter: Decimal | null } {
  return {
    unitCost: null,
    onHandAfter: balance.onHand.plus(quantity),
    averageCostAfter: balance.averageCost,
  };
}

export interface OutboundOptions {
  /** 'on_hand': salida ≤ existencia. 'available': salida ≤ existencia − reservado. */
  limit: 'on_hand' | 'available';
  /** El llamador pide permitir negativos (solo la venta del POS). */
  allowNegative: boolean;
  /** `organizations.allow_negative_stock`. */
  organizationAllowsNegative: boolean;
}

export type OutboundPlan =
  | {
      unitCost: Decimal | null;
      onHandAfter: Decimal;
      averageCostAfter: Decimal | null;
    }
  | { problem: 'insufficient_stock'; available: Decimal };

/**
 * Salida de `quantity` al promedio vigente (que no cambia). Rechaza con
 * `insufficient_stock` si pasa del límite, salvo `allowNegative` con el flag
 * de la organización encendido y `limit: 'on_hand'` (design §5.3).
 */
export function planOutbound(
  balance: CostBalance,
  quantity: Decimal,
  options: OutboundOptions,
): OutboundPlan {
  const available =
    options.limit === 'available'
      ? balance.onHand.minus(balance.reservedQuantity)
      : balance.onHand;
  const negativeAllowed =
    options.limit === 'on_hand' &&
    options.allowNegative &&
    options.organizationAllowsNegative;
  if (quantity.greaterThan(available) && !negativeAllowed) {
    return { problem: 'insufficient_stock', available };
  }
  return {
    unitCost: balance.averageCost,
    onHandAfter: balance.onHand.minus(quantity),
    averageCostAfter: balance.averageCost,
  };
}

export type ReservePlan =
  | { reservedQuantity: Decimal }
  | { problem: 'insufficient_stock'; available: Decimal };

/** Reserva (design §5.4): solo si `quantity ≤ existencia − reservado`. */
export function planReserve(
  balance: CostBalance,
  quantity: Decimal,
): ReservePlan {
  const available = balance.onHand.minus(balance.reservedQuantity);
  if (quantity.greaterThan(available)) {
    return { problem: 'insufficient_stock', available };
  }
  return { reservedQuantity: balance.reservedQuantity.plus(quantity) };
}

/** Liberación: el reservado nunca baja de 0. */
export function planRelease(
  balance: CostBalance,
  quantity: Decimal,
): { reservedQuantity: Decimal } {
  const reservedQuantity = balance.reservedQuantity.minus(quantity);
  return {
    reservedQuantity: reservedQuantity.isNegative()
      ? new Prisma.Decimal(0)
      : reservedQuantity,
  };
}

/** Salida de venta sin costo con la cantidad que aún no cubre ninguna entrada. */
export interface PendingOutbound {
  movementId: string;
  sequence: number;
  pendingQuantity: Decimal;
}

/** Tramo de una resolución: cuánto de una salida costeó la entrada. */
export interface CostAllocation {
  movementId: string;
  quantity: Decimal;
  unitCost: Decimal;
  /** `redondear(quantity × unitCost, 2)`. */
  amount: Decimal;
}

/**
 * Costo de lo vendido sin existencia (inventario.md, "Costo de lo vendido
 * sin existencia"): una entrada de `quantity` a `unitCost` sobre una
 * existencia `onHandBefore` cubre `min(q, max(0, −Q0), Σ pendiente)`
 * unidades, repartidas FIFO (por `sequence`) entre las salidas pendientes.
 * Sobre una existencia ≥ 0 no cubre nada.
 */
export function allocateCostResolution(input: {
  onHandBefore: Decimal;
  quantity: Decimal;
  unitCost: Decimal;
  pending: readonly PendingOutbound[];
}): CostAllocation[] {
  const negative = input.onHandBefore.negated();
  let remaining = Prisma.Decimal.min(
    input.quantity,
    Prisma.Decimal.max(0, negative),
  );
  const allocations: CostAllocation[] = [];
  const ordered = [...input.pending].sort((a, b) => a.sequence - b.sequence);
  for (const outbound of ordered) {
    if (!remaining.greaterThan(0)) break;
    if (!outbound.pendingQuantity.greaterThan(0)) continue;
    const quantity = Prisma.Decimal.min(remaining, outbound.pendingQuantity);
    allocations.push({
      movementId: outbound.movementId,
      quantity,
      unitCost: input.unitCost,
      amount: round(new Calc(quantity).times(new Calc(input.unitCost)), 2),
    });
    remaining = remaining.minus(quantity);
  }
  return allocations;
}

/**
 * Costo unitario resuelto de una salida: `redondear(Σ q·c / Σ q, 4)`; `null`
 * sin tramos.
 */
export function resolvedUnitCost(
  allocations: readonly { quantity: Decimal; unitCost: Decimal }[],
): Decimal | null {
  let quantity = new Calc(0);
  let total = new Calc(0);
  for (const a of allocations) {
    quantity = quantity.plus(new Calc(a.quantity));
    total = total.plus(new Calc(a.quantity).times(new Calc(a.unitCost)));
  }
  if (quantity.isZero()) {
    return null;
  }
  return round(total.dividedBy(quantity), 4);
}

/** Valor de existencia: `redondear(existencia × promedio, 2)`; 0 sin promedio. */
export function stockValue(
  onHand: Decimal,
  averageCost: Decimal | null,
): Decimal {
  if (averageCost === null) {
    return new Prisma.Decimal('0.00');
  }
  return round(new Calc(onHand).times(new Calc(averageCost)), 2);
}

/** Valor del faltante: `redondear(faltante × costo enviado, 2)`. */
export function shortageValue(
  shortage: Decimal,
  sentUnitCost: Decimal,
): Decimal {
  return round(new Calc(shortage).times(new Calc(sentUnitCost)), 2);
}
