import {
  Prisma,
  type PurchaseItem,
} from '../../generated/prisma/client.js';
import type { SequencesService } from '../catalog/sequences.service.js';
import type {
  InventoryLedgerService,
  LedgerMovement,
} from '../inventory/inventory-ledger.service.js';
import type { Tx } from '../inventory/inventory-tx.js';
import {
  formatPurchaseFolio,
  goodsReceiptSequenceCode,
} from './domain/purchase-folio.js';
import { receiptAmounts } from './domain/receipt-amounts.js';
import { dateOnlyValue } from './purchases-mappers.js';

type Decimal = Prisma.Decimal;

/** Factura y condición de pago ya resueltas (`goods_receipts_terms_check`). */
export interface ReceiptTerms {
  invoiceFolio: string | null;
  invoiceDate: string | null;
  paymentTerms: 'cash' | 'credit';
  creditDays: number | null;
  dueDate: string | null;
}

export interface WriteReceiptInput {
  organizationId: string;
  actorId: string;
  order: {
    id: string;
    branchId: string;
    warehouseId: string;
    supplierId: string;
  };
  /** Fecha de negocio de la recepción (`businessDate(now)` del comando). */
  receivedOn: string;
  terms: ReceiptTerms;
  /** Todas las partidas de la orden, leídas después del bloqueo de la orden. */
  items: readonly PurchaseItem[];
  /** `itemId → qᵣ` con qᵣ > 0 y ≤ pendiente (el llamador ya lo validó). */
  received: ReadonlyMap<string, Decimal>;
}

export interface WriteReceiptResult {
  receiptId: string;
  receiptFolio: string;
  /** El estado que corresponde con lo recibido; lo escribe el llamador. */
  status: 'partially_received' | 'received';
  movements: LedgerMovement[];
}

/**
 * Núcleo de una recepción (design de compras §5.6 paso 8), sin DI: lo usan
 * `GoodsReceiptsService` (recibir y directa) y el seed. Bloquea los saldos,
 * toma el folio `RC-`, inserta la recepción con sus importes acumulados
 * (`receiptAmounts`, D8), registra las entradas `purchase_receipt` al costo
 * `u` de cada partida y suma lo recibido en las partidas. NO escribe el
 * estado de la orden ni inserta eventos: devuelve el estado calculado.
 */
export async function writeReceipt(
  tx: Tx,
  deps: { ledger: InventoryLedgerService; sequences: SequencesService },
  input: WriteReceiptInput,
): Promise<WriteReceiptResult> {
  const { organizationId, order } = input;
  const lines = [...input.items]
    .filter((item) => input.received.has(item.id))
    .sort((a, b) => a.lineNumber - b.lineNumber)
    .map((item) => ({ item, quantity: input.received.get(item.id)! }));
  if (lines.length === 0 || lines.length !== input.received.size) {
    throw new Error('writeReceipt: partidas recibidas vacías o ajenas a la orden');
  }

  // 1. Saldos (productos → unidades → almacén FOR SHARE → inventories).
  await deps.ledger.lock(
    tx,
    organizationId,
    lines.map(({ item }) => ({
      variantId: item.variantId,
      warehouseId: order.warehouseId,
      line: item.lineNumber,
    })),
  );
  // 2. Folio: la secuencia es lo último que se bloquea.
  const branch = await tx.branch.findUniqueOrThrow({
    where: { organizationId_id: { organizationId, id: order.branchId } },
    select: { code: true },
  });
  const folio = formatPurchaseFolio(
    'RC',
    branch.code,
    await deps.sequences.next(
      tx,
      organizationId,
      goodsReceiptSequenceCode(order.branchId),
    ),
  );
  // 3. Recepción y partidas con importes acumulados.
  const amounts = lines.map(({ item, quantity }) =>
    receiptAmounts(item, item.receivedQuantity, quantity),
  );
  const zero = new Prisma.Decimal(0);
  const sum = (pick: (a: (typeof amounts)[number]) => Decimal) =>
    amounts.reduce((total, a) => total.plus(pick(a)), zero);
  const { terms } = input;
  const receipt = await tx.goodsReceipt.create({
    data: {
      organizationId,
      branchId: order.branchId,
      warehouseId: order.warehouseId,
      purchaseOrderId: order.id,
      supplierId: order.supplierId,
      folio,
      receivedOn: dateOnlyValue(input.receivedOn),
      supplierInvoiceFolio: terms.invoiceFolio,
      supplierInvoiceDate:
        terms.invoiceDate === null ? null : dateOnlyValue(terms.invoiceDate),
      paymentTerms: terms.paymentTerms,
      creditDays: terms.creditDays,
      dueDate: terms.dueDate === null ? null : dateOnlyValue(terms.dueDate),
      subtotal: sum((a) => a.grossAmount),
      discountTotal: sum((a) => a.discountAmount),
      taxTotal: sum((a) => a.taxAmount),
      total: sum((a) => a.totalAmount),
      createdById: input.actorId,
    },
    select: { id: true },
  });
  await tx.goodsReceiptItem.createMany({
    data: lines.map(({ item, quantity }, index) => ({
      organizationId,
      goodsReceiptId: receipt.id,
      purchaseOrderId: order.id,
      purchaseItemId: item.id,
      variantId: item.variantId,
      lineNumber: item.lineNumber,
      quantity,
      unitCost: item.inventoryUnitCost,
      ...amounts[index],
    })),
  });
  // 4. Entradas al costo u (sin IVA); el ledger resuelve las ventas pendientes de costo.
  const { movements } = await deps.ledger.record(tx, {
    organizationId,
    actorId: input.actorId,
    source: { goodsReceiptId: receipt.id },
    lines: lines.map(({ item, quantity }) => ({
      direction: 'inbound',
      type: 'purchase_receipt',
      variantId: item.variantId,
      warehouseId: order.warehouseId,
      quantity,
      unitCost: item.inventoryUnitCost,
      line: item.lineNumber,
    })),
  });
  // 5. Recibido por partida, con el cliente de Prisma (@updatedAt con el reloj de Node).
  for (const { item, quantity } of lines) {
    await tx.purchaseItem.update({
      where: { id: item.id },
      data: { receivedQuantity: { increment: quantity } },
    });
  }
  const complete = input.items.every((item) =>
    item.receivedQuantity
      .plus(input.received.get(item.id) ?? zero)
      .equals(item.quantity),
  );
  return {
    receiptId: receipt.id,
    receiptFolio: folio,
    status: complete ? 'received' : 'partially_received',
    movements,
  };
}
