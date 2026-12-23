import { Prisma, type TaxProfile } from '../../generated/prisma/client.js';
import { computeBreakdown } from '../../modules/catalog/domain/tax.js';
import { normalizeSearchText } from '../../modules/catalog/domain/search-text.js';
import { defaultVariantName } from '../../modules/catalog/domain/variant-name.js';

type Tx = Prisma.TransactionClient;

/** Unidades de cada organización (design §5.8). */
export const SEED_UNITS = [
  {
    code: 'pza',
    name: 'Pieza',
    symbol: 'pza',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'H87',
  },
  {
    code: 'kg',
    name: 'Kilogramo',
    symbol: 'kg',
    allowsFraction: true,
    precision: 3,
    satUnitKey: 'KGM',
  },
  {
    code: 'g',
    name: 'Gramo',
    symbol: 'g',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'GRM',
  },
  {
    code: 'l',
    name: 'Litro',
    symbol: 'l',
    allowsFraction: true,
    precision: 3,
    satUnitKey: 'LTR',
  },
  {
    code: 'ml',
    name: 'Mililitro',
    symbol: 'ml',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'MLT',
  },
  {
    code: 'm',
    name: 'Metro',
    symbol: 'm',
    allowsFraction: true,
    precision: 3,
    satUnitKey: 'MTR',
  },
  {
    code: 'caja',
    name: 'Caja',
    symbol: 'caja',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'XBX',
  },
  {
    code: 'paq',
    name: 'Paquete',
    symbol: 'paq',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'XPK',
  },
] as const;

export type SeedUnitCode = (typeof SEED_UNITS)[number]['code'];

/**
 * Paso 7 de `seedOrganization`: las ocho unidades con `upsert` y
 * `update: {}` (no pisa ediciones del usuario ni mueve `updated_at`).
 * Devuelve `true` si ya existían todas.
 */
export async function seedUnits(
  tx: Tx,
  organizationId: string,
): Promise<boolean> {
  const codes = SEED_UNITS.map((unit) => unit.code);
  const existing = await tx.unit.count({
    where: { organizationId, code: { in: codes } },
  });
  for (const unit of SEED_UNITS) {
    await tx.unit.upsert({
      where: { organizationId_code: { organizationId, code: unit.code } },
      create: { organizationId, ...unit },
      update: {},
    });
  }
  return existing === codes.length;
}

export interface SampleVariant {
  sku: string;
  price: string;
  barcodes: string[];
  attributes?: { name: string; value: string }[];
}

export interface SampleProduct {
  name: string;
  /** Ruta desde la raíz: `['Bebidas', 'Refrescos']`. */
  category: string[];
  brand: string | null;
  unit: SeedUnitCode;
  taxProfile: TaxProfile;
  variants: SampleVariant[];
}

/** Catálogo de ejemplo de `demo` (design §10.1). */
export const DEMO_CATALOG: SampleProduct[] = [
  {
    name: 'Refresco de cola 600 ml',
    category: ['Bebidas', 'Refrescos'],
    brand: 'Sierra Azul',
    unit: 'pza',
    taxProfile: 'IVA_16',
    variants: [
      { sku: 'DEMO-REF-600', price: '18.50', barcodes: ['7509990000012'] },
    ],
  },
  {
    name: 'Frijol negro a granel',
    category: ['Abarrotes'],
    brand: 'La Huerta',
    unit: 'kg',
    taxProfile: 'IVA_0',
    variants: [
      { sku: 'DEMO-FRI-KG', price: '42.90', barcodes: ['7509990000029'] },
    ],
  },
  {
    name: 'Periódico local',
    category: ['Abarrotes'],
    brand: null,
    unit: 'pza',
    taxProfile: 'EXENTO',
    variants: [
      { sku: 'DEMO-PER-01', price: '15.00', barcodes: ['7509990000036'] },
    ],
  },
  {
    name: 'Agua mineral 1 l (frontera)',
    category: ['Bebidas'],
    brand: 'Sierra Azul',
    unit: 'pza',
    taxProfile: 'IVA_8',
    variants: [
      { sku: 'DEMO-AGU-1L', price: '21.60', barcodes: ['7509990000043'] },
    ],
  },
  {
    name: 'Playera básica',
    category: ['Ropa'],
    brand: 'La Huerta',
    unit: 'pza',
    taxProfile: 'IVA_16',
    variants: [
      {
        sku: 'DEMO-PLA-CH-BL',
        price: '149.00',
        barcodes: ['7509990000050'],
        attributes: [
          { name: 'talla', value: 'CH' },
          { name: 'color', value: 'Blanco' },
        ],
      },
      {
        sku: 'DEMO-PLA-M-BL',
        price: '149.00',
        barcodes: ['7509990000067'],
        attributes: [
          { name: 'talla', value: 'M' },
          { name: 'color', value: 'Blanco' },
        ],
      },
      {
        sku: 'DEMO-PLA-G-NE',
        price: '159.00',
        barcodes: ['7509990000074'],
        attributes: [
          { name: 'talla', value: 'G' },
          { name: 'color', value: 'Negro' },
        ],
      },
    ],
  },
];

/** Catálogo de ejemplo de `demo-b`: nombres, SKU y códigos distintos (AC 27). */
export const DEMO_B_CATALOG: SampleProduct[] = [
  {
    name: 'Clavo de acero 2 pulgadas',
    category: ['Ferretería'],
    brand: 'Marca Norte',
    unit: 'kg',
    taxProfile: 'IVA_16',
    variants: [
      { sku: 'DEMOB-CLA-KG', price: '64.00', barcodes: ['7508880000019'] },
    ],
  },
  {
    name: 'Pintura vinílica 4 l',
    category: ['Ferretería', 'Pinturas'],
    brand: 'Marca Sur',
    unit: 'pza',
    taxProfile: 'IVA_16',
    variants: [
      {
        sku: 'DEMOB-PIN-BL',
        price: '389.00',
        barcodes: ['7508880000026'],
        attributes: [{ name: 'color', value: 'Blanco' }],
      },
      {
        sku: 'DEMOB-PIN-HU',
        price: '399.00',
        barcodes: ['7508880000033'],
        attributes: [{ name: 'color', value: 'Hueso' }],
      },
    ],
  },
  {
    name: 'Semilla de pasto 1 kg',
    category: ['Jardín'],
    brand: 'Marca Norte',
    unit: 'pza',
    taxProfile: 'IVA_0',
    variants: [
      { sku: 'DEMOB-SEM-1K', price: '120.00', barcodes: ['7508880000040'] },
    ],
  },
  {
    name: 'Manual de herramientas',
    category: ['Ferretería'],
    brand: null,
    unit: 'pza',
    taxProfile: 'EXENTO',
    variants: [
      { sku: 'DEMOB-MAN-01', price: '250.00', barcodes: ['7508880000057'] },
    ],
  },
];

/** Productos creados y saltados (su primer SKU ya existía). */
export interface CatalogSeedSummary {
  created: number;
  existing: number;
}

/**
 * Catálogo de ejemplo de una organización. Un producto se identifica por el
 * SKU de su primera variante: si ya existe, el producto completo se salta.
 * Categorías (por nombre y padre) y marcas (por nombre) se crean si faltan.
 * Sin auditoría (como el resto del seed). Las unidades deben existir
 * (`seedUnits`).
 */
export async function seedCatalogSample(
  tx: Tx,
  organizationId: string,
  sample: readonly SampleProduct[],
): Promise<CatalogSeedSummary> {
  const units = new Map(
    (
      await tx.unit.findMany({
        where: { organizationId },
        select: { id: true, code: true },
      })
    ).map((unit) => [unit.code, unit.id]),
  );
  const summary: CatalogSeedSummary = { created: 0, existing: 0 };
  for (const product of sample) {
    const firstSku = product.variants[0].sku;
    const taken = await tx.productVariant.findUnique({
      where: { organizationId_sku: { organizationId, sku: firstSku } },
      select: { id: true },
    });
    if (taken) {
      summary.existing++;
      continue;
    }
    const unitId = units.get(product.unit);
    if (!unitId) {
      throw new Error(
        `Falta la unidad ${product.unit}; corre seedUnits primero`,
      );
    }
    const categoryId = await ensureCategory(
      tx,
      organizationId,
      product.category,
    );
    const brandId = product.brand
      ? await ensureBrand(tx, organizationId, product.brand)
      : null;
    const created = await tx.product.create({
      data: {
        organizationId,
        name: product.name,
        searchName: normalizeSearchText(product.name),
        categoryId,
        brandId,
        unitId,
        taxProfile: product.taxProfile,
      },
      select: { id: true },
    });
    const now = new Date();
    for (const [index, variant] of product.variants.entries()) {
      const attributes = variant.attributes ?? [];
      const row = await tx.productVariant.create({
        data: {
          organizationId,
          productId: created.id,
          name: defaultVariantName(
            { attributes },
            index,
            product.variants.length,
          ),
          sku: variant.sku,
          attributes,
        },
        select: { id: true },
      });
      const breakdown = computeBreakdown(
        new Prisma.Decimal(variant.price),
        product.taxProfile,
      );
      await tx.productPrice.create({
        data: {
          organizationId,
          variantId: row.id,
          price: breakdown.price,
          taxProfile: breakdown.taxProfile,
          taxRate: breakdown.taxRate,
          base: breakdown.base,
          tax: breakdown.tax,
          reason: 'initial',
          validFrom: now,
          createdById: null,
        },
      });
      for (const [position, code] of variant.barcodes.entries()) {
        await tx.barcode.create({
          data: {
            organizationId,
            variantId: row.id,
            code,
            isPrimary: position === 0,
            source: 'captured',
          },
        });
      }
    }
    summary.created++;
  }
  return summary;
}

/** Id de la categoría de la ruta, creando las que falten. */
async function ensureCategory(
  tx: Tx,
  organizationId: string,
  path: readonly string[],
): Promise<string | null> {
  let parentId: string | null = null;
  for (const name of path) {
    const found: { id: string } | null = await tx.category.findFirst({
      where: { organizationId, parentId, name },
      select: { id: true },
    });
    parentId =
      found?.id ??
      (
        await tx.category.create({
          data: { organizationId, parentId, name },
          select: { id: true },
        })
      ).id;
  }
  return parentId;
}

async function ensureBrand(
  tx: Tx,
  organizationId: string,
  name: string,
): Promise<string> {
  const brand = await tx.brand.upsert({
    where: { organizationId_name: { organizationId, name } },
    create: { organizationId, name },
    update: {},
    select: { id: true },
  });
  return brand.id;
}
