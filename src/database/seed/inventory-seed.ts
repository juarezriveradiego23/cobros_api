import { Prisma } from '../../generated/prisma/client.js';
import { SequencesService } from '../../modules/catalog/sequences.service.js';
import { formatFolio } from '../../modules/inventory/domain/folio.js';
import { InventoryLedgerService } from '../../modules/inventory/inventory-ledger.service.js';

type Tx = Prisma.TransactionClient;

/** Existencia inicial de ejemplo de una variante en el almacén `principal`. */
export interface SampleStock {
  sku: string;
  quantity: string;
  unitCost: string;
  minimum?: string;
}

/** Existencias de ejemplo de `demo` (design §12.1). */
export const DEMO_INVENTORY: readonly SampleStock[] = [
  { sku: 'DEMO-REF-600', quantity: '24', unitCost: '11.5000', minimum: '30' },
  {
    sku: 'DEMO-FRI-KG',
    quantity: '12.500',
    unitCost: '28.3000',
    minimum: '5.000',
  },
  { sku: 'DEMO-PLA-M-BL', quantity: '10', unitCost: '85.0000' },
];

/** Existencias de ejemplo de `demo-b`; `DEMOB-SEM-1K` la usa la integración del front. */
export const DEMO_B_INVENTORY: readonly SampleStock[] = [
  {
    sku: 'DEMOB-CLA-KG',
    quantity: '8.750',
    unitCost: '41.2000',
    minimum: '10.000',
  },
  { sku: 'DEMOB-PIN-BL', quantity: '6', unitCost: '310.0000', minimum: '2' },
  { sku: 'DEMOB-SEM-1K', quantity: '15', unitCost: '72.0000' },
];

/** SKU con existencia sembrada en esta corrida y SKU saltados. */
export interface InventorySeedSummary {
  stocked: string[];
  skipped: string[];
}

const WAREHOUSE_CODE = 'principal';

/**
 * Existencias de ejemplo por movimientos (design §12.1): un ajuste
 * `initial_stock` aplicado con las líneas que faltan y sus movimientos del
 * ledger; nunca escribe un saldo a mano. Salta una línea si su variante no
 * existe o ya tiene movimientos en `principal` (`last_movement_seq > 0`), y
 * todas si `principal` falta o está inactivo. Sin auditoría ni actor. Una
 * segunda corrida no crea ajuste, no consume folio ni cambia `updated_at`.
 */
export async function seedInventorySample(
  tx: Tx,
  organizationId: string,
  sample: readonly SampleStock[],
): Promise<InventorySeedSummary> {
  const summary: InventorySeedSummary = { stocked: [], skipped: [] };
  const warehouse = await tx.warehouse.findUnique({
    where: { organizationId_code: { organizationId, code: WAREHOUSE_CODE } },
    select: { id: true, isActive: true },
  });
  if (!warehouse || !warehouse.isActive) {
    summary.skipped = sample.map((line) => line.sku);
    return summary;
  }

  const pending: { line: SampleStock; variantId: string }[] = [];
  for (const line of sample) {
    const variant = await tx.productVariant.findUnique({
      where: { organizationId_sku: { organizationId, sku: line.sku } },
      select: { id: true },
    });
    if (!variant) {
      summary.skipped.push(line.sku);
      continue;
    }
    const balance = await tx.inventory.findUnique({
      where: {
        organizationId_variantId_warehouseId: {
          organizationId,
          variantId: variant.id,
          warehouseId: warehouse.id,
        },
      },
      select: { lastMovementSeq: true },
    });
    if (balance && balance.lastMovementSeq > 0) {
      summary.skipped.push(line.sku);
      continue;
    }
    pending.push({ line, variantId: variant.id });
  }
  if (pending.length === 0) {
    return summary;
  }

  const folio = formatFolio(
    'AJ',
    await new SequencesService().next(tx, organizationId, 'stock_adjustment'),
  );
  const adjustment = await tx.stockAdjustment.create({
    data: {
      organizationId,
      warehouseId: warehouse.id,
      folio,
      reason: 'initial_stock',
      status: 'applied',
      appliedAt: new Date(),
      notes: 'Existencia inicial de ejemplo',
      createdById: null,
    },
    select: { id: true },
  });
  await tx.stockAdjustmentItem.createMany({
    data: pending.map(({ line, variantId }, index) => ({
      organizationId,
      adjustmentId: adjustment.id,
      lineNumber: index + 1,
      variantId,
      direction: 'inbound' as const,
      quantity: new Prisma.Decimal(line.quantity),
      unitCost: new Prisma.Decimal(line.unitCost),
    })),
  });
  await new InventoryLedgerService().record(tx, {
    organizationId,
    actorId: null,
    source: { adjustmentId: adjustment.id },
    lines: pending.map(({ line, variantId }, index) => ({
      direction: 'inbound',
      type: 'initial_stock',
      variantId,
      warehouseId: warehouse.id,
      quantity: new Prisma.Decimal(line.quantity),
      unitCost: new Prisma.Decimal(line.unitCost),
      line: index + 1,
    })),
  });
  for (const { line, variantId } of pending) {
    if (line.minimum !== undefined) {
      await tx.inventory.update({
        where: {
          organizationId_variantId_warehouseId: {
            organizationId,
            variantId,
            warehouseId: warehouse.id,
          },
        },
        data: { minimumQuantity: new Prisma.Decimal(line.minimum) },
      });
    }
    summary.stocked.push(line.sku);
  }
  return summary;
}
