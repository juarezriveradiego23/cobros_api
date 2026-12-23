import { Prisma } from '../../generated/prisma/client.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { formatQuantity } from './domain/quantity.js';
import type {
  ActorRef,
  AdjustmentDetail,
  AdjustmentItemView,
  AdjustmentSummary,
  BalanceView,
  MovementType,
  MovementView,
  OperationResult,
  StockUnit,
  WarehouseInfo,
  WarehouseRef,
} from './inventory.types.js';

type Decimal = Prisma.Decimal;

/** ¿El actor ve las claves de costo †? (design §9.7) */
export const showCosts = (actor: AuthUser): boolean =>
  actor.permissions.has(PERMISSIONS.INVENTORY_READ_COSTS);

/**
 * Filas → tipos de respuesta del inventario (design §9.4, §9.7). Toda
 * cantidad sale con `formatQuantity` (precisión de la unidad, o más decimales
 * si el valor guardado los tiene); costos con 4 decimales. Las claves † solo
 * se agregan con `showCosts` (`inventory.read_costs`).
 */

export interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  branch: { id: string; code: string; name: string };
}

export function toWarehouseInfo(row: WarehouseRow): WarehouseInfo {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    branch: { id: row.branch.id, code: row.branch.code, name: row.branch.name },
    isDefault: row.isDefault,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface WarehouseRefRow {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export const toWarehouseRef = (row: WarehouseRefRow): WarehouseRef => ({
  id: row.id,
  code: row.code,
  name: row.name,
  isActive: row.isActive,
});

export const toActorRef = (
  row: { id: string; username: string } | null,
): ActorRef | null => (row ? { id: row.id, username: row.username } : null);

/** Variante con su producto y la unidad vigente del producto. */
export interface VariantRow {
  id: string;
  name: string;
  sku: string;
  isActive: boolean;
  product: {
    id: string;
    name: string;
    isActive: boolean;
    unit: { symbol: string; precision: number };
  };
}

const unitOf = (variant: VariantRow): StockUnit => ({
  symbol: variant.product.unit.symbol,
  precision: variant.product.unit.precision,
});

const variantParts = (variant: VariantRow) => ({
  variant: {
    id: variant.id,
    name: variant.name,
    sku: variant.sku,
    isActive: variant.isActive,
  },
  product: {
    id: variant.product.id,
    name: variant.product.name,
    isActive: variant.product.isActive,
  },
  unit: unitOf(variant),
});

/** Costo con 4 decimales. */
export const formatCost = (value: Decimal | null): string | null =>
  value === null ? null : value.toFixed(4);

const quantityOrNull = (value: Decimal | null, precision: number) =>
  value === null ? null : formatQuantity(value, precision);

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/** Movimiento tal como sale de `inventory_movements`. */
export interface MovementRow {
  id: string;
  variantId: string;
  warehouseId: string;
  sequence: number;
  type: MovementType;
  quantity: Decimal;
  unitCost: Decimal | null;
  onHandAfter: Decimal;
  averageCostAfter: Decimal | null;
}

export interface AdjustmentItemRow {
  id: string;
  lineNumber: number;
  variantId: string;
  direction: 'inbound' | 'outbound' | null;
  quantity: Decimal | null;
  countedQuantity: Decimal | null;
  expectedQuantity: Decimal | null;
  difference: Decimal | null;
  unitCost: Decimal | null;
  variant: VariantRow;
}

export interface AdjustmentSummaryRow {
  id: string;
  folio: string;
  reason: string;
  status: 'draft' | 'applied' | 'cancelled';
  createdAt: Date;
  appliedAt: Date | null;
  warehouse: WarehouseRefRow;
  createdBy: { id: string; username: string } | null;
}

export interface AdjustmentRow extends AdjustmentSummaryRow {
  notes: string | null;
  updatedAt: Date;
  cancelledAt: Date | null;
  appliedBy: { id: string; username: string } | null;
  cancelledBy: { id: string; username: string } | null;
  items: AdjustmentItemRow[];
}

export function toAdjustmentSummary(
  row: AdjustmentSummaryRow,
  itemCount: number,
): AdjustmentSummary {
  return {
    id: row.id,
    folio: row.folio,
    warehouse: toWarehouseRef(row.warehouse),
    reason: row.reason,
    status: row.status,
    itemCount,
    createdBy: toActorRef(row.createdBy),
    createdAt: row.createdAt.toISOString(),
    appliedAt: iso(row.appliedAt),
  };
}

/**
 * Detalle de un ajuste. `movements`: los del ajuste (uno por variante a lo
 * sumo); `currentOnHand`: existencia actual por variante, solo se muestra en
 * `draft` (sin fila = 0).
 */
export function toAdjustmentDetail(
  row: AdjustmentRow,
  options: {
    showCosts: boolean;
    movements: readonly MovementRow[];
    currentOnHand: ReadonlyMap<string, Decimal>;
  },
): AdjustmentDetail {
  const movementByVariant = new Map(
    options.movements.map((m) => [m.variantId, m]),
  );
  const items = [...row.items]
    .sort((a, b) => a.lineNumber - b.lineNumber)
    .map((item): AdjustmentItemView => {
      const parts = variantParts(item.variant);
      const precision = parts.unit.precision;
      const movement = movementByVariant.get(item.variantId) ?? null;
      return {
        id: item.id,
        line: item.lineNumber,
        ...parts,
        direction: item.direction,
        quantity: quantityOrNull(item.quantity, precision),
        countedQuantity: quantityOrNull(item.countedQuantity, precision),
        expectedQuantity: quantityOrNull(item.expectedQuantity, precision),
        difference: quantityOrNull(item.difference, precision),
        currentOnHand:
          row.status === 'draft'
            ? formatQuantity(
                options.currentOnHand.get(item.variantId) ??
                  new Prisma.Decimal(0),
                precision,
              )
            : null,
        onHandAfter: movement
          ? formatQuantity(movement.onHandAfter, precision)
          : null,
        ...(options.showCosts
          ? {
              unitCost: formatCost(item.unitCost),
              appliedUnitCost: movement ? formatCost(movement.unitCost) : null,
            }
          : {}),
      };
    });
  return {
    ...toAdjustmentSummary(row, row.items.length),
    notes: row.notes,
    appliedBy: toActorRef(row.appliedBy),
    cancelledBy: toActorRef(row.cancelledBy),
    cancelledAt: iso(row.cancelledAt),
    updatedAt: row.updatedAt.toISOString(),
    items,
  };
}

export function toMovementView(
  movement: MovementRow,
  precision: number,
  line: number | null,
  showCosts: boolean,
): MovementView {
  return {
    id: movement.id,
    variantId: movement.variantId,
    warehouseId: movement.warehouseId,
    sequence: movement.sequence,
    type: movement.type,
    quantity: formatQuantity(movement.quantity, precision),
    onHandAfter: formatQuantity(movement.onHandAfter, precision),
    line,
    ...(showCosts
      ? {
          unitCost: formatCost(movement.unitCost),
          averageCostAfter: formatCost(movement.averageCostAfter),
        }
      : {}),
  };
}

/** Partida del documento a la que pertenece un movimiento (por variante). */
export interface MovementLine {
  line: number;
  precision: number;
}

/**
 * Regla de respuesta de aplicar, enviar y recibir (§5.5 paso 5, §8.5):
 * movimientos ordenados por partida y un `balances` por movimiento con el
 * saldo y el promedio que dejó. La primera respuesta y la repetición salen de
 * aquí con los mismos movimientos.
 */
export function toOperationResult<T>(
  document: T,
  movements: readonly MovementRow[],
  lineByVariant: ReadonlyMap<string, MovementLine>,
  showCosts: boolean,
): OperationResult<T> {
  const sorted = [...movements].sort(
    (a, b) =>
      (lineByVariant.get(a.variantId)?.line ?? 0) -
        (lineByVariant.get(b.variantId)?.line ?? 0) || a.sequence - b.sequence,
  );
  const views = sorted.map((movement) => {
    const item = lineByVariant.get(movement.variantId);
    return toMovementView(
      movement,
      item?.precision ?? 0,
      item?.line ?? null,
      showCosts,
    );
  });
  const balances = sorted.map((movement, index): BalanceView => ({
    variantId: movement.variantId,
    warehouseId: movement.warehouseId,
    onHand: views[index].onHandAfter,
    ...(showCosts
      ? { averageCost: formatCost(movement.averageCostAfter) }
      : {}),
  }));
  return { document, movements: views, balances };
}
