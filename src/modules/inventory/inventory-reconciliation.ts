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
    }
  | {
      /**
       * Partida de compra cuyo `received_quantity` no es la suma de sus
       * partidas de recepción, o que, recibida completa, no suma su
       * `gross_amount`/`discount_amount` (design de compras §13).
       */
      kind: 'purchase_item';
      organizationId: string;
      purchaseOrderId: string;
      itemId: string;
    }
  | {
      /**
       * `item`: partida de recepción sin exactamente un movimiento
       * `purchase_receipt` de su recepción y variante con su cantidad y costo.
       * `movement`: movimiento `purchase_receipt` sin partida de recepción.
       * `totals`: totales de la recepción ≠ suma de sus partidas.
       */
      kind: 'purchase_receipt_movements';
      problem: 'item' | 'movement' | 'totals';
      organizationId: string;
      goodsReceiptId: string;
      rowId: string | null;
    };

/** Cualquier cliente que pueda hacer `$queryRaw` (el raíz o una transacción). */
export type ReconciliationClient = Pick<Tx, '$queryRaw'>;

/**
 * Conciliación del libro contra los saldos, las transferencias, las
 * resoluciones de costo (design §12.3) y las recepciones de compra. Solo `SELECT`, sin transacción. Lista vacía = todo cuadra. La usan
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

    // Compras: recibido de cada partida vs sus partidas de recepción.
    const purchaseItems = await client.$queryRaw<
      { organization_id: string; purchase_order_id: string; item_id: string }[]
    >`
      WITH received AS (
        SELECT organization_id, purchase_item_id, SUM(quantity) AS quantity,
               SUM(gross_amount) AS gross, SUM(discount_amount) AS discount
        FROM goods_receipt_items
        WHERE (${org}::uuid IS NULL OR organization_id = ${org}::uuid)
        GROUP BY organization_id, purchase_item_id)
      SELECT p.organization_id, p.purchase_order_id, p.id AS item_id
      FROM purchase_items p
      LEFT JOIN received r ON r.organization_id = p.organization_id AND r.purchase_item_id = p.id
      WHERE (${org}::uuid IS NULL OR p.organization_id = ${org}::uuid)
        AND (p.received_quantity <> COALESCE(r.quantity, 0)
          OR (p.received_quantity = p.quantity
            AND (COALESCE(r.gross, 0) <> p.gross_amount
              OR COALESCE(r.discount, 0) <> p.discount_amount)))
      ORDER BY p.organization_id, p.purchase_order_id, p.id`;
    // Compras: partidas de recepción vs movimientos y totales de la recepción.
    const receipts = await client.$queryRaw<
      {
        problem: 'item' | 'movement' | 'totals';
        organization_id: string;
        goods_receipt_id: string;
        row_id: string | null;
      }[]
    >`
      SELECT 'item' AS problem, g.organization_id, g.goods_receipt_id, g.id AS row_id
      FROM goods_receipt_items g
      WHERE (${org}::uuid IS NULL OR g.organization_id = ${org}::uuid)
        AND (SELECT count(*) FROM inventory_movements m
             WHERE m.organization_id = g.organization_id AND m.goods_receipt_id = g.goods_receipt_id
               AND m.variant_id = g.variant_id AND m.type = 'purchase_receipt'
               AND m.quantity = g.quantity AND m.unit_cost = g.unit_cost) <> 1
      UNION ALL
      SELECT 'movement', m.organization_id, m.goods_receipt_id, m.id
      FROM inventory_movements m
      WHERE (${org}::uuid IS NULL OR m.organization_id = ${org}::uuid)
        AND m.type = 'purchase_receipt'
        AND NOT EXISTS (
          SELECT 1 FROM goods_receipt_items g
          WHERE g.organization_id = m.organization_id AND g.goods_receipt_id = m.goods_receipt_id
            AND g.variant_id = m.variant_id)
      UNION ALL
      SELECT 'totals', r.organization_id, r.id, NULL
      FROM goods_receipts r
      LEFT JOIN (
        SELECT organization_id, goods_receipt_id, SUM(gross_amount) AS gross,
               SUM(discount_amount) AS discount, SUM(tax_amount) AS tax, SUM(total_amount) AS total
        FROM goods_receipt_items
        GROUP BY organization_id, goods_receipt_id) s
        ON s.organization_id = r.organization_id AND s.goods_receipt_id = r.id
      WHERE (${org}::uuid IS NULL OR r.organization_id = ${org}::uuid)
        AND (r.subtotal <> COALESCE(s.gross, 0)
          OR r.discount_total <> COALESCE(s.discount, 0)
          OR r.tax_total <> COALESCE(s.tax, 0)
          OR r.total <> COALESCE(s.total, 0))
      ORDER BY 2, 3, 4`;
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
      ...purchaseItems.map((row): ReconciliationIssue => ({
        kind: 'purchase_item',
        organizationId: row.organization_id,
        purchaseOrderId: row.purchase_order_id,
        itemId: row.item_id,
      })),
      ...receipts.map((row): ReconciliationIssue => ({
        kind: 'purchase_receipt_movements',
        problem: row.problem,
        organizationId: row.organization_id,
        goodsReceiptId: row.goods_receipt_id,
        rowId: row.row_id,
      })),
    ];
  }
}
