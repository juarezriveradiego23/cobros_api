import type { Prisma, TaxProfile } from '../../../generated/prisma/client.js';
import type { PurchaseDiscountType } from './purchase-calculator.js';

type Decimal = Prisma.Decimal;

/**
 * Payloads canónicos de los comandos de compras (design de compras §6). Se
 * pasan a `operationHash(kind, documentId, payload)` de
 * `inventory/domain/request-hash.ts`. Ids en minúsculas, cantidades y montos
 * con `toFixed()` sin argumento (`"3"` = `"3.000"`), textos recortados
 * (vacío → `null`) y `actorId` en todos: otro usuario con la misma clave es
 * 409. Todo sale del cuerpo tal como llegó, nunca de valores resueltos con el
 * catálogo o el proveedor.
 */

const id = (value: string) => value.toLowerCase();
const text = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? null : trimmed;
};

export type PaymentTermsInput = 'cash' | 'credit';

/** Factura y condición de pago tal como se pidieron (`null` si se omitieron). */
export interface InvoiceTermsCommand {
  invoiceFolio?: string | null;
  invoiceDate?: string | null;
  paymentTerms?: PaymentTermsInput | null;
  creditDays?: number | null;
}

const invoiceTerms = (command: InvoiceTermsCommand) => ({
  invoiceFolio: text(command.invoiceFolio),
  invoiceDate: command.invoiceDate ?? null,
  paymentTerms: command.paymentTerms ?? null,
  creditDays: command.creditDays ?? null,
});

/** `purchase_authorize`. */
export function authorizePayload(command: {
  actorId: string;
  version: number;
}) {
  return { actorId: id(command.actorId), version: command.version };
}

/** `purchase_close` y `purchase_cancel`. */
export function reasonPayload(command: { actorId: string; reason: string }) {
  return { actorId: id(command.actorId), reason: text(command.reason) };
}

export interface ReceiptCommand extends InvoiceTermsCommand {
  actorId: string;
  items: readonly { itemId: string; quantity: Decimal }[];
}

/** `purchase_receive`: `[itemId, qᵣ]` sin las de 0, ordenadas por id. */
export function receiptPayload(command: ReceiptCommand) {
  return {
    actorId: id(command.actorId),
    items: command.items
      .filter((item) => !item.quantity.isZero())
      .map((item): [string, string] => [
        id(item.itemId),
        item.quantity.toFixed(),
      ])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ...invoiceTerms(command),
  };
}

export interface DirectReceiptCommand extends InvoiceTermsCommand {
  actorId: string;
  supplierId: string;
  warehouseId: string;
  notes?: string | null;
  items: readonly {
    variantId: string;
    quantity: Decimal;
    unitCost: Decimal;
    /** El del cuerpo: `null` si se omitió (no el perfil del producto). */
    taxProfile?: TaxProfile | null;
    discount?: { type: PurchaseDiscountType; value: Decimal } | null;
  }[];
}

/**
 * `purchase_receive_direct` (documentId `null`): partidas
 * `[variantId, q, c, taxProfile, discountType, discountValue]` en el orden del
 * cuerpo (define la numeración).
 */
export function directReceiptPayload(command: DirectReceiptCommand) {
  return {
    actorId: id(command.actorId),
    supplierId: id(command.supplierId),
    warehouseId: id(command.warehouseId),
    notes: text(command.notes),
    items: command.items.map((item) => [
      id(item.variantId),
      item.quantity.toFixed(),
      item.unitCost.toFixed(),
      item.taxProfile ?? null,
      item.discount?.type ?? null,
      item.discount ? item.discount.value.toFixed() : null,
    ]),
    ...invoiceTerms(command),
  };
}
