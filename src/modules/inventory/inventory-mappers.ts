import { Prisma, type TaxProfile } from '../../generated/prisma/client.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import {
  resolvedUnitCost,
  shortageValue,
  stockValue,
} from './domain/costing.js';
import { formatQuantity } from './domain/quantity.js';
import type {
  ActorRef,
  AdjustmentDetail,
  AdjustmentItemView,
  AdjustmentSummary,
  BalanceView,
  CostLink,
  CostResolutionView,
  DocumentRef,
  KardexEntry,
  MovementType,
  MovementView,
  OperationResult,
  StockEntry,
  StockRow,
  StockUnit,
  VariantOption,
  TransferDetail,
  TransferItemView,
  TransferSummary,
  WarehouseInfo,
  WarehouseRef,
} from './inventory.types.js';

type Decimal = Prisma.Decimal;

/** Selects de Prisma para las filas que leen los mappers. */
export const ACTOR_SELECT = { select: { id: true, username: true } } as const;

export const VARIANT_SELECT = {
  id: true,
  name: true,
  sku: true,
  isActive: true,
  product: {
    select: {
      id: true,
      name: true,
      isActive: true,
      unit: { select: { symbol: true, precision: true } },
    },
  },
} as const;

export const WAREHOUSE_REF = {
  select: { id: true, code: true, name: true, isActive: true },
} as const;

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

export const variantParts = (variant: VariantRow) => ({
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

/** Saldo de una fila de `inventories` (las consultas pasan `null` si no hay fila). */
export interface StockBalanceRow {
  onHand: Decimal;
  reservedQuantity: Decimal;
  averageCost: Decimal | null;
  minimumQuantity: Decimal | null;
  updatedAt: Date;
}

/**
 * Existencia en un almacén (design §5.8, §9.4). Sin fila: todo en cero,
 * `minimum: null` y `updatedAt: null`. Bajo mínimo = mínimo no nulo y
 * disponible (existencia − reservado) estrictamente menor. Con
 * `costPending` agrega `costPendingQuantity` (listado y kardex).
 */
export function toStockEntry(
  warehouse: WarehouseRefRow,
  balance: StockBalanceRow | null,
  precision: number,
  showCosts: boolean,
  costPending?: Decimal,
): StockEntry {
  const zero = new Prisma.Decimal(0);
  const onHand = balance?.onHand ?? zero;
  const reserved = balance?.reservedQuantity ?? zero;
  const available = onHand.minus(reserved);
  const minimum = balance?.minimumQuantity ?? null;
  const averageCost = balance?.averageCost ?? null;
  return {
    warehouse: toWarehouseRef(warehouse),
    onHand: formatQuantity(onHand, precision),
    reserved: formatQuantity(reserved, precision),
    available: formatQuantity(available, precision),
    minimum: quantityOrNull(minimum, precision),
    belowMinimum: minimum !== null && available.lessThan(minimum),
    isNegative: onHand.lessThan(0),
    updatedAt: iso(balance?.updatedAt ?? null),
    ...(showCosts
      ? {
          averageCost: formatCost(averageCost),
          stockValue: stockValue(onHand, averageCost).toFixed(2),
        }
      : {}),
    ...(costPending === undefined
      ? {}
      : { costPendingQuantity: formatQuantity(costPending, precision) }),
  };
}

/** Fila del listado de existencias (`stock-queries.ts`). */
export interface StockListRow extends StockBalanceRow {
  inventoryId: string;
  warehouse: WarehouseRefRow;
  variant: VariantRow;
  costPendingQuantity: Decimal;
}

export function toStockRow(row: StockListRow, showCosts: boolean): StockRow {
  const parts = variantParts(row.variant);
  return {
    inventoryId: row.inventoryId,
    ...parts,
    ...toStockEntry(
      row.warehouse,
      row,
      parts.unit.precision,
      showCosts,
      row.costPendingQuantity,
    ),
  };
}

/** Fila del buscador de variantes por almacén (sin fila de saldo: ceros). */
export interface VariantOptionRow {
  variant: VariantRow;
  taxProfile: TaxProfile;
  primaryBarcode: string | null;
  onHand: Decimal;
  reservedQuantity: Decimal;
  averageCost: Decimal | null;
}

export function toVariantOption(
  row: VariantOptionRow,
  showCosts: boolean,
): VariantOption {
  const parts = variantParts(row.variant);
  const precision = parts.unit.precision;
  return {
    ...parts,
    taxProfile: row.taxProfile,
    primaryBarcode: row.primaryBarcode,
    onHand: formatQuantity(row.onHand, precision),
    reserved: formatQuantity(row.reservedQuantity, precision),
    available: formatQuantity(
      row.onHand.minus(row.reservedQuantity),
      precision,
    ),
    ...(showCosts ? { averageCost: formatCost(row.averageCost) } : {}),
  };
}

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

export interface TransferItemRow {
  id: string;
  lineNumber: number;
  variantId: string;
  quantity: Decimal;
  sentUnitCost: Decimal | null;
  receivedQuantity: Decimal | null;
  shortageQuantity: Decimal | null;
  variant: VariantRow;
}

export interface TransferSummaryRow {
  id: string;
  folio: string;
  status: 'draft' | 'sent' | 'received' | 'cancelled';
  createdAt: Date;
  sentAt: Date | null;
  receivedAt: Date | null;
  sourceWarehouse: WarehouseRefRow;
  destinationWarehouse: WarehouseRefRow;
  createdBy: { id: string; username: string } | null;
}

export interface TransferRow extends TransferSummaryRow {
  notes: string | null;
  updatedAt: Date;
  cancelledAt: Date | null;
  sentBy: { id: string; username: string } | null;
  receivedBy: { id: string; username: string } | null;
  cancelledBy: { id: string; username: string } | null;
  items: TransferItemRow[];
}

export function toTransferSummary(
  row: TransferSummaryRow,
  itemCount: number,
): TransferSummary {
  return {
    id: row.id,
    folio: row.folio,
    source: toWarehouseRef(row.sourceWarehouse),
    destination: toWarehouseRef(row.destinationWarehouse),
    status: row.status,
    itemCount,
    createdBy: toActorRef(row.createdBy),
    createdAt: row.createdAt.toISOString(),
    sentAt: iso(row.sentAt),
    receivedAt: iso(row.receivedAt),
  };
}

/** Valor del faltante de una partida (2 decimales); `null` antes de recibir. */
const itemShortageValue = (item: TransferItemRow): Decimal | null =>
  item.shortageQuantity === null
    ? null
    : shortageValue(
        item.shortageQuantity,
        item.sentUnitCost ?? new Prisma.Decimal(0),
      );

export function toTransferDetail(
  row: TransferRow,
  options: { showCosts: boolean },
): TransferDetail {
  const sorted = [...row.items].sort((a, b) => a.lineNumber - b.lineNumber);
  const items = sorted.map((item): TransferItemView => {
    const parts = variantParts(item.variant);
    const precision = parts.unit.precision;
    const value = itemShortageValue(item);
    return {
      id: item.id,
      line: item.lineNumber,
      ...parts,
      quantity: formatQuantity(item.quantity, precision),
      receivedQuantity: quantityOrNull(item.receivedQuantity, precision),
      shortageQuantity: quantityOrNull(item.shortageQuantity, precision),
      ...(options.showCosts
        ? {
            sentUnitCost: formatCost(item.sentUnitCost),
            shortageValue: value ? value.toFixed(2) : null,
          }
        : {}),
    };
  });
  const total =
    row.status === 'received'
      ? sorted
          .map(itemShortageValue)
          .reduce<Decimal>(
            (sum, value) => (value ? sum.plus(value) : sum),
            new Prisma.Decimal(0),
          )
          .toFixed(2)
      : null;
  return {
    ...toTransferSummary(row, row.items.length),
    notes: row.notes,
    sentBy: toActorRef(row.sentBy),
    receivedBy: toActorRef(row.receivedBy),
    cancelledBy: toActorRef(row.cancelledBy),
    cancelledAt: iso(row.cancelledAt),
    updatedAt: row.updatedAt.toISOString(),
    items,
    ...(options.showCosts ? { shortageValueTotal: total } : {}),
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

/** Documentos de un movimiento (el `include` del kardex). */
export interface MovementDocuments {
  adjustment: { id: string; folio: string } | null;
  transfer: { id: string; folio: string } | null;
  sale: { id: string; folio: string } | null;
  /** Recepción de compra con su orden (design §5.10). */
  goodsReceipt: {
    id: string;
    folio: string;
    purchaseOrder: { id: string; folio: string };
  } | null;
}

export const documentRef = (row: MovementDocuments): DocumentRef | null =>
  row.adjustment
    ? { type: 'adjustment', id: row.adjustment.id, folio: row.adjustment.folio }
    : row.transfer
      ? { type: 'transfer', id: row.transfer.id, folio: row.transfer.folio }
      : row.sale
        ? { type: 'sale', id: row.sale.id, folio: row.sale.folio }
        : row.goodsReceipt
          ? {
              type: 'purchase_receipt',
              id: row.goodsReceipt.id,
              folio: row.goodsReceipt.folio,
              purchaseOrder: {
                id: row.goodsReceipt.purchaseOrder.id,
                folio: row.goodsReceipt.purchaseOrder.folio,
              },
            }
          : null;

/** Movimiento del kardex con su documento y su autor. */
export interface KardexRow extends MovementRow, MovementDocuments {
  createdAt: Date;
  sale: { id: string; folio: string; status?: string } | null;
  createdBy: { id: string; username: string } | null;
}

/**
 * Tramo de resolución visto desde un renglón del kardex: `other` es el
 * movimiento del otro lado (la entrada para una salida y al revés).
 */
export interface KardexResolutionRow {
  quantity: Decimal;
  unitCost: Decimal;
  amount: Decimal;
  other: MovementDocuments & {
    id: string;
    sequence: number;
    type: MovementType;
  };
}

const toCostLink = (row: KardexResolutionRow, precision: number): CostLink => ({
  movementId: row.other.id,
  sequence: row.other.sequence,
  type: row.other.type,
  document: documentRef(row.other),
  quantity: formatQuantity(row.quantity, precision),
  unitCost: row.unitCost.toFixed(4),
  amount: row.amount.toFixed(2),
});

/** Salida de venta sin costo: la que puede quedar pendiente de costo. */
const isCostlessSale = (row: MovementRow) =>
  row.type === 'sale' && row.unitCost === null;

/**
 * Renglón del kardex. `resolutions`: los tramos del movimiento (como salida
 * sin costo, sus entradas; como entrada, las salidas que costeó).
 */
export function toKardexEntry(
  row: KardexRow,
  precision: number,
  showCosts: boolean,
  resolutions: readonly KardexResolutionRow[] = [],
): KardexEntry {
  const document = documentRef(row);
  const sorted = [...resolutions].sort(
    (a, b) => a.other.sequence - b.other.sequence,
  );
  const inbound = !row.quantity.isNegative();
  let costPendingQuantity: string | null = null;
  let costResolution: CostResolutionView | null = null;
  if (isCostlessSale(row)) {
    const sold = row.quantity.negated();
    const resolved = sorted.reduce<Decimal>(
      (sum, r) => sum.plus(r.quantity),
      new Prisma.Decimal(0),
    );
    const cancelled = row.sale?.status === 'cancelled';
    const pending = cancelled ? new Prisma.Decimal(0) : sold.minus(resolved);
    const status: CostResolutionView['status'] = cancelled
      ? 'cancelled'
      : resolved.isZero()
        ? 'pending'
        : pending.isZero()
          ? 'resolved'
          : 'partial';
    costPendingQuantity = formatQuantity(pending, precision);
    costResolution = {
      status,
      resolvedQuantity: formatQuantity(resolved, precision),
      pendingQuantity: costPendingQuantity,
      unitCost:
        status === 'resolved' ? formatCost(resolvedUnitCost(sorted)) : null,
      sources: sorted.map((r) => toCostLink(r, precision)),
    };
  }
  return {
    id: row.id,
    sequence: row.sequence,
    createdAt: row.createdAt.toISOString(),
    type: row.type,
    direction: row.quantity.isNegative() ? 'outbound' : 'inbound',
    quantity: formatQuantity(row.quantity, precision),
    onHandAfter: formatQuantity(row.onHandAfter, precision),
    document,
    actor: toActorRef(row.createdBy),
    ...(showCosts
      ? {
          unitCost: formatCost(row.unitCost),
          averageCostAfter: formatCost(row.averageCostAfter),
        }
      : {}),
    costPendingQuantity,
    ...(showCosts
      ? {
          costResolution,
          ...(inbound
            ? { resolves: sorted.map((r) => toCostLink(r, precision)) }
            : {}),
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
