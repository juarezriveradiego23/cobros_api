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
    };

/** Cualquier cliente que pueda hacer `$queryRaw` (el raíz o una transacción). */
export type ReconciliationClient = Pick<Tx, '$queryRaw'>;

/**
 * Conciliación del libro contra los saldos y las transferencias (design
 * §12.3). Solo `SELECT`, sin transacción. Lista vacía = todo cuadra. La usan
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
    ];
  }
}
