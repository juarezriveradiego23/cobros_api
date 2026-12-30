import type {
  Prisma,
  PurchaseItem,
} from '../../generated/prisma/client.js';
import type { Tx } from '../inventory/inventory-tx.js';
import type { PurchaseCalcOk } from './domain/purchase-calculator.js';
import type { PurchaseLineWithSnapshot } from './purchase-draft.js';
import { dateOnlyValue } from './purchases-mappers.js';

export interface InsertOrderInput {
  organizationId: string;
  branchId: string;
  warehouseId: string;
  supplierId: string;
  folio: string;
  status: 'draft' | 'received';
  origin: 'normal' | 'direct';
  createdById: string;
  notes: string | null;
  expectedDate: string | null;
  /** Solo la directa: createdAt = receivedAt = now (D22). En el borrador se omite y Prisma pone el default. */
  now?: Date;
  lines: readonly PurchaseLineWithSnapshot[];
  calc: PurchaseCalcOk;
}

/** Cabecera de importes de la orden (`purchase_orders_amounts_check`). */
export function orderTotalsData(calc: PurchaseCalcOk) {
  return {
    lineCount: calc.lines.length,
    subtotal: calc.subtotal,
    discountTotal: calc.discountTotal,
    taxTotal: calc.taxTotal,
    total: calc.total,
  };
}

/** Partidas (fotografía + importes + `u`) con `received_quantity = 0`. */
export function orderItemsData(
  organizationId: string,
  purchaseOrderId: string,
  lines: readonly PurchaseLineWithSnapshot[],
  calc: PurchaseCalcOk,
): Prisma.PurchaseItemCreateManyInput[] {
  return lines.map((line, index) => {
    const amounts = calc.lines[index];
    return {
      organizationId,
      purchaseOrderId,
      lineNumber: line.line,
      variantId: line.variantId,
      productId: line.productId,
      sku: line.sku,
      productName: line.productName,
      variantName: line.variantName,
      unitCode: line.unitCode,
      unitSymbol: line.unitSymbol,
      unitPrecision: line.unitPrecision,
      quantity: line.quantity,
      unitCost: line.unitCost,
      taxProfile: amounts.taxProfile,
      taxRate: amounts.taxRate,
      discountType: line.discountType,
      discountValue: line.discountValue,
      grossAmount: amounts.grossAmount,
      discountAmount: amounts.discountAmount,
      netAmount: amounts.netAmount,
      taxAmount: amounts.taxAmount,
      totalAmount: amounts.totalAmount,
      inventoryUnitCost: amounts.inventoryUnitCost,
    };
  });
}

/**
 * Inserta orden y partidas (received_quantity = 0), sin DI (lo usa el seed).
 * Solo con `status = 'draft'` inserta además el evento `null → draft`. Con
 * `'received'` (directa) NO inserta evento: lo agrega el servicio después de
 * `writeReceipt`, porque necesita el `goods_receipt_id` que aún no existe.
 * Devuelve las partidas insertadas en orden de línea.
 */
export async function insertOrder(
  tx: Tx,
  input: InsertOrderInput,
): Promise<{ id: string; items: PurchaseItem[] }> {
  const { organizationId } = input;
  if (input.status === 'received' && !input.now) {
    throw new Error('insertOrder: una orden recibida necesita now (D22)');
  }
  const order = await tx.purchaseOrder.create({
    data: {
      organizationId,
      branchId: input.branchId,
      warehouseId: input.warehouseId,
      supplierId: input.supplierId,
      folio: input.folio,
      status: input.status,
      origin: input.origin,
      notes: input.notes,
      expectedDate:
        input.expectedDate === null ? null : dateOnlyValue(input.expectedDate),
      ...orderTotalsData(input.calc),
      createdById: input.createdById,
      ...(input.now ? { createdAt: input.now } : {}),
      ...(input.status === 'received' ? { receivedAt: input.now } : {}),
    },
    select: { id: true },
  });
  const items = await tx.purchaseItem.createManyAndReturn({
    data: orderItemsData(organizationId, order.id, input.lines, input.calc),
  });
  if (input.status === 'draft') {
    await tx.purchaseOrderEvent.create({
      data: {
        organizationId,
        purchaseOrderId: order.id,
        fromStatus: null,
        status: 'draft',
        createdById: input.createdById,
      },
    });
  }
  return {
    id: order.id,
    items: [...items].sort((a, b) => a.lineNumber - b.lineNumber),
  };
}
