import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Tx } from './inventory-tx.js';

type Decimal = Prisma.Decimal;

/** Diferencia encontrada por la conciliación (solo ids y cantidades, sin datos sensibles). */
export type ReconciliationIssue =
  | {
      kind: 'balance';
      organizationId: string;
      inventoryId: string;
      variantId: string;
      warehouseId: string;
      onHand: string;
      lastMovementSeq: number;
      movementsTotal: string;
      movements: number;
      lastOnHandAfter: string | null;
    }
  | {
      kind: 'transfer_item';
      organizationId: string;
      transferId: string;
      itemId: string;
    }
  | {
      kind: 'transfer_movements';
      organizationId: string;
      transferId: string;
    }
  | {
      /**
       * `row`: el tramo no liga una salida de venta sin costo con una entrada
       * posterior con costo, o su costo o importe no cuadran. `outbound`: se
       * resolvió más de lo vendido. `inbound`: la entrada costeó más de lo que
       * cubrió del negativo.
       */
      kind: 'cost_resolution';
      problem: 'row' | 'outbound' | 'inbound';
      organizationId: string;
      movementId: string;
      resolutionId: string | null;
    };

/** Cualquier cliente que pueda hacer `$queryRaw` (el raíz o una transacción). */
export type ReconciliationClient = Pick<Tx, '$queryRaw'>;

/**
 * Conciliación del libro contra los saldos, las transferencias y las
 * resoluciones de costo (design §12.3). Solo `SELECT`, sin transacción. Lista vacía = todo cuadra. La usan
 * las e2e (`expectReconciled`) y `npm run inventory:reconcile`.
 */
@Injectable()
export class InventoryReconciliation {
  async check(
    client: ReconciliationClient,
    organizationId?: string,
  ): Promise<ReconciliationIssue[]> {
    const org = organizationId ?? null;

    // Saldo vs movimientos.
    const balances = await client.$queryRaw<
      {
        id: string;
        organization_id: string;
        variant_id: string;
        warehouse_id: string;
        on_hand: Decimal;
        last_movement_seq: number;
        movements_total: Decimal;
        movements: bigint | number;
        on_hand_after: Decimal | null;
      }[]
    >`
      WITH sums AS (
        SELECT organization_id, variant_id, warehouse_id,
               SUM(quantity) AS total, COUNT(*) AS n, MAX(sequence) AS max_seq
        FROM inventory_movements
        WHERE (${org}::uuid IS NULL OR organization_id = ${org}::uuid)
        GROUP BY organization_id, variant_id, warehouse_id)
      SELECT i.id, i.organization_id, i.variant_id, i.warehouse_id, i.on_hand, i.last_movement_seq,
             COALESCE(s.total, 0) AS movements_total, COALESCE(s.n, 0) AS movements, last.on_hand_after
      FROM inventories i
      LEFT JOIN sums s ON s.organization_id = i.organization_id AND s.variant_id = i.variant_id AND s.warehouse_id = i.warehouse_id
      LEFT JOIN inventory_movements last ON last.organization_id = i.organization_id AND last.variant_id = i.variant_id
        AND last.warehouse_id = i.warehouse_id AND last.sequence = i.last_movement_seq
      WHERE (${org}::uuid IS NULL OR i.organization_id = ${org}::uuid)
        AND (i.on_hand <> COALESCE(s.total, 0)
          OR i.last_movement_seq <> COALESCE(s.n, 0)
          OR i.last_movement_seq <> COALESCE(s.max_seq, 0)
          OR (i.last_movement_seq > 0 AND last.on_hand_after IS DISTINCT FROM i.on_hand))
      ORDER BY i.organization_id, i.id`;

    // Partidas recibidas que no cuadran: enviada = recibida + faltante.
    const items = await client.$queryRaw<
      { organization_id: string; transfer_id: string; item_id: string }[]
    >`
      SELECT t.organization_id, t.id AS transfer_id, i.id AS item_id
      FROM stock_transfer_items i
      JOIN stock_transfers t ON t.organization_id = i.organization_id AND t.id = i.transfer_id
      WHERE (${org}::uuid IS NULL OR t.organization_id = ${org}::uuid)
        AND t.status = 'received'
        AND i.quantity IS DISTINCT FROM i.received_quantity + i.shortage_quantity
      ORDER BY t.organization_id, t.id, i.id`;

    // Transferencias enviadas o recibidas cuyos movimientos no cuadran con las partidas.
    const transfers = await client.$queryRaw<
      { organization_id: string; transfer_id: string }[]
    >`
      WITH items AS (
        SELECT organization_id, transfer_id,
               SUM(quantity) AS sent, COALESCE(SUM(received_quantity), 0) AS received
        FROM stock_transfer_items
        WHERE (${org}::uuid IS NULL OR organization_id = ${org}::uuid)
        GROUP BY organization_id, transfer_id),
      moves AS (
        SELECT organization_id, transfer_id,
               COALESCE(SUM(quantity) FILTER (WHERE type = 'transfer_out'), 0) AS out_total,
               COALESCE(SUM(quantity) FILTER (WHERE type = 'transfer_in'), 0) AS in_total
        FROM inventory_movements
        WHERE transfer_id IS NOT NULL AND (${org}::uuid IS NULL OR organization_id = ${org}::uuid)
        GROUP BY organization_id, transfer_id)
      SELECT t.organization_id, t.id AS transfer_id
      FROM stock_transfers t
      LEFT JOIN items i ON i.organization_id = t.organization_id AND i.transfer_id = t.id
      LEFT JOIN moves m ON m.organization_id = t.organization_id AND m.transfer_id = t.id
      WHERE (${org}::uuid IS NULL OR t.organization_id = ${org}::uuid)
        AND t.status IN ('sent', 'received')
        AND (COALESCE(m.out_total, 0) <> -COALESCE(i.sent, 0)
          OR COALESCE(m.in_total, 0) <> COALESCE(i.received, 0))
      ORDER BY t.organization_id, t.id`;

    // Resolución del costo de lo vendido sin existencia.
    const resolutions = await client.$queryRaw<
      {
        problem: 'row' | 'outbound' | 'inbound';
        organization_id: string;
        movement_id: string;
        resolution_id: string | null;
      }[]
    >`
      SELECT 'row' AS problem, r.organization_id, r.outbound_movement_id AS movement_id, r.id AS resolution_id
      FROM inventory_cost_resolutions r
      JOIN inventory_movements o ON o.organization_id = r.organization_id AND o.id = r.outbound_movement_id
      JOIN inventory_movements i ON i.organization_id = r.organization_id AND i.id = r.inbound_movement_id
      WHERE (${org}::uuid IS NULL OR r.organization_id = ${org}::uuid)
        AND NOT (o.type = 'sale' AND o.unit_cost IS NULL
          AND i.quantity > 0 AND i.unit_cost IS NOT NULL AND i.sequence > o.sequence
          AND r.unit_cost = i.unit_cost AND r.amount = round(r.quantity * r.unit_cost, 2))
      UNION ALL
      SELECT 'outbound', o.organization_id, o.id, NULL
      FROM inventory_cost_resolutions r
      JOIN inventory_movements o ON o.organization_id = r.organization_id AND o.id = r.outbound_movement_id
      WHERE (${org}::uuid IS NULL OR r.organization_id = ${org}::uuid)
      GROUP BY o.organization_id, o.id, o.quantity
      HAVING SUM(r.quantity) > -o.quantity
      UNION ALL
      SELECT 'inbound', i.organization_id, i.id, NULL
      FROM inventory_cost_resolutions r
      JOIN inventory_movements i ON i.organization_id = r.organization_id AND i.id = r.inbound_movement_id
      WHERE (${org}::uuid IS NULL OR r.organization_id = ${org}::uuid)
      GROUP BY i.organization_id, i.id, i.quantity, i.on_hand_after
      HAVING SUM(r.quantity) > LEAST(i.quantity, GREATEST(0, -(i.on_hand_after - i.quantity)))
      ORDER BY 2, 3`;

    return [
      ...balances.map((row): ReconciliationIssue => ({
        kind: 'balance',
        organizationId: row.organization_id,
        inventoryId: row.id,
        variantId: row.variant_id,
        warehouseId: row.warehouse_id,
        onHand: row.on_hand.toFixed(),
        lastMovementSeq: Number(row.last_movement_seq),
        movementsTotal: row.movements_total.toFixed(),
        movements: Number(row.movements),
        lastOnHandAfter:
          row.on_hand_after === null ? null : row.on_hand_after.toFixed(),
      })),
      ...items.map((row): ReconciliationIssue => ({
        kind: 'transfer_item',
        organizationId: row.organization_id,
        transferId: row.transfer_id,
        itemId: row.item_id,
      })),
      ...transfers.map((row): ReconciliationIssue => ({
        kind: 'transfer_movements',
        organizationId: row.organization_id,
        transferId: row.transfer_id,
      })),
      ...resolutions.map((row): ReconciliationIssue => ({
        kind: 'cost_resolution',
        problem: row.problem,
        organizationId: row.organization_id,
        movementId: row.movement_id,
        resolutionId: row.resolution_id,
      })),
    ];
  }
}
