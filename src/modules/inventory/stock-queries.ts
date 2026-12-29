import { Prisma } from '../../generated/prisma/client.js';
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
  page: number;
  pageSize: number;
}

interface StockSqlRow extends VariantColumns {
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
 * `nonZero` y `negative` solo filtran con `true`. Orden `p.name, v.name, w.code, i.id`.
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
      primaryBarcode: row.primary_barcode,
      onHand: decimal(row.on_hand),
      reservedQuantity: decimal(row.reserved_quantity),
      averageCost: decimalOrNull(row.average_cost),
    })),
  };
}
