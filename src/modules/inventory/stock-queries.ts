import { Prisma, type TaxProfile } from '../../generated/prisma/client.js';
import { escapeLike } from '../../common/escape-like.js';
import { normalizeSearchText } from '../catalog/domain/search-text.js';
import type {
  StockListRow,
  VariantOptionRow,
  VariantRow,
} from './inventory-mappers.js';
import type { Tx } from './inventory-tx.js';

type Decimal = Prisma.Decimal;

/** Cualquier cliente con `$queryRaw` (el raíz o una transacción). */
export type QueryClient = Pick<Tx, '$queryRaw'>;

/**
 * SQL de los listados del inventario (design §9.3.2). Se usa `$queryRaw`
 * porque "bajo mínimo" compara columnas (`on_hand − reserved_quantity <
 * minimum_quantity`), cosa que el `where` de Prisma no expresa.
 */

/**
 * Misma semántica que `GET /products`: nombre normalizado (contiene), SKU o
 * código de barras (prefijo, sin mayúsculas). `%`, `_` y `\` se buscan como
 * texto (`escapeLike`; `\` es el escape por defecto de `LIKE`).
 */
export function searchFilter(term: string): Prisma.Sql {
  const name = `%${escapeLike(normalizeSearchText(term))}%`;
  const prefix = `${escapeLike(term)}%`;
  return Prisma.sql`(
    p.search_name LIKE ${name}
    OR v.sku::text ILIKE ${prefix}
    OR EXISTS (
      SELECT 1 FROM barcodes b
      WHERE b.organization_id = v.organization_id AND b.variant_id = v.id
        AND b.code ILIKE ${prefix}))`;
}

const and = (conditions: Prisma.Sql[]) => Prisma.join(conditions, ' AND ');

const decimal = (value: Decimal | string | number) => new Prisma.Decimal(value);
const decimalOrNull = (value: Decimal | string | number | null) =>
  value === null ? null : new Prisma.Decimal(value);

interface VariantColumns {
  v_id: string;
  v_name: string;
  v_sku: string;
  v_active: boolean;
  p_id: string;
  p_name: string;
  p_active: boolean;
  u_symbol: string;
  u_precision: number;
}

const VARIANT_COLUMNS = Prisma.sql`
  v.id AS v_id, v.name AS v_name, v.sku::text AS v_sku, v.is_active AS v_active,
  p.id AS p_id, p.name AS p_name, p.is_active AS p_active,
  u.symbol AS u_symbol, u.precision AS u_precision`;

const VARIANT_JOINS = Prisma.sql`
  JOIN products p ON p.organization_id = v.organization_id AND p.id = v.product_id
  JOIN units u ON u.organization_id = p.organization_id AND u.id = p.unit_id`;

const toVariantRow = (row: VariantColumns): VariantRow => ({
  id: row.v_id,
  name: row.v_name,
  sku: row.v_sku,
  isActive: row.v_active,
  product: {
    id: row.p_id,
    name: row.p_name,
    isActive: row.p_active,
    unit: { symbol: row.u_symbol, precision: Number(row.u_precision) },
  },
});

export interface StockFilter {
  organizationId: string;
  warehouseId?: string;
  search?: string;
  belowMinimum?: boolean;
  nonZero?: boolean;
  negative?: boolean;
  /** Solo saldos con ventas pendientes de costo. */
  costPending?: boolean;
  page: number;
  pageSize: number;
}

interface StockSqlRow extends VariantColumns {
  cost_pending_quantity: Decimal;
  inventory_id: string;
  on_hand: Decimal;
  reserved_quantity: Decimal;
  average_cost: Decimal | null;
  minimum_quantity: Decimal | null;
  updated_at: Date;
  w_id: string;
  w_code: string;
  w_name: string;
  w_active: boolean;
}

/**
 * Existencias (filas de `inventories`) con filtros. `belowMinimum`,
 * `nonZero`, `negative` y `costPending` solo filtran con `true`. Orden
 * `p.name, v.name, w.code, i.id`.
 */
export async function listStock(
  client: QueryClient,
  filter: StockFilter,
): Promise<{ rows: StockListRow[]; total: number }> {
  const conditions = [
    Prisma.sql`i.organization_id = ${filter.organizationId}::uuid`,
  ];
  if (filter.warehouseId) {
    conditions.push(Prisma.sql`i.warehouse_id = ${filter.warehouseId}::uuid`);
  }
  if (filter.search) {
    conditions.push(searchFilter(filter.search));
  }
  if (filter.belowMinimum === true) {
    conditions.push(
      Prisma.sql`i.minimum_quantity IS NOT NULL AND i.on_hand - i.reserved_quantity < i.minimum_quantity`,
    );
  }
  if (filter.nonZero === true) {
    conditions.push(Prisma.sql`i.on_hand <> 0`);
  }
  if (filter.negative === true) {
    conditions.push(Prisma.sql`i.on_hand < 0`);
  }
  if (filter.costPending === true) {
    conditions.push(Prisma.sql`${COST_PENDING_QUANTITY_SQL} > 0`);
  }
  const from = Prisma.sql`
    FROM inventories i
    JOIN warehouses w ON w.organization_id = i.organization_id AND w.id = i.warehouse_id
    JOIN product_variants v ON v.organization_id = i.organization_id AND v.id = i.variant_id
    ${VARIANT_JOINS}
    WHERE ${and(conditions)}`;
  const [rows, [{ total }]] = await Promise.all([
    client.$queryRaw<StockSqlRow[]>`
      SELECT i.id AS inventory_id, i.on_hand, i.reserved_quantity, i.average_cost,
             i.minimum_quantity, i.updated_at,
             ${COST_PENDING_QUANTITY_SQL} AS cost_pending_quantity,
             w.id AS w_id, w.code AS w_code, w.name AS w_name, w.is_active AS w_active,
             ${VARIANT_COLUMNS}
      ${from}
      ORDER BY p.name, v.name, w.code, i.id
      LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
    client.$queryRaw<
      { total: number }[]
    >`SELECT count(*)::int AS total ${from}`,
  ]);
  return {
    total,
    rows: rows.map((row) => ({
      inventoryId: row.inventory_id,
      onHand: decimal(row.on_hand),
      reservedQuantity: decimal(row.reserved_quantity),
      averageCost: decimalOrNull(row.average_cost),
      minimumQuantity: decimalOrNull(row.minimum_quantity),
      updatedAt: row.updated_at,
      costPendingQuantity: decimal(row.cost_pending_quantity),
      warehouse: {
        id: row.w_id,
        code: row.w_code,
        name: row.w_name,
        isActive: row.w_active,
      },
      variant: toVariantRow(row),
    })),
  };
}

export interface VariantOptionsFilter {
  organizationId: string;
  warehouseId: string;
  search?: string;
  includeInactive: boolean;
  page: number;
  pageSize: number;
}

interface VariantOptionSqlRow extends VariantColumns {
  tax_profile: TaxProfile;
  primary_barcode: string | null;
  on_hand: Decimal;
  reserved_quantity: Decimal;
  average_cost: Decimal | null;
}

/**
 * Buscador de variantes de los documentos, con la existencia en el almacén
 * pedido (`LEFT JOIN`: sin fila sale en 0). Sin `includeInactive`, solo
 * variantes y productos activos. Orden `p.name, v.name, v.id`.
 */
export async function listVariantOptions(
  client: QueryClient,
  filter: VariantOptionsFilter,
): Promise<{ rows: VariantOptionRow[]; total: number }> {
  const conditions = [
    Prisma.sql`v.organization_id = ${filter.organizationId}::uuid`,
  ];
  if (!filter.includeInactive) {
    conditions.push(Prisma.sql`v.is_active AND p.is_active`);
  }
  if (filter.search) {
    conditions.push(searchFilter(filter.search));
  }
  const from = Prisma.sql`
    FROM product_variants v
    ${VARIANT_JOINS}
    LEFT JOIN inventories i ON i.organization_id = v.organization_id
      AND i.variant_id = v.id AND i.warehouse_id = ${filter.warehouseId}::uuid
    WHERE ${and(conditions)}`;
  const [rows, [{ total }]] = await Promise.all([
    client.$queryRaw<VariantOptionSqlRow[]>`
      SELECT ${VARIANT_COLUMNS},
             p.tax_profile::text AS tax_profile,
             (SELECT b.code FROM barcodes b
              WHERE b.organization_id = v.organization_id AND b.variant_id = v.id AND b.is_primary
              LIMIT 1) AS primary_barcode,
             COALESCE(i.on_hand, 0) AS on_hand,
             COALESCE(i.reserved_quantity, 0) AS reserved_quantity,
             i.average_cost
      ${from}
      ORDER BY p.name, v.name, v.id
      LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
    client.$queryRaw<
      { total: number }[]
    >`SELECT count(*)::int AS total ${from}`,
  ]);
  return {
    total,
    rows: rows.map((row) => ({
      variant: toVariantRow(row),
      taxProfile: row.tax_profile,
      primaryBarcode: row.primary_barcode,
      onHand: decimal(row.on_hand),
      reservedQuantity: decimal(row.reserved_quantity),
      averageCost: decimalOrNull(row.average_cost),
    })),
  };
}

/**
 * Salidas de venta sin costo de ventas `completed` (alias `m`) con lo vendido
 * (`sold_quantity`, positivo) y lo ya resuelto (`resolved_quantity`). Lo
 * pendiente de costo es la diferencia (inventario.md, "Costo de lo vendido
 * sin existencia"). `where` filtra sobre `m` y puede referirse a la consulta
 * que lo contiene. Usa `inventory_movements_cost_pending_idx`.
 */
export function costPendingOutboundsSql(where: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT m.id, m.organization_id, m.variant_id, m.warehouse_id, m.sequence, m.sale_id,
           -m.quantity AS sold_quantity,
           COALESCE((SELECT SUM(r.quantity) FROM inventory_cost_resolutions r
                     WHERE r.organization_id = m.organization_id
                       AND r.outbound_movement_id = m.id), 0) AS resolved_quantity
    FROM inventory_movements m
    JOIN sales s ON s.organization_id = m.organization_id AND s.id = m.sale_id
    WHERE m.type = 'sale' AND m.unit_cost IS NULL AND s.status = 'completed'
      AND ${where}`;
}

/**
 * Cantidad pendiente de costo del saldo `i` (alias de `inventories` en la
 * consulta que lo contiene), 0 si no hay.
 */
export const COST_PENDING_QUANTITY_SQL = Prisma.sql`(
  SELECT COALESCE(SUM(x.sold_quantity - x.resolved_quantity), 0)
  FROM (${costPendingOutboundsSql(
    Prisma.sql`m.organization_id = i.organization_id AND m.variant_id = i.variant_id AND m.warehouse_id = i.warehouse_id`,
  )}) x)`;

/**
 * Salidas pendientes de costo de un saldo, en orden de `sequence` (FIFO),
 * sin las de `excludeSaleId` (la venta que se está cancelando). Se lee con
 * la fila de `inventories` ya bloqueada.
 */
export async function pendingCostOutbounds(
  client: QueryClient,
  key: {
    organizationId: string;
    variantId: string;
    warehouseId: string;
    excludeSaleId?: string;
  },
): Promise<
  { movementId: string; sequence: number; pendingQuantity: Decimal }[]
> {
  const exclude = key.excludeSaleId ?? null;
  const rows = await client.$queryRaw<
    { id: string; sequence: number; pending: Decimal }[]
  >`
    SELECT x.id, x.sequence, x.sold_quantity - x.resolved_quantity AS pending
    FROM (${costPendingOutboundsSql(Prisma.sql`
      m.organization_id = ${key.organizationId}::uuid
      AND m.variant_id = ${key.variantId}::uuid
      AND m.warehouse_id = ${key.warehouseId}::uuid
      AND (${exclude}::uuid IS NULL OR m.sale_id <> ${exclude}::uuid)`)}) x
    WHERE x.sold_quantity - x.resolved_quantity > 0
    ORDER BY x.sequence`;
  return rows.map((row) => ({
    movementId: row.id,
    sequence: Number(row.sequence),
    pendingQuantity: decimal(row.pending),
  }));
}

/** Tramos que costearon la salida `sale` de una venta (variante y almacén). */
export async function saleOutboundResolutions(
  client: QueryClient,
  key: {
    organizationId: string;
    saleId: string;
    variantId: string;
    warehouseId: string;
  },
): Promise<{ quantity: Decimal; unitCost: Decimal }[]> {
  const rows = await client.$queryRaw<
    { quantity: Decimal; unit_cost: Decimal }[]
  >`
    SELECT r.quantity, r.unit_cost
    FROM inventory_movements m
    JOIN inventory_cost_resolutions r
      ON r.organization_id = m.organization_id AND r.outbound_movement_id = m.id
    WHERE m.organization_id = ${key.organizationId}::uuid
      AND m.sale_id = ${key.saleId}::uuid
      AND m.variant_id = ${key.variantId}::uuid
      AND m.warehouse_id = ${key.warehouseId}::uuid
      AND m.type = 'sale' AND m.unit_cost IS NULL`;
  return rows.map((row) => ({
    quantity: decimal(row.quantity),
    unitCost: decimal(row.unit_cost),
  }));
}

/** Cantidad pendiente de costo de un saldo (0 si no hay). */
export async function costPendingQuantity(
  client: QueryClient,
  key: { organizationId: string; variantId: string; warehouseId: string },
): Promise<Decimal> {
  const [row] = await client.$queryRaw<{ pending: Decimal }[]>`
    SELECT COALESCE(SUM(x.sold_quantity - x.resolved_quantity), 0) AS pending
    FROM (${costPendingOutboundsSql(Prisma.sql`
      m.organization_id = ${key.organizationId}::uuid
      AND m.variant_id = ${key.variantId}::uuid
      AND m.warehouse_id = ${key.warehouseId}::uuid`)}) x`;
  return decimal(row.pending);
}
