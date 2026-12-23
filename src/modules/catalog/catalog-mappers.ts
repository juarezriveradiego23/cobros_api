import type { Prisma } from '../../generated/prisma/client.js';
import { productNotFound, variantNotFound } from './catalog-errors.js';
import type {
  BarcodeView,
  BrandInfo,
  CategoryInfo,
  CategoryRef,
  CurrentPrice,
  PriceHistoryEntry,
  ProductDetail,
  ProductImageView,
  ProductSummary,
  UnitInfo,
  UnitRef,
  Variant,
  VariantAttribute,
} from './catalog.types.js';
import { formatMoney } from './domain/money.js';

/**
 * Filas Prisma → tipos de respuesta. Nunca exponen `searchName`, `ieps*`,
 * `objectKey` ni `organizationId`.
 */

type Client = Prisma.TransactionClient;

/** Separador del `path` de una categoría. */
export const CATEGORY_PATH_SEPARATOR = ' › ';

export const VARIANT_INCLUDE = {
  prices: { where: { validTo: null }, take: 1 },
  barcodes: {
    orderBy: [
      { isPrimary: 'desc' as const },
      { createdAt: 'asc' as const },
      { id: 'asc' as const },
    ],
  },
} satisfies Prisma.ProductVariantInclude;

type VariantRow = Prisma.ProductVariantGetPayload<{
  include: typeof VARIANT_INCLUDE;
}>;

export const PRODUCT_DETAIL_INCLUDE = {
  brand: { select: { id: true, name: true } },
  unit: true,
  variants: {
    include: VARIANT_INCLUDE,
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
  images: {
    orderBy: [{ position: 'asc' as const }, { id: 'asc' as const }],
  },
} satisfies Prisma.ProductInclude;

type ProductDetailRow = Prisma.ProductGetPayload<{
  include: typeof PRODUCT_DETAIL_INCLUDE;
}>;

export const PRODUCT_SUMMARY_INCLUDE = {
  brand: { select: { id: true, name: true } },
  unit: { select: { id: true, symbol: true } },
  variants: {
    where: { isActive: true },
    select: {
      sku: true,
      prices: { where: { validTo: null }, select: { price: true }, take: 1 },
    },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
  images: { where: { isPrimary: true }, select: { id: true }, take: 1 },
} satisfies Prisma.ProductInclude;

type ProductSummaryRow = Prisma.ProductGetPayload<{
  include: typeof PRODUCT_SUMMARY_INCLUDE;
}>;

type PriceRow = Prisma.ProductPriceGetPayload<object>;

export interface CategoryNodeRow {
  id: string;
  name: string;
  parentId: string | null;
  isActive: boolean;
  updatedAt: Date;
}

/** Ruta y nivel de cada categoría de la organización. */
export interface CategoryPlace {
  path: string;
  depth: number;
}

export function categoryPlaces(
  rows: readonly CategoryNodeRow[],
): Map<string, CategoryPlace> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const places = new Map<string, CategoryPlace>();
  for (const row of rows) {
    const names: string[] = [];
    const seen = new Set<string>();
    let current: CategoryNodeRow | undefined = row;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    places.set(row.id, {
      path: names.join(CATEGORY_PATH_SEPARATOR),
      depth: names.length,
    });
  }
  return places;
}

/** Todas las categorías de la organización (activas e inactivas). */
export function loadCategories(
  client: Client,
  organizationId: string,
): Promise<CategoryNodeRow[]> {
  return client.category.findMany({
    where: { organizationId },
    select: {
      id: true,
      name: true,
      parentId: true,
      isActive: true,
      updatedAt: true,
    },
  });
}

export function toCategoryInfo(
  row: CategoryNodeRow,
  places: Map<string, CategoryPlace>,
): CategoryInfo {
  const place = places.get(row.id);
  return {
    id: row.id,
    name: row.name,
    parentId: row.parentId,
    path: place?.path ?? row.name,
    depth: (place?.depth ?? 1) as CategoryInfo['depth'],
    isActive: row.isActive,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toCategoryRef(
  categoryId: string | null,
  rows: readonly CategoryNodeRow[],
  places: Map<string, CategoryPlace>,
): CategoryRef | null {
  if (!categoryId) {
    return null;
  }
  const row = rows.find((category) => category.id === categoryId);
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    path: places.get(row.id)?.path ?? row.name,
  };
}

export function toBrandInfo(row: {
  id: string;
  name: string;
  isActive: boolean;
  updatedAt: Date;
}): BrandInfo {
  return {
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    updatedAt: row.updatedAt.toISOString(),
  };
}

type UnitRow = Prisma.UnitGetPayload<object>;

export function toUnitRef(row: UnitRow): UnitRef {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    symbol: row.symbol,
    allowsFraction: row.allowsFraction,
    precision: row.precision,
  };
}

export function toUnitInfo(row: UnitRow): UnitInfo {
  return {
    ...toUnitRef(row),
    satUnitKey: row.satUnitKey,
    isActive: row.isActive,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCurrentPrice(row: PriceRow): CurrentPrice {
  return {
    price: formatMoney(row.price),
    base: formatMoney(row.base),
    tax: formatMoney(row.tax),
    taxProfile: row.taxProfile,
    taxRate: row.taxRate.toFixed(2),
    validFrom: row.validFrom.toISOString(),
  };
}

export function toPriceHistoryEntry(
  row: PriceRow & { createdBy: { id: string; username: string } | null },
): PriceHistoryEntry {
  return {
    id: row.id,
    price: formatMoney(row.price),
    base: formatMoney(row.base),
    tax: formatMoney(row.tax),
    taxProfile: row.taxProfile,
    taxRate: row.taxRate.toFixed(2),
    reason: row.reason,
    validFrom: row.validFrom.toISOString(),
    validTo: row.validTo?.toISOString() ?? null,
    createdBy: row.createdBy
      ? { id: row.createdBy.id, username: row.createdBy.username }
      : null,
  };
}

/** `attributes` (jsonb) como arreglo de `{ name, value }`. */
export function toAttributes(value: Prisma.JsonValue): VariantAttribute[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const { name, value: attributeValue } = item as Record<string, unknown>;
      if (typeof name === 'string' && typeof attributeValue === 'string') {
        return [{ name, value: attributeValue }];
      }
    }
    return [];
  });
}

function toBarcodeView(row: VariantRow['barcodes'][number]): BarcodeView {
  return {
    id: row.id,
    code: row.code,
    isPrimary: row.isPrimary,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toVariant(row: VariantRow): Variant {
  const current = row.prices[0];
  return {
    id: row.id,
    productId: row.productId,
    name: row.name,
    sku: row.sku,
    attributes: toAttributes(row.attributes),
    isActive: row.isActive,
    price: current ? toCurrentPrice(current) : null,
    barcodes: row.barcodes.map(toBarcodeView),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toImageView(
  row: ProductDetailRow['images'][number],
): ProductImageView {
  return {
    id: row.id,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    position: row.position,
    isPrimary: row.isPrimary,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toProductDetail(
  row: ProductDetailRow,
  categories: readonly CategoryNodeRow[],
): ProductDetail {
  const places = categoryPlaces(categories);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: toCategoryRef(row.categoryId, categories, places),
    brand: row.brand ? { id: row.brand.id, name: row.brand.name } : null,
    unit: toUnitRef(row.unit),
    taxProfile: row.taxProfile,
    satProductKey: row.satProductKey,
    satUnitKey: row.satUnitKey,
    isActive: row.isActive,
    variants: row.variants.map(toVariant),
    images: row.images.map(toImageView),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toProductSummary(
  row: ProductSummaryRow,
  categories: readonly CategoryNodeRow[],
  places: Map<string, CategoryPlace>,
): ProductSummary {
  const prices = row.variants.flatMap((variant) =>
    variant.prices.map((price) => price.price),
  );
  const sorted = [...prices].sort((a, b) => a.comparedTo(b));
  return {
    id: row.id,
    name: row.name,
    category: toCategoryRef(row.categoryId, categories, places),
    brand: row.brand ? { id: row.brand.id, name: row.brand.name } : null,
    unit: { id: row.unit.id, symbol: row.unit.symbol },
    taxProfile: row.taxProfile,
    isActive: row.isActive,
    variantCount: row.variants.length,
    primarySku: row.variants[0]?.sku ?? null,
    priceMin: sorted.length > 0 ? formatMoney(sorted[0]) : null,
    priceMax: sorted.length > 0 ? formatMoney(sorted[sorted.length - 1]) : null,
    unpricedVariants: row.variants.filter(
      (variant) => variant.prices.length === 0,
    ).length,
    primaryImageId: row.images[0]?.id ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Detalle del producto leído con `client` (la transacción, si hay). */
export async function readProductDetail(
  client: Client,
  organizationId: string,
  id: string,
): Promise<ProductDetail> {
  const row = await client.product.findUnique({
    where: { organizationId_id: { organizationId, id } },
    include: PRODUCT_DETAIL_INCLUDE,
  });
  if (!row) {
    throw productNotFound();
  }
  const categories = row.categoryId
    ? await loadCategories(client, organizationId)
    : [];
  return toProductDetail(row, categories);
}

/** Variante completa leída con `client` (la transacción, si hay). */
export async function readVariant(
  client: Client,
  organizationId: string,
  id: string,
): Promise<Variant> {
  const row = await client.productVariant.findUnique({
    where: { organizationId_id: { organizationId, id } },
    include: VARIANT_INCLUDE,
  });
  if (!row) {
    throw variantNotFound();
  }
  return toVariant(row);
}
