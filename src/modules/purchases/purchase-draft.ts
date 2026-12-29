import { Prisma, type TaxProfile } from '../../generated/prisma/client.js';
import { fitsPrecision } from '../inventory/domain/quantity.js';
import {
  invalidQuantityPrecision,
  invalidVariant,
  invalidWarehouse,
} from '../inventory/inventory-errors.js';
import type { Tx } from '../inventory/inventory-tx.js';
import {
  calculatePurchase,
  type PurchaseCalc,
  type PurchaseCalcOk,
  type PurchaseDiscountType,
  type PurchaseLineInput,
} from './domain/purchase-calculator.js';
import {
  inactiveVariant,
  invalidDiscount,
  invalidPurchaseTotal,
  invalidSupplier,
  purchaseAmountOutOfRange,
  warehouseOfOtherBranch,
} from './purchases-errors.js';

type Decimal = Prisma.Decimal;

/** Partida de un cuerpo de borrador o de recepción directa (ya pasó el DTO). */
export interface DraftLine {
  variantId: string;
  quantity: string;
  unitCost: string;
  taxProfile?: TaxProfile | null;
  discount?: { type: PurchaseDiscountType; value: string } | null;
}

export interface DraftInput {
  supplierId: string;
  warehouseId: string;
  items: readonly DraftLine[];
}

/** Fotografía del catálogo de una partida (RN-43): SKU, nombres y unidad. */
export interface ItemSnapshot {
  productId: string;
  sku: string;
  productName: string;
  variantName: string;
  unitCode: string;
  unitSymbol: string;
  unitPrecision: number;
}

/** Partida lista para `insertOrder`: fotografía + lo capturado. */
export interface PurchaseLineWithSnapshot extends ItemSnapshot {
  line: number;
  variantId: string;
  quantity: Decimal;
  unitCost: Decimal;
  taxProfile: TaxProfile;
  discountType: PurchaseDiscountType | null;
  discountValue: Decimal | null;
}

export interface ValidatedDraft {
  supplier: { id: string; creditDays: number };
  warehouse: { id: string; branchId: string; branchCode: string };
  lines: PurchaseLineWithSnapshot[];
  calc: PurchaseCalcOk;
}

/** Lo que se lee de cada variante para validarla y fotografiarla. */
export const SNAPSHOT_VARIANT_SELECT = {
  id: true,
  sku: true,
  name: true,
  isActive: true,
  product: {
    select: {
      id: true,
      name: true,
      isActive: true,
      taxProfile: true,
      unit: { select: { code: true, symbol: true, precision: true } },
    },
  },
} as const satisfies Prisma.ProductVariantSelect;

export interface SnapshotVariantRow {
  id: string;
  sku: string;
  name: string;
  isActive: boolean;
  product: {
    id: string;
    name: string;
    isActive: boolean;
    taxProfile: TaxProfile;
    unit: { code: string; symbol: string; precision: number };
  };
}

export const snapshotOf = (variant: SnapshotVariantRow): ItemSnapshot => ({
  productId: variant.product.id,
  sku: variant.sku,
  productName: variant.product.name,
  variantName: variant.name,
  unitCode: variant.product.unit.code,
  unitSymbol: variant.product.unit.symbol,
  unitPrecision: variant.product.unit.precision,
});

/** Variantes de la organización por id (en minúsculas); una sentencia nueva cada vez. */
export async function readVariants(
  tx: Tx,
  organizationId: string,
  variantIds: readonly string[],
): Promise<Map<string, SnapshotVariantRow>> {
  const rows = await tx.productVariant.findMany({
    where: { organizationId, id: { in: [...new Set(variantIds)] } },
    select: SNAPSHOT_VARIANT_SELECT,
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * Variante y producto activos (RN-23) y precisión vigente de la unidad.
 * `status`: 400 en un cuerpo, 409 al autorizar.
 */
export function checkVariant(
  variant: SnapshotVariantRow | undefined,
  line: number,
  quantity: Decimal,
  status: 400 | 409,
): SnapshotVariantRow {
  if (!variant) {
    throw invalidVariant(line);
  }
  if (!variant.isActive || !variant.product.isActive) {
    throw inactiveVariant(line, variant.sku, status);
  }
  const unit = variant.product.unit;
  if (!fitsPrecision(quantity, unit.precision)) {
    throw invalidQuantityPrecision(
      line,
      variant.sku,
      unit.symbol,
      unit.precision,
    );
  }
  return variant;
}

/** Entrada de la calculadora de una partida ya validada. */
export const calcInput = (line: {
  line: number;
  quantity: Decimal;
  unitCost: Decimal;
  taxProfile: TaxProfile;
  discountType: PurchaseDiscountType | null;
  discountValue: Decimal | null;
}): PurchaseLineInput => ({
  line: line.line,
  quantity: line.quantity,
  unitCost: line.unitCost,
  taxProfile: line.taxProfile,
  discount:
    line.discountType === null || line.discountValue === null
      ? null
      : { type: line.discountType, value: line.discountValue },
});

/** Resultado de la calculadora o su error con `errorCode` (400). */
export function calcOrThrow(calc: PurchaseCalc): PurchaseCalcOk {
  if (calc.ok) {
    return calc;
  }
  switch (calc.problem) {
    case 'invalid_discount':
      throw invalidDiscount(calc.line, calc.message);
    case 'invalid_purchase_total':
      throw invalidPurchaseTotal(calc.message);
    case 'purchase_amount_out_of_range':
      throw purchaseAmountOutOfRange(calc.message, calc.line);
  }
}

/**
 * Lectura y validación de un cuerpo de borrador o de recepción directa
 * (design de compras §5.4 paso 2 y 3): proveedor activo (400
 * `invalid_supplier`), almacén activo (400 `invalid_warehouse`; con
 * `branchId`, de esa sucursal), variantes activas con su precisión
 * (`invalid_variant`, `invalid_quantity_precision` con `line`) y la
 * calculadora. Lecturas simples, salvo `lockSupplier` (la directa toma el
 * proveedor `FOR SHARE`, nivel 3 del orden de bloqueos).
 */
export async function validateDraft(
  tx: Tx,
  organizationId: string,
  input: DraftInput,
  options: { lockSupplier?: boolean; branchId?: string } = {},
): Promise<ValidatedDraft> {
  const supplierId = input.supplierId.toLowerCase();
  const warehouseId = input.warehouseId.toLowerCase();
  const supplier = options.lockSupplier
    ? (
        await tx.$queryRaw<
          { id: string; is_active: boolean; credit_days: number }[]
        >`
          SELECT id, is_active, credit_days FROM suppliers
          WHERE organization_id = ${organizationId}::uuid AND id = ${supplierId}::uuid
          FOR SHARE`
      ).map((row) => ({
        id: row.id,
        isActive: row.is_active,
        creditDays: Number(row.credit_days),
      }))[0]
    : await tx.supplier.findUnique({
        where: { organizationId_id: { organizationId, id: supplierId } },
        select: { id: true, isActive: true, creditDays: true },
      });
  if (!supplier || !supplier.isActive) {
    throw invalidSupplier(400);
  }
  const warehouse = await tx.warehouse.findFirst({
    where: { organizationId, id: warehouseId, isActive: true },
    select: { id: true, branchId: true, branch: { select: { code: true } } },
  });
  if (!warehouse) {
    throw invalidWarehouse(400);
  }
  if (options.branchId !== undefined && warehouse.branchId !== options.branchId) {
    throw warehouseOfOtherBranch();
  }
  const variants = await readVariants(
    tx,
    organizationId,
    input.items.map((item) => item.variantId.toLowerCase()),
  );
  const lines = input.items.map((item, index): PurchaseLineWithSnapshot => {
    const line = index + 1;
    const variantId = item.variantId.toLowerCase();
    const quantity = new Prisma.Decimal(item.quantity);
    const variant = checkVariant(variants.get(variantId), line, quantity, 400);
    return {
      line,
      variantId,
      ...snapshotOf(variant),
      quantity,
      unitCost: new Prisma.Decimal(item.unitCost),
      taxProfile: item.taxProfile ?? variant.product.taxProfile,
      discountType: item.discount?.type ?? null,
      discountValue: item.discount
        ? new Prisma.Decimal(item.discount.value)
        : null,
    };
  });
  const calc = calcOrThrow(calculatePurchase(lines.map(calcInput)));
  return {
    supplier: { id: supplier.id, creditDays: supplier.creditDays },
    warehouse: {
      id: warehouse.id,
      branchId: warehouse.branchId,
      branchCode: warehouse.branch.code,
    },
    lines,
    calc,
  };
}
