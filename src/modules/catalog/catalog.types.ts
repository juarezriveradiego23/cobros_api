/**
 * Tipos de respuesta del catálogo (design §6.4). Ninguno incluye
 * `searchName`, `iepsFactor`, `iepsValue`, `objectKey` ni `organizationId`.
 */

/** Importe con 2 decimales: `"99.90"`. */
export type Money = string;

export type TaxProfile = 'IVA_16' | 'IVA_8' | 'IVA_0' | 'EXENTO';

export interface CurrentPrice {
  price: Money;
  base: Money;
  tax: Money;
  taxProfile: TaxProfile;
  /** `"0.16"`, `"0.08"`, `"0.00"`. */
  taxRate: string;
  validFrom: string;
}

export interface UnitRef {
  id: string;
  code: string;
  name: string;
  symbol: string;
  allowsFraction: boolean;
  precision: number;
}

export interface CategoryRef {
  id: string;
  name: string;
  /** Nombres de la raíz a la hoja unidos con `" › "`. */
  path: string;
}

export interface BrandRef {
  id: string;
  name: string;
}

export interface BarcodeView {
  id: string;
  code: string;
  isPrimary: boolean;
  source: 'captured' | 'generated';
  createdAt: string;
}

export interface VariantAttribute {
  name: string;
  value: string;
}

export interface Variant {
  id: string;
  productId: string;
  name: string;
  sku: string;
  attributes: VariantAttribute[];
  isActive: boolean;
  price: CurrentPrice | null;
  /** Principal primero, luego por `created_at`. */
  barcodes: BarcodeView[];
  createdAt: string;
  updatedAt: string;
}

export interface ProductImageView {
  id: string;
  contentType: string;
  sizeBytes: number;
  position: number;
  isPrimary: boolean;
  createdAt: string;
}

export interface ProductDetail {
  id: string;
  name: string;
  description: string | null;
  category: CategoryRef | null;
  brand: BrandRef | null;
  unit: UnitRef;
  taxProfile: TaxProfile;
  satProductKey: string | null;
  satUnitKey: string | null;
  isActive: boolean;
  /** Todas, por `created_at`. */
  variants: Variant[];
  /** Por `position`. */
  images: ProductImageView[];
  createdAt: string;
  updatedAt: string;
}

export interface ProductSummary {
  id: string;
  name: string;
  category: CategoryRef | null;
  brand: BrandRef | null;
  unit: { id: string; symbol: string };
  taxProfile: TaxProfile;
  isActive: boolean;
  /** Variantes activas. */
  variantCount: number;
  /** SKU de la primera variante activa. */
  primarySku: string | null;
  /** Entre variantes activas con precio. */
  priceMin: Money | null;
  priceMax: Money | null;
  /** Variantes activas sin precio. */
  unpricedVariants: number;
  primaryImageId: string | null;
  updatedAt: string;
}

export interface ProductPage {
  items: ProductSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface BarcodeLookup {
  product: {
    id: string;
    name: string;
    taxProfile: TaxProfile;
    unit: UnitRef;
  };
  variant: {
    id: string;
    name: string;
    sku: string;
    attributes: VariantAttribute[];
  };
  barcode: { code: string; isPrimary: boolean };
  price: CurrentPrice | null;
}

/** Orden: `valid_from DESC, id DESC`. */
export interface PriceHistoryEntry {
  id: string;
  price: Money;
  base: Money;
  tax: Money;
  taxProfile: TaxProfile;
  taxRate: string;
  reason: 'initial' | 'price_changed' | 'tax_profile_changed';
  validFrom: string;
  validTo: string | null;
  createdBy: { id: string; username: string } | null;
}

/** Orden por `path`. */
export interface CategoryInfo {
  id: string;
  name: string;
  parentId: string | null;
  path: string;
  depth: 1 | 2 | 3;
  isActive: boolean;
  updatedAt: string;
}

/** Orden por `name`. */
export interface BrandInfo {
  id: string;
  name: string;
  isActive: boolean;
  updatedAt: string;
}

/** Orden por `name`. */
export interface UnitInfo extends UnitRef {
  satUnitKey: string | null;
  isActive: boolean;
  updatedAt: string;
}
