import { Prisma } from '../../generated/prisma/client.js';
import { TAX_PROFILES } from '../catalog/domain/tax.js';
import { formatQuantity } from '../inventory/domain/quantity.js';
import {
  toActorRef,
  toWarehouseRef,
  type WarehouseRefRow,
} from '../inventory/inventory-mappers.js';
import type { ActorRef } from '../inventory/inventory.types.js';
import type { TicketBlock } from '../sales/sales.types.js';
import type {
  GoodsReceiptView,
  PaymentStatus,
  PaymentTerms,
  PurchaseOrderDetail,
  PurchaseOrderItemView,
  PurchaseOrderOrigin,
  PurchaseOrderStatus,
  PurchaseOrderSummary,
  PurchaseTaxDetailView,
  PurchaseTotalsView,
  SupplierContactView,
  SupplierDetail,
  SupplierSummary,
  TaxProfile,
} from './purchases.types.js';

type Decimal = Prisma.Decimal;

/**
 * Filas → respuestas de compras (design de compras §5.2). Las claves † solo
 * se agregan con `showCosts` (`inventory.read_costs`); cantidades con la
 * precisión de la fotografía de la partida.
 */

type ActorRow = { id: string; username: string };

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/** Columna `@db.Date` (medianoche UTC) → `YYYY-MM-DD`. */
export const dateOnly = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

/** `YYYY-MM-DD` → `Date` para una columna `@db.Date`. */
export const dateOnlyValue = (ymd: string): Date =>
  new Date(`${ymd}T00:00:00.000Z`);

const amount = (value: Decimal) => value.toFixed(2);
const cost = (value: Decimal) => value.toFixed(4);
const rate = (value: Decimal) => value.toFixed(2);

/** Actor obligatorio (columnas NOT NULL). */
const actor = (row: ActorRow): ActorRef => toActorRef(row)!;

export interface SupplierContactRow {
  id: string;
  name: string;
  jobTitle: string | null;
  phone: string | null;
  email: string | null;
}

export interface SupplierSummaryRow {
  id: string;
  legalName: string;
  tradeName: string | null;
  rfc: string | null;
  phone: string | null;
  email: string | null;
  creditDays: number;
  isActive: boolean;
  updatedAt: Date;
}

export interface SupplierRow extends SupplierSummaryRow {
  address: string | null;
  notes: string | null;
  createdAt: Date;
  deactivatedAt: Date | null;
  /** Ordenados por `position` (NIT R4). */
  contacts: SupplierContactRow[];
}

const toContactView = (row: SupplierContactRow): SupplierContactView => ({
  id: row.id,
  name: row.name,
  jobTitle: row.jobTitle,
  phone: row.phone,
  email: row.email,
});

export function toSupplierSummary(
  row: SupplierSummaryRow,
  contactCount: number,
): SupplierSummary {
  return {
    id: row.id,
    legalName: row.legalName,
    tradeName: row.tradeName,
    rfc: row.rfc,
    phone: row.phone,
    email: row.email,
    creditDays: row.creditDays,
    isActive: row.isActive,
    contactCount,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toSupplierDetail(row: SupplierRow): SupplierDetail {
  return {
    ...toSupplierSummary(row, row.contacts.length),
    address: row.address,
    notes: row.notes,
    contacts: row.contacts.map(toContactView),
    createdAt: row.createdAt.toISOString(),
    deactivatedAt: iso(row.deactivatedAt),
  };
}

/** Lo que el desglose necesita de una partida (de orden o de recepción). */
export interface TaxedAmounts {
  taxProfile: TaxProfile;
  taxRate: Decimal;
  netAmount: Decimal;
  taxAmount: Decimal;
}

/**
 * Desglose por tasa en el orden de `TAX_PROFILES`, solo los perfiles
 * presentes (`IVA_0` y `EXENTO` separados). Suma valores guardados; no
 * redondea de nuevo (D15).
 */
export function taxDetailsOf(
  lines: readonly TaxedAmounts[],
): PurchaseTaxDetailView[] {
  return TAX_PROFILES.flatMap((profile) => {
    const ofProfile = lines.filter((line) => line.taxProfile === profile);
    if (ofProfile.length === 0) {
      return [];
    }
    const zero = new Prisma.Decimal(0);
    return [
      {
        taxProfile: profile,
        taxRate: rate(ofProfile[0].taxRate),
        base: amount(ofProfile.reduce((sum, l) => sum.plus(l.netAmount), zero)),
        tax: amount(ofProfile.reduce((sum, l) => sum.plus(l.taxAmount), zero)),
      },
    ];
  });
}

interface TotalsRow {
  subtotal: Decimal;
  discountTotal: Decimal;
  taxTotal: Decimal;
  total: Decimal;
}

const toTotals = (
  row: TotalsRow,
  lines: readonly TaxedAmounts[],
): PurchaseTotalsView => ({
  subtotal: amount(row.subtotal),
  discountTotal: amount(row.discountTotal),
  taxTotal: amount(row.taxTotal),
  total: amount(row.total),
  taxDetails: taxDetailsOf(lines),
});

export interface PurchaseOrderSummaryRow {
  id: string;
  folio: string;
  status: PurchaseOrderStatus;
  origin: PurchaseOrderOrigin;
  lineCount: number;
  total: Decimal;
  createdAt: Date;
  authorizedAt: Date | null;
  receivedAt: Date | null;
  supplier: { id: string; legalName: string; tradeName: string | null };
  warehouse: WarehouseRefRow;
  branch: { id: string; code: string; name: string };
}

export function toPurchaseOrderSummary(
  row: PurchaseOrderSummaryRow,
  earliestDueDate: Date | null,
  showCosts: boolean,
): PurchaseOrderSummary {
  return {
    id: row.id,
    folio: row.folio,
    status: row.status,
    origin: row.origin,
    createdAt: row.createdAt.toISOString(),
    authorizedAt: iso(row.authorizedAt),
    receivedAt: iso(row.receivedAt),
    itemCount: row.lineCount,
    supplier: {
      id: row.supplier.id,
      legalName: row.supplier.legalName,
      tradeName: row.supplier.tradeName,
    },
    warehouse: toWarehouseRef(row.warehouse),
    branch: { id: row.branch.id, code: row.branch.code, name: row.branch.name },
    earliestDueDate: dateOnly(earliestDueDate),
    ...(showCosts ? { total: amount(row.total) } : {}),
  };
}

export interface PurchaseItemRow extends TaxedAmounts {
  id: string;
  lineNumber: number;
  variantId: string;
  productId: string;
  sku: string;
  productName: string;
  variantName: string;
  unitCode: string;
  unitSymbol: string;
  unitPrecision: number;
  quantity: Decimal;
  unitCost: Decimal;
  discountType: 'percent' | 'amount' | null;
  discountValue: Decimal | null;
  grossAmount: Decimal;
  discountAmount: Decimal;
  totalAmount: Decimal;
  inventoryUnitCost: Decimal;
  receivedQuantity: Decimal;
  notReceivedQuantity: Decimal | null;
  variant: { isActive: boolean; product: { isActive: boolean } };
}

export interface PurchaseEventRow {
  fromStatus: PurchaseOrderStatus | null;
  status: PurchaseOrderStatus;
  reason: string | null;
  createdAt: Date;
  createdBy: ActorRow;
  goodsReceipt: { id: string; folio: string } | null;
}

export interface GoodsReceiptItemRow extends TaxedAmounts {
  purchaseItemId: string;
  lineNumber: number;
  quantity: Decimal;
  unitCost: Decimal;
  grossAmount: Decimal;
  discountAmount: Decimal;
  totalAmount: Decimal;
}

export interface GoodsReceiptRow extends TotalsRow {
  id: string;
  folio: string;
  receivedOn: Date;
  createdAt: Date;
  createdBy: ActorRow;
  supplierInvoiceFolio: string | null;
  supplierInvoiceDate: Date | null;
  paymentTerms: PaymentTerms;
  creditDays: number | null;
  dueDate: Date | null;
  paymentStatus: PaymentStatus;
  items: GoodsReceiptItemRow[];
}

export interface PurchaseOrderRow
  extends Omit<PurchaseOrderSummaryRow, 'supplier'>, TotalsRow {
  version: number;
  notes: string | null;
  expectedDate: Date | null;
  updatedAt: Date;
  closedAt: Date | null;
  closeReason: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  supplier: {
    id: string;
    legalName: string;
    tradeName: string | null;
    rfc: string | null;
    phone: string | null;
    email: string | null;
    creditDays: number;
    isActive: boolean;
    contacts: SupplierContactRow[];
  };
  createdBy: ActorRow;
  authorizedBy: ActorRow | null;
  closedBy: ActorRow | null;
  cancelledBy: ActorRow | null;
  items: PurchaseItemRow[];
  events: PurchaseEventRow[];
  receipts: GoodsReceiptRow[];
}

/** Menor vencimiento de las recepciones a crédito (las de contado no tienen). */
export function earliestDueDateOf(
  receipts: readonly { dueDate: Date | null }[],
): Date | null {
  return receipts.reduce<Date | null>(
    (min, receipt) =>
      receipt.dueDate !== null && (min === null || receipt.dueDate < min)
        ? receipt.dueDate
        : min,
    null,
  );
}

function toItemView(
  item: PurchaseItemRow,
  showCosts: boolean,
): PurchaseOrderItemView {
  const precision = item.unitPrecision;
  const pending = item.quantity
    .minus(item.receivedQuantity)
    .minus(item.notReceivedQuantity ?? 0);
  return {
    id: item.id,
    line: item.lineNumber,
    variantId: item.variantId,
    productId: item.productId,
    sku: item.sku,
    productName: item.productName,
    variantName: item.variantName,
    unit: {
      code: item.unitCode,
      symbol: item.unitSymbol,
      precision,
    },
    isActive: item.variant.isActive && item.variant.product.isActive,
    quantity: formatQuantity(item.quantity, precision),
    receivedQuantity: formatQuantity(item.receivedQuantity, precision),
    pendingQuantity: formatQuantity(pending, precision),
    notReceivedQuantity:
      item.notReceivedQuantity === null
        ? null
        : formatQuantity(item.notReceivedQuantity, precision),
    taxProfile: item.taxProfile,
    taxRate: rate(item.taxRate),
    ...(showCosts
      ? {
          unitCost: cost(item.unitCost),
          discount:
            item.discountType === null || item.discountValue === null
              ? null
              : { type: item.discountType, value: amount(item.discountValue) },
          grossAmount: amount(item.grossAmount),
          discountAmount: amount(item.discountAmount),
          netAmount: amount(item.netAmount),
          taxAmount: amount(item.taxAmount),
          totalAmount: amount(item.totalAmount),
          inventoryUnitCost: cost(item.inventoryUnitCost),
        }
      : {}),
  };
}

function toReceiptView(
  receipt: GoodsReceiptRow,
  precisionByItem: ReadonlyMap<string, number>,
  showCosts: boolean,
): GoodsReceiptView {
  return {
    id: receipt.id,
    folio: receipt.folio,
    receivedOn: dateOnly(receipt.receivedOn)!,
    createdAt: receipt.createdAt.toISOString(),
    createdBy: actor(receipt.createdBy),
    invoiceFolio: receipt.supplierInvoiceFolio,
    invoiceDate: dateOnly(receipt.supplierInvoiceDate),
    paymentTerms: receipt.paymentTerms,
    creditDays: receipt.creditDays,
    dueDate: dateOnly(receipt.dueDate),
    paymentStatus: receipt.paymentStatus,
    items: receipt.items.map((item) => ({
      itemId: item.purchaseItemId,
      line: item.lineNumber,
      quantity: formatQuantity(
        item.quantity,
        precisionByItem.get(item.purchaseItemId) ?? 0,
      ),
      ...(showCosts
        ? {
            unitCost: cost(item.unitCost),
            grossAmount: amount(item.grossAmount),
            discountAmount: amount(item.discountAmount),
            netAmount: amount(item.netAmount),
            taxAmount: amount(item.taxAmount),
            totalAmount: amount(item.totalAmount),
          }
        : {}),
    })),
    ...(showCosts ? { totals: toTotals(receipt, receipt.items) } : {}),
  };
}

/**
 * Detalle de la orden. Conserva el orden de las colecciones que trae la fila
 * (partidas por línea; historial y recepciones por `createdAt, id`; contactos
 * por `position`).
 */
export function toPurchaseOrderDetail(
  row: PurchaseOrderRow,
  options: { showCosts: boolean; header: TicketBlock },
): PurchaseOrderDetail {
  const { showCosts } = options;
  const precisionByItem = new Map(
    row.items.map((item) => [item.id, item.unitPrecision]),
  );
  return {
    ...toPurchaseOrderSummary(row, earliestDueDateOf(row.receipts), showCosts),
    version: row.version,
    notes: row.notes,
    expectedDate: dateOnly(row.expectedDate),
    updatedAt: row.updatedAt.toISOString(),
    supplier: {
      id: row.supplier.id,
      legalName: row.supplier.legalName,
      tradeName: row.supplier.tradeName,
      rfc: row.supplier.rfc,
      phone: row.supplier.phone,
      email: row.supplier.email,
      creditDays: row.supplier.creditDays,
      isActive: row.supplier.isActive,
      contacts: row.supplier.contacts.map(toContactView),
    },
    createdBy: actor(row.createdBy),
    authorizedBy: toActorRef(row.authorizedBy),
    closedBy: toActorRef(row.closedBy),
    cancelledBy: toActorRef(row.cancelledBy),
    closedAt: iso(row.closedAt),
    closeReason: row.closeReason,
    cancelledAt: iso(row.cancelledAt),
    cancelReason: row.cancelReason,
    header: options.header,
    items: row.items.map((item) => toItemView(item, showCosts)),
    ...(showCosts ? { totals: toTotals(row, row.items) } : {}),
    history: row.events.map((event) => ({
      fromStatus: event.fromStatus,
      status: event.status,
      at: event.createdAt.toISOString(),
      actor: actor(event.createdBy),
      reason: event.reason,
      receipt: event.goodsReceipt
        ? { id: event.goodsReceipt.id, folio: event.goodsReceipt.folio }
        : null,
    })),
    receipts: row.receipts.map((receipt) =>
      toReceiptView(receipt, precisionByItem, showCosts),
    ),
  };
}
