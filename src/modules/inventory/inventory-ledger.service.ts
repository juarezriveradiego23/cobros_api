import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type InventoryMovementType,
} from '../../generated/prisma/client.js';
import {
  allocateCostResolution,
  planInbound,
  planInboundWithoutCost,
  planOutbound,
  planRelease,
  planReserve,
  resolvedUnitCost,
  type PendingOutbound,
} from './domain/costing.js';
import { attachLines, type PlannedMovement } from './domain/movement-lines.js';
import {
  MAX_QUANTITY,
  fitsPrecision,
  formatQuantity,
} from './domain/quantity.js';
import {
  initialStockExists,
  insufficientStock,
  invalidQuantityPrecision,
  invalidVariant,
  invalidWarehouse,
  unitCostRequired,
} from './inventory-errors.js';
import type { Tx } from './inventory-tx.js';
import {
  pendingCostOutbounds,
  saleOutboundResolutions,
} from './stock-queries.js';

type Decimal = Prisma.Decimal;

export type InboundMovementType =
  | 'initial_stock'
  | 'adjustment_in'
  | 'transfer_in'
  | 'sale_return'
  | 'purchase_receipt'
  | 'sale_cancellation';
export type OutboundMovementType =
  'adjustment_out' | 'transfer_out' | 'sale' | 'supplier_return';

/** `line`: número de partida del llamador; solo se usa para el `line` de los errores. */
export interface StockKey {
  variantId: string;
  warehouseId: string;
  line?: number;
}

export type LedgerLine =
  | {
      direction: 'inbound';
      type: InboundMovementType;
      variantId: string;
      warehouseId: string;
      quantity: Decimal;
      /**
       * Ausente: usa el promedio vigente (y no resuelve ventas pendientes de
       * costo). Un `Decimal` es el costo del documento: si la existencia es
       * negativa, costea las salidas pendientes (FIFO). `null` (sin costo, el
       * promedio no cambia) solo con `sale_cancellation`: entra al costo
       * resuelto de su salida si lo hay, si no sin costo; con otro tipo es un
       * bug (Error).
       */
      unitCost?: Decimal | null;
      line?: number;
    }
  | {
      direction: 'outbound';
      type: OutboundMovementType;
      variantId: string;
      warehouseId: string;
      quantity: Decimal;
      line?: number;
    };

/**
 * Exactamente uno: `adjustmentId` para los tipos de ajuste, `transferId` para
 * los de transferencia, `saleId` para `sale` y `sale_cancellation`,
 * `goodsReceiptId` para `purchase_receipt`; ninguno para los reservados
 * `sale_return` y `supplier_return` (CHECK `inventory_movements_source_check`).
 */
export interface MovementSource {
  adjustmentId?: string;
  transferId?: string;
  saleId?: string;
  goodsReceiptId?: string;
}

export interface RecordMovementsInput {
  organizationId: string;
  actorId: string | null;
  source: MovementSource;
  lines: readonly LedgerLine[];
  /** 'on_hand' (por defecto): salida ≤ existencia. 'available': salida ≤ existencia − reservado. */
  limit?: 'on_hand' | 'available';
  /**
   * Solo la venta del POS. Se respeta con `limit: 'on_hand'` y si además
   * organizations.allow_negative_stock.
   */
  allowNegative?: boolean;
  /** Almacenes que además deben estar activos (el destino al enviar una transferencia). */
  alsoRequireActive?: readonly string[];
}

export interface LedgerBalance {
  inventoryId: string;
  variantId: string;
  warehouseId: string;
  onHand: Decimal;
  reservedQuantity: Decimal;
  averageCost: Decimal | null;
  minimumQuantity: Decimal | null;
  lastMovementSeq: number;
  updatedAt: Date;
}

export interface LockedStock extends LedgerBalance {
  sku: string;
  productId: string;
  unit: { id: string; symbol: string; precision: number };
}

/** Tramo de costo resuelto que registró `record` (fila de `inventory_cost_resolutions`). */
export interface LedgerCostResolution {
  id: string;
  variantId: string;
  warehouseId: string;
  outboundMovementId: string;
  inboundMovementId: string;
  quantity: Decimal;
  unitCost: Decimal;
  amount: Decimal;
}

export interface LedgerMovement {
  id: string;
  variantId: string;
  warehouseId: string;
  sequence: number;
  type: InventoryMovementType;
  /** Con signo: > 0 entrada, < 0 salida. */
  quantity: Decimal;
  unitCost: Decimal | null;
  onHandAfter: Decimal;
  averageCostAfter: Decimal | null;
  createdAt: Date;
  line?: number;
}

/** Clave de los mapas de `lock` (ids en minúsculas). */
export const stockKey = (warehouseId: string, variantId: string) =>
  `${warehouseId}:${variantId}`;

const ADJUSTMENT_TYPES: ReadonlySet<InventoryMovementType> = new Set([
  'initial_stock',
  'adjustment_in',
  'adjustment_out',
]);
const TRANSFER_TYPES: ReadonlySet<InventoryMovementType> = new Set([
  'transfer_in',
  'transfer_out',
]);
const SALE_TYPES: ReadonlySet<InventoryMovementType> = new Set([
  'sale',
  'sale_cancellation',
]);
const PURCHASE_TYPES: ReadonlySet<InventoryMovementType> = new Set([
  'purchase_receipt',
]);

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Menor de dos `line` opcionales (ausente cuenta como "sin partida"). */
const minLine = (a: number | undefined, b: number | undefined) =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);

function assertQuantity(quantity: Decimal): void {
  if (!quantity.greaterThan(0) || quantity.greaterThan(MAX_QUANTITY)) {
    throw new Error(
      `InventoryLedgerService: cantidad fuera de rango (${quantity.toFixed()})`,
    );
  }
}

function assertSource(type: InventoryMovementType, source: MovementSource) {
  const hasAdjustment = source.adjustmentId !== undefined;
  const hasTransfer = source.transferId !== undefined;
  const hasSale = source.saleId !== undefined;
  const hasReceipt = source.goodsReceiptId !== undefined;
  const ok = ADJUSTMENT_TYPES.has(type)
    ? hasAdjustment && !hasTransfer && !hasSale && !hasReceipt
    : TRANSFER_TYPES.has(type)
      ? hasTransfer && !hasAdjustment && !hasSale && !hasReceipt
      : SALE_TYPES.has(type)
        ? hasSale && !hasAdjustment && !hasTransfer && !hasReceipt
        : PURCHASE_TYPES.has(type)
          ? hasReceipt && !hasAdjustment && !hasTransfer && !hasSale
          : !hasAdjustment && !hasTransfer && !hasSale && !hasReceipt;
  if (!ok) {
    throw new Error(
      `InventoryLedgerService: source incoherente con el tipo ${type}`,
    );
  }
}

interface InventoryRow {
  id: string;
  on_hand: Decimal;
  reserved_quantity: Decimal;
  average_cost: Decimal | null;
  minimum_quantity: Decimal | null;
  last_movement_seq: number;
  updated_at: Date;
}

const toBalance = (row: {
  id: string;
  variantId: string;
  warehouseId: string;
  onHand: Decimal;
  reservedQuantity: Decimal;
  averageCost: Decimal | null;
  minimumQuantity: Decimal | null;
  lastMovementSeq: number;
  updatedAt: Date;
}): LedgerBalance => ({
  inventoryId: row.id,
  variantId: row.variantId,
  warehouseId: row.warehouseId,
  onHand: row.onHand,
  reservedQuantity: row.reservedQuantity,
  averageCost: row.averageCost,
  minimumQuantity: row.minimumQuantity,
  lastMovementSeq: row.lastMovementSeq,
  updatedAt: row.updatedAt,
});

/**
 * Único punto de escritura de existencias (design §6). Corre siempre dentro
 * de la transacción del que llama: no abre transacciones, no audita, no
 * consulta permisos. Sin dependencias en el constructor (el seed lo crea con
 * `new`).
 *
 * Orden de bloqueos (§7.1): productos `FOR SHARE` → unidades `FOR SHARE` →
 * almacenes `FOR SHARE` → filas de `inventories` por `(warehouse_id,
 * variant_id)`. Los ids se pasan a minúsculas al entrar (como los devuelve
 * PostgreSQL), así que la deduplicación, el orden y las claves del mapa no
 * dependen de cómo los escribió el llamador.
 */
@Injectable()
export class InventoryLedgerService {
  /**
   * Bloquea (y crea en 0 si faltan) los saldos de `keys`. Clave del mapa:
   * `${warehouseId}:${variantId}` en minúsculas. Repetirlo en la misma
   * transacción no espera ni cambia `updated_at`.
   */
  async lock(
    tx: Tx,
    organizationId: string,
    keys: readonly StockKey[],
    options: { alsoRequireActive?: readonly string[] } = {},
  ): Promise<Map<string, LockedStock>> {
    const unique = new Map<string, StockKey>();
    for (const key of keys) {
      const variantId = key.variantId.toLowerCase();
      const warehouseId = key.warehouseId.toLowerCase();
      const id = stockKey(warehouseId, variantId);
      const seen = unique.get(id);
      unique.set(id, {
        variantId,
        warehouseId,
        line: seen ? minLine(seen.line, key.line) : key.line,
      });
    }
    const sorted = [...unique.values()].sort(
      (a, b) =>
        compareText(a.warehouseId, b.warehouseId) ||
        compareText(a.variantId, b.variantId),
    );

    // 1. Variantes de la organización.
    const variantLines = new Map<string, number | undefined>();
    for (const key of sorted) {
      variantLines.set(
        key.variantId,
        variantLines.has(key.variantId)
          ? minLine(variantLines.get(key.variantId), key.line)
          : key.line,
      );
    }
    const variantIds = [...variantLines.keys()];
    const variants = await tx.$queryRaw<
      { id: string; product_id: string; sku: string }[]
    >`
      SELECT id, product_id, sku FROM product_variants
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${variantIds}::uuid[])`;
    const variantById = new Map(variants.map((v) => [v.id, v]));
    const missingVariants = variantIds.filter((id) => !variantById.has(id));
    if (missingVariants.length > 0) {
      throw invalidVariant(
        missingVariants
          .map((id) => variantLines.get(id))
          .reduce(minLine, undefined),
      );
    }

    // 2. Productos FOR SHARE.
    const productIds = [...new Set(variants.map((v) => v.product_id))];
    await tx.$queryRaw`
      SELECT id FROM products
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${productIds}::uuid[])
      ORDER BY id FOR SHARE`;

    // 3. Unidad de cada producto (sentencia nueva: ve un cambio de unidad
    //    confirmado mientras esperaba) y unidades FOR SHARE.
    const products = await tx.$queryRaw<{ id: string; unit_id: string }[]>`
      SELECT id, unit_id FROM products
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${productIds}::uuid[])`;
    const unitByProduct = new Map(products.map((p) => [p.id, p.unit_id]));
    const unitIds = [...new Set(products.map((p) => p.unit_id))];
    await tx.$queryRaw`
      SELECT id FROM units
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${unitIds}::uuid[])
      ORDER BY id FOR SHARE`;

    // 4. Precisión y símbolo (otra sentencia nueva, por la misma razón).
    const units = await tx.$queryRaw<
      { id: string; precision: number; symbol: string }[]
    >`
      SELECT id, precision, symbol FROM units
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${unitIds}::uuid[])`;
    const unitById = new Map(
      units.map((u) => [
        u.id,
        { id: u.id, symbol: u.symbol, precision: Number(u.precision) },
      ]),
    );

    // 5. Almacenes FOR SHARE: los de las claves y los que además deben estar activos.
    const warehouseIds = [
      ...new Set([
        ...sorted.map((k) => k.warehouseId),
        ...(options.alsoRequireActive ?? []).map((id) => id.toLowerCase()),
      ]),
    ];
    const warehouses = await tx.$queryRaw<{ id: string; is_active: boolean }[]>`
      SELECT id, is_active FROM warehouses
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${warehouseIds}::uuid[])
      ORDER BY id FOR SHARE`;
    if (warehouses.length !== warehouseIds.length) {
      throw invalidWarehouse(400);
    }
    if (warehouses.some((w) => !w.is_active)) {
      throw invalidWarehouse(409);
    }

    // 6. Un upsert con bloqueo por clave, en orden de (warehouse_id, variant_id).
    const locked = new Map<string, LockedStock>();
    for (const key of sorted) {
      const [row] = await tx.$queryRaw<InventoryRow[]>`
        INSERT INTO inventories (id, organization_id, variant_id, warehouse_id, created_at, updated_at)
        VALUES (uuidv7(), ${organizationId}::uuid, ${key.variantId}::uuid, ${key.warehouseId}::uuid, now(), now())
        ON CONFLICT (organization_id, variant_id, warehouse_id)
        DO UPDATE SET organization_id = inventories.organization_id
        RETURNING id, on_hand, reserved_quantity, average_cost, minimum_quantity, last_movement_seq, updated_at`;
      const variant = variantById.get(key.variantId)!;
      const unit = unitById.get(unitByProduct.get(variant.product_id)!)!;
      locked.set(stockKey(key.warehouseId, key.variantId), {
        inventoryId: row.id,
        variantId: key.variantId,
        warehouseId: key.warehouseId,
        onHand: new Prisma.Decimal(row.on_hand),
        reservedQuantity: new Prisma.Decimal(row.reserved_quantity),
        averageCost:
          row.average_cost === null
            ? null
            : new Prisma.Decimal(row.average_cost),
        minimumQuantity:
          row.minimum_quantity === null
            ? null
            : new Prisma.Decimal(row.minimum_quantity),
        lastMovementSeq: Number(row.last_movement_seq),
        updatedAt: row.updated_at,
        sku: variant.sku,
        productId: variant.product_id,
        unit,
      });
    }
    return locked;
  }

  /**
   * Registra los movimientos en el orden de `lines` y actualiza los saldos.
   * Nada se escribe si una línea falla. Devuelve los movimientos (con `line`,
   * en el orden de `lines`), un saldo final por clave y los tramos de costo
   * resuelto: una entrada con costo del documento sobre existencia negativa
   * costea, FIFO por `sequence`, las salidas de venta sin costo de ventas
   * vigentes (`allocateCostResolution`). Las salidas pendientes se leen con
   * la fila del saldo ya bloqueada, así que una venta en negativo y una
   * entrada simultánea sobre el mismo saldo se serializan.
   */
  async record(
    tx: Tx,
    input: RecordMovementsInput,
  ): Promise<{
    movements: LedgerMovement[];
    balances: LedgerBalance[];
    resolutions: LedgerCostResolution[];
  }> {
    if (input.lines.length === 0) {
      throw new Error('InventoryLedgerService.record: lines vacío');
    }
    const lines = input.lines.map((line) => ({
      ...line,
      variantId: line.variantId.toLowerCase(),
      warehouseId: line.warehouseId.toLowerCase(),
    }));
    for (const line of lines) {
      assertQuantity(line.quantity);
      assertSource(line.type, input.source);
      if (
        line.direction === 'inbound' &&
        line.unitCost === null &&
        line.type !== 'sale_cancellation'
      ) {
        throw new Error(
          `InventoryLedgerService: unitCost null solo con sale_cancellation (${line.type})`,
        );
      }
    }

    const locked = await this.lock(
      tx,
      input.organizationId,
      lines.map((l) => ({
        variantId: l.variantId,
        warehouseId: l.warehouseId,
        line: l.line,
      })),
      { alsoRequireActive: input.alsoRequireActive },
    );

    const allowNegative = input.allowNegative === true;
    let organizationAllowsNegative = false;
    if (allowNegative) {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: input.organizationId },
        select: { allowNegativeStock: true },
      });
      organizationAllowsNegative = organization.allowNegativeStock;
    }

    const state = new Map(
      [...locked].map(([key, s]) => [
        key,
        {
          onHand: s.onHand,
          reservedQuantity: s.reservedQuantity,
          averageCost: s.averageCost,
          lastMovementSeq: s.lastMovementSeq,
        },
      ]),
    );
    const planned: PlannedMovement[] = [];
    const data: Prisma.InventoryMovementCreateManyInput[] = [];
    // Salidas pendientes de costo por clave, leídas una vez y descontadas en
    // memoria conforme las cubren las entradas de esta llamada.
    const pendingByKey = new Map<string, PendingOutbound[]>();
    const allocations: {
      lineIndex: number;
      variantId: string;
      warehouseId: string;
      outboundMovementId: string;
      quantity: Decimal;
      unitCost: Decimal;
      amount: Decimal;
    }[] = [];
    for (const [lineIndex, line] of lines.entries()) {
      const key = stockKey(line.warehouseId, line.variantId);
      const stock = locked.get(key)!;
      const current = state.get(key)!;
      if (!fitsPrecision(line.quantity, stock.unit.precision)) {
        throw invalidQuantityPrecision(
          line.line,
          stock.sku,
          stock.unit.symbol,
          stock.unit.precision,
        );
      }
      let quantity: Decimal;
      let unitCost: Decimal | null;
      let onHandAfter: Decimal;
      let averageCostAfter: Decimal | null;
      if (line.direction === 'inbound') {
        if (
          line.type === 'initial_stock' &&
          current.lastMovementSeq !== 0 &&
          (await this.hasNonSaleMovements(tx, input.organizationId, line))
        ) {
          throw initialStockExists(line.line, stock.sku);
        }
        // Costo del documento; la cancelación sin costo toma el resuelto.
        let documentCost = line.unitCost;
        if (line.type === 'sale_cancellation' && line.unitCost == null) {
          documentCost = resolvedUnitCost(
            await saleOutboundResolutions(tx, {
              organizationId: input.organizationId,
              saleId: input.source.saleId!,
              variantId: line.variantId,
              warehouseId: line.warehouseId,
            }),
          );
        }
        const plan =
          line.type === 'sale_cancellation' && documentCost == null
            ? planInboundWithoutCost(current, line.quantity)
            : planInbound(current, line.quantity, documentCost ?? null);
        if ('problem' in plan) {
          throw unitCostRequired(line.line, stock.sku);
        }
        if (documentCost != null && current.onHand.isNegative()) {
          let pending = pendingByKey.get(key);
          if (!pending) {
            pending = await pendingCostOutbounds(tx, {
              organizationId: input.organizationId,
              variantId: line.variantId,
              warehouseId: line.warehouseId,
              excludeSaleId:
                line.type === 'sale_cancellation'
                  ? input.source.saleId
                  : undefined,
            });
            pendingByKey.set(key, pending);
          }
          const slices = allocateCostResolution({
            onHandBefore: current.onHand,
            quantity: line.quantity,
            unitCost: documentCost,
            pending,
          });
          for (const slice of slices) {
            const outbound = pending.find(
              (p) => p.movementId === slice.movementId,
            )!;
            outbound.pendingQuantity = outbound.pendingQuantity.minus(
              slice.quantity,
            );
            allocations.push({
              lineIndex,
              variantId: line.variantId,
              warehouseId: line.warehouseId,
              outboundMovementId: slice.movementId,
              quantity: slice.quantity,
              unitCost: slice.unitCost,
              amount: slice.amount,
            });
          }
        }
        quantity = line.quantity;
        ({ unitCost, onHandAfter, averageCostAfter } = plan);
      } else {
        const plan = planOutbound(current, line.quantity, {
          limit: input.limit ?? 'on_hand',
          allowNegative,
          organizationAllowsNegative,
        });
        if ('problem' in plan) {
          throw insufficientStock(
            line.line,
            stock.sku,
            formatQuantity(plan.available, stock.unit.precision),
          );
        }
        quantity = line.quantity.negated();
        ({ unitCost, onHandAfter, averageCostAfter } = plan);
      }
      current.onHand = onHandAfter;
      current.averageCost = averageCostAfter;
      current.lastMovementSeq += 1;
      planned.push({
        variantId: line.variantId,
        warehouseId: line.warehouseId,
        sequence: current.lastMovementSeq,
        line: line.line,
      });
      data.push({
        organizationId: input.organizationId,
        variantId: line.variantId,
        warehouseId: line.warehouseId,
        sequence: current.lastMovementSeq,
        type: line.type,
        quantity,
        unitCost,
        onHandAfter,
        averageCostAfter,
        adjustmentId: input.source.adjustmentId ?? null,
        transferId: input.source.transferId ?? null,
        saleId: input.source.saleId ?? null,
        goodsReceiptId: input.source.goodsReceiptId ?? null,
        createdById: input.actorId,
      });
    }

    const rows = await tx.inventoryMovement.createManyAndReturn({ data });
    const movements: LedgerMovement[] = attachLines(rows, planned).map(
      (row) => ({
        id: row.id,
        variantId: row.variantId,
        warehouseId: row.warehouseId,
        sequence: row.sequence,
        type: row.type,
        quantity: row.quantity,
        unitCost: row.unitCost,
        onHandAfter: row.onHandAfter,
        averageCostAfter: row.averageCostAfter,
        createdAt: row.createdAt,
        ...(row.line === undefined ? {} : { line: row.line }),
      }),
    );

    let resolutions: LedgerCostResolution[] = [];
    if (allocations.length > 0) {
      const created = await tx.inventoryCostResolution.createManyAndReturn({
        data: allocations.map((a) => ({
          organizationId: input.organizationId,
          variantId: a.variantId,
          warehouseId: a.warehouseId,
          outboundMovementId: a.outboundMovementId,
          inboundMovementId: movements[a.lineIndex].id,
          quantity: a.quantity,
          unitCost: a.unitCost,
          amount: a.amount,
        })),
      });
      resolutions = created.map((r) => ({
        id: r.id,
        variantId: r.variantId,
        warehouseId: r.warehouseId,
        outboundMovementId: r.outboundMovementId,
        inboundMovementId: r.inboundMovementId,
        quantity: r.quantity,
        unitCost: r.unitCost,
        amount: r.amount,
      }));
    }

    const balances: LedgerBalance[] = [];
    for (const [key, stock] of locked) {
      const final = state.get(key)!;
      const updated = await tx.inventory.update({
        where: { id: stock.inventoryId },
        data: {
          onHand: final.onHand,
          averageCost: final.averageCost,
          lastMovementSeq: final.lastMovementSeq,
        },
      });
      balances.push(toBalance(updated));
    }
    return { movements, balances, resolutions };
  }

  /**
   * Existencia inicial tras vender (RF-53): un saldo con movimientos admite
   * `initial_stock` si todos son de ventas (`sale`, `sale_cancellation`).
   * Corre con el saldo ya bloqueado (design §12.1).
   */
  private async hasNonSaleMovements(
    tx: Tx,
    organizationId: string,
    key: { variantId: string; warehouseId: string },
  ): Promise<boolean> {
    const [row] = await tx.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM inventory_movements
        WHERE organization_id = ${organizationId}::uuid
          AND variant_id = ${key.variantId}::uuid
          AND warehouse_id = ${key.warehouseId}::uuid
          AND type NOT IN ('sale', 'sale_cancellation')
      ) AS "exists"`;
    return row.exists;
  }

  /** Reserva (design §5.4): sin movimiento; mueve `updated_at`. */
  async reserve(
    tx: Tx,
    input: {
      organizationId: string;
      variantId: string;
      warehouseId: string;
      quantity: Decimal;
    },
  ): Promise<LedgerBalance> {
    const stock = await this.lockOne(tx, input);
    const plan = planReserve(stock, input.quantity);
    if ('problem' in plan) {
      throw insufficientStock(
        undefined,
        stock.sku,
        formatQuantity(plan.available, stock.unit.precision),
      );
    }
    return toBalance(
      await tx.inventory.update({
        where: { id: stock.inventoryId },
        data: { reservedQuantity: plan.reservedQuantity },
      }),
    );
  }

  /** Liberación: el reservado nunca baja de 0. */
  async release(
    tx: Tx,
    input: {
      organizationId: string;
      variantId: string;
      warehouseId: string;
      quantity: Decimal;
    },
  ): Promise<LedgerBalance> {
    const stock = await this.lockOne(tx, input);
    const plan = planRelease(stock, input.quantity);
    return toBalance(
      await tx.inventory.update({
        where: { id: stock.inventoryId },
        data: { reservedQuantity: plan.reservedQuantity },
      }),
    );
  }

  private async lockOne(
    tx: Tx,
    input: {
      organizationId: string;
      variantId: string;
      warehouseId: string;
      quantity: Decimal;
    },
  ): Promise<LockedStock> {
    assertQuantity(input.quantity);
    const locked = await this.lock(tx, input.organizationId, [
      { variantId: input.variantId, warehouseId: input.warehouseId },
    ]);
    const stock = locked.get(
      stockKey(input.warehouseId.toLowerCase(), input.variantId.toLowerCase()),
    )!;
    if (!fitsPrecision(input.quantity, stock.unit.precision)) {
      throw invalidQuantityPrecision(
        undefined,
        stock.sku,
        stock.unit.symbol,
        stock.unit.precision,
      );
    }
    return stock;
  }
}
