import { Prisma, type TaxProfile } from '../../generated/prisma/client.js';
import { formatQuantity } from '../inventory/domain/quantity.js';
import { searchFilter } from '../inventory/stock-queries.js';
import type { Tx } from './commerce-tx.js';
import type { SessionStats } from './sales-mappers.js';
import type { PosVariant, TicketBlock } from './sales.types.js';

type Decimal = Prisma.Decimal;

/** Cualquier cliente con `$queryRaw` (el raíz o una transacción). */
export type QueryClient = Pick<Tx, '$queryRaw'>;

const decimal = (value: Decimal | string | number) => new Prisma.Decimal(value);

/**
 * Efectivo esperado de una sesión (design §8.3): fondo + Σ `cash_movements`
 * con signo. El cierre y el corte usan esta misma consulta.
 */
export async function expectedCashOf(
  client: QueryClient,
  organizationId: string,
  sessionId: string,
): Promise<Decimal> {
  const [row] = await client.$queryRaw<{ expected: Decimal }[]>`
    SELECT s.opening_float + COALESCE((SELECT sum(m.amount) FROM cash_movements m
           WHERE m.organization_id = s.organization_id AND m.cash_session_id = s.id), 0) AS expected
    FROM cash_sessions s
    WHERE s.organization_id = ${organizationId}::uuid AND s.id = ${sessionId}::uuid`;
  return decimal(row.expected);
}

/**
 * Ventas `completed` (número y total) y efectivo esperado en vivo de varias
 * sesiones, en una consulta. Clave: id de la sesión.
 */
export async function sessionStats(
  client: QueryClient,
  organizationId: string,
  sessionIds: readonly string[],
): Promise<Map<string, SessionStats>> {
  if (sessionIds.length === 0) {
    return new Map();
  }
  const rows = await client.$queryRaw<
    {
      id: string;
      sales_count: number;
      sales_total: Decimal;
      expected: Decimal;
    }[]
  >`
    SELECT s.id,
           (SELECT count(*)::int FROM sales x
            WHERE x.organization_id = s.organization_id AND x.cash_session_id = s.id
              AND x.status = 'completed') AS sales_count,
           COALESCE((SELECT sum(x.total) FROM sales x
            WHERE x.organization_id = s.organization_id AND x.cash_session_id = s.id
              AND x.status = 'completed'), 0) AS sales_total,
           s.opening_float + COALESCE((SELECT sum(m.amount) FROM cash_movements m
            WHERE m.organization_id = s.organization_id AND m.cash_session_id = s.id), 0) AS expected
    FROM cash_sessions s
    WHERE s.organization_id = ${organizationId}::uuid AND s.id = ANY(${[...sessionIds]}::uuid[])`;
  return new Map(
    rows.map((row) => [
      row.id,
      {
        salesCount: Number(row.sales_count),
        salesTotal: decimal(row.sales_total),
        expectedCash: decimal(row.expected),
      },
    ]),
  );
}

/** Datos **vigentes** del ticket de una sucursal (design §15.2, S-16). */
export async function ticketBlock(
  client: QueryClient,
  organizationId: string,
  branchId: string,
): Promise<TicketBlock> {
  const [row] = await client.$queryRaw<
    {
      trade_name: string;
      footer: string | null;
      branch_name: string;
      address: string | null;
      phone: string | null;
    }[]
  >`
    SELECT COALESCE(o.trade_name, o.name) AS trade_name, o.ticket_footer AS footer,
           b.name AS branch_name, b.address, b.phone
    FROM organizations o
    JOIN branches b ON b.organization_id = o.id AND b.id = ${branchId}::uuid
    WHERE o.id = ${organizationId}::uuid`;
  return {
    tradeName: row.trade_name,
    footer: row.footer,
    branchName: row.branch_name,
    address: row.address,
    phone: row.phone,
  };
}

interface PosVariantSqlRow {
  variant_id: string;
  sku: string;
  product_name: string;
  variant_name: string;
  unit_code: string;
  unit_symbol: string;
  unit_precision: number;
  unit_allows_fraction: boolean;
  primary_barcode: string | null;
  price: Decimal | null;
  tax_profile: string | null;
  on_hand: Decimal;
}

const POS_COLUMNS = Prisma.sql`
  v.id AS variant_id, v.sku::text AS sku, p.name AS product_name, v.name AS variant_name,
  u.code::text AS unit_code, u.symbol AS unit_symbol, u.precision AS unit_precision,
  u.allows_fraction AS unit_allows_fraction,
  (SELECT b.code FROM barcodes b
   WHERE b.organization_id = v.organization_id AND b.variant_id = v.id AND b.is_primary
   LIMIT 1) AS primary_barcode,
  pr.price, pr.tax_profile::text AS tax_profile,
  COALESCE(i.on_hand, 0) AS on_hand`;

const posFrom = (warehouseId: string) => Prisma.sql`
  FROM product_variants v
  JOIN products p ON p.organization_id = v.organization_id AND p.id = v.product_id
  JOIN units u ON u.organization_id = p.organization_id AND u.id = p.unit_id
  LEFT JOIN product_prices pr ON pr.organization_id = v.organization_id
    AND pr.variant_id = v.id AND pr.valid_to IS NULL
  LEFT JOIN inventories i ON i.organization_id = v.organization_id
    AND i.variant_id = v.id AND i.warehouse_id = ${warehouseId}::uuid`;

function toPosVariant(row: PosVariantSqlRow): PosVariant {
  const precision = Number(row.unit_precision);
  return {
    variantId: row.variant_id,
    sku: row.sku,
    productName: row.product_name,
    variantName: row.variant_name,
    unit: {
      code: row.unit_code,
      symbol: row.unit_symbol,
      precision,
      allowsFraction: row.unit_allows_fraction,
    },
    primaryBarcode: row.primary_barcode,
    price: row.price === null ? null : decimal(row.price).toFixed(2),
    taxProfile: row.tax_profile,
    onHand: formatQuantity(decimal(row.on_hand), precision),
  };
}

/**
 * Búsqueda del POS (design §15.1): la misma de `listVariantOptions`, solo
 * variantes y productos activos, con el precio vigente (o `null`) y la
 * existencia en el almacén de la sesión. Orden `p.name, v.name, v.id`.
 */
export async function listPosVariants(
  client: QueryClient,
  filter: {
    organizationId: string;
    warehouseId: string;
    search?: string;
    page: number;
    pageSize: number;
  },
): Promise<{ rows: PosVariant[]; total: number }> {
  const conditions = [
    Prisma.sql`v.organization_id = ${filter.organizationId}::uuid`,
    Prisma.sql`v.is_active AND p.is_active`,
  ];
  if (filter.search) {
    conditions.push(searchFilter(filter.search));
  }
  const from = Prisma.sql`${posFrom(filter.warehouseId)}
    WHERE ${Prisma.join(conditions, ' AND ')}`;
  const rows = await client.$queryRaw<PosVariantSqlRow[]>`
    SELECT ${POS_COLUMNS}
    ${from}
    ORDER BY p.name, v.name, v.id
    LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`;
  const [{ total }] = await client.$queryRaw<{ total: number }[]>`
    SELECT count(*)::int AS total ${from}`;
  return { rows: rows.map(toPosVariant), total };
}

/**
 * Variante activa por código de barras exacto o, si no hay, por SKU exacto
 * (`citext`: sin distinguir mayúsculas). `null` si no hay.
 */
export async function findPosVariantByCode(
  client: QueryClient,
  filter: { organizationId: string; warehouseId: string; code: string },
): Promise<PosVariant | null> {
  const { organizationId, warehouseId, code } = filter;
  const active = Prisma.sql`v.organization_id = ${organizationId}::uuid AND v.is_active AND p.is_active`;
  const [byBarcode] = await client.$queryRaw<PosVariantSqlRow[]>`
    SELECT ${POS_COLUMNS}
    ${posFrom(warehouseId)}
    JOIN barcodes bc ON bc.organization_id = v.organization_id AND bc.variant_id = v.id
    WHERE ${active} AND bc.organization_id = ${organizationId}::uuid AND bc.code = ${code}
    LIMIT 1`;
  if (byBarcode) {
    return toPosVariant(byBarcode);
  }
  const [bySku] = await client.$queryRaw<PosVariantSqlRow[]>`
    SELECT ${POS_COLUMNS}
    ${posFrom(warehouseId)}
    WHERE ${active} AND v.sku = ${code}::citext
    LIMIT 1`;
  return bySku ? toPosVariant(bySku) : null;
}

/** Variante con su catálogo vigente para cotizar o vender (design §6.1 paso 4). */
export interface SaleCatalogRow {
  variantId: string;
  variantActive: boolean;
  productActive: boolean;
  sku: string;
  variantName: string;
  productId: string;
  productName: string;
  unit: { code: string; symbol: string; precision: number };
  price: Decimal | null;
  taxProfile: TaxProfile | null;
  taxRate: Decimal | null;
  /** Existencia en el almacén (0 sin fila de `inventories`). */
  onHand: Decimal;
}

/**
 * Catálogo vigente de las variantes de la organización: estado, nombres,
 * unidad, precio con `valid_to IS NULL` y existencia en el almacén
 * (`LEFT JOIN`, sin crear filas). Una variante ajena o inexistente no
 * aparece. Clave: id en minúsculas.
 */
export async function loadSaleCatalog(
  client: QueryClient,
  organizationId: string,
  warehouseId: string,
  variantIds: readonly string[],
): Promise<Map<string, SaleCatalogRow>> {
  const rows = await client.$queryRaw<
    {
      variant_id: string;
      v_active: boolean;
      p_active: boolean;
      sku: string;
      variant_name: string;
      product_id: string;
      product_name: string;
      unit_code: string;
      unit_symbol: string;
      unit_precision: number;
      price: Decimal | null;
      tax_profile: TaxProfile | null;
      tax_rate: Decimal | null;
      on_hand: Decimal;
    }[]
  >`
    SELECT v.id AS variant_id, v.is_active AS v_active, p.is_active AS p_active,
           v.sku::text AS sku, v.name AS variant_name, p.id AS product_id, p.name AS product_name,
           u.code::text AS unit_code, u.symbol AS unit_symbol, u.precision AS unit_precision,
           pr.price, pr.tax_profile, pr.tax_rate, COALESCE(i.on_hand, 0) AS on_hand
    ${posFrom(warehouseId)}
    WHERE v.organization_id = ${organizationId}::uuid
      AND v.id = ANY(${variantIds.map((id) => id.toLowerCase())}::uuid[])`;
  return new Map(
    rows.map((row) => [
      row.variant_id,
      {
        variantId: row.variant_id,
        variantActive: row.v_active,
        productActive: row.p_active,
        sku: row.sku,
        variantName: row.variant_name,
        productId: row.product_id,
        productName: row.product_name,
        unit: {
          code: row.unit_code,
          symbol: row.unit_symbol,
          precision: Number(row.unit_precision),
        },
        price: row.price === null ? null : decimal(row.price),
        taxProfile: row.tax_profile,
        taxRate: row.tax_rate === null ? null : decimal(row.tax_rate),
        onHand: decimal(row.on_hand),
      },
    ]),
  );
}
