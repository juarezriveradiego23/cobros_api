import type {
  ActorRef,
  Amount,
  BalanceView,
  Cost,
  MovementView,
  Quantity,
  WarehouseRef,
} from '../inventory/inventory.types.js';
import type { TicketBlock } from '../sales/sales.types.js';

/**
 * Tipos de respuesta de compras y proveedores (design de compras §5.2).
 * Cantidades con la precisión de la fotografía de la partida, costos con 4
 * decimales, importes con 2, fechas de día `YYYY-MM-DD` y fechas con hora en
 * ISO 8601. Las claves † solo aparecen con `inventory.read_costs` (se
 * omiten, no van en `null`).
 */

export type TaxProfile = 'IVA_16' | 'IVA_8' | 'IVA_0' | 'EXENTO';
export type PurchaseOrderStatus =
  | 'draft'
  | 'authorized'
  | 'partially_received'
  | 'received'
  | 'closed'
  | 'cancelled';
export type PurchaseOrderOrigin = 'normal' | 'direct';
export type PaymentTerms = 'cash' | 'credit';
export type PaymentStatus = 'pending' | 'partially_paid' | 'paid';
/** `YYYY-MM-DD`. */
export type DateOnly = string;

export interface SupplierContactView {
  id: string;
  name: string;
  jobTitle: string | null;
  phone: string | null;
  email: string | null;
}
export interface SupplierSummary {
  id: string;
  legalName: string;
  tradeName: string | null;
  rfc: string | null;
  phone: string | null;
  email: string | null;
  creditDays: number;
  isActive: boolean;
  contactCount: number;
  updatedAt: string;
}
export interface SupplierDetail extends SupplierSummary {
  address: string | null;
  notes: string | null;
  /** En el orden de captura (`position`). */
  contacts: SupplierContactView[];
  createdAt: string;
  deactivatedAt: string | null;
}
export interface SupplierPage {
  items: SupplierSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** Desglose por tasa, en el orden de `TAX_PROFILES`, solo los perfiles presentes. */
export interface PurchaseTaxDetailView {
  taxProfile: TaxProfile;
  taxRate: string;
  base: Amount;
  tax: Amount;
}
export interface PurchaseTotalsView {
  subtotal: Amount;
  discountTotal: Amount;
  taxTotal: Amount;
  total: Amount;
  taxDetails: PurchaseTaxDetailView[];
}

export interface PurchaseOrderSummary {
  id: string;
  folio: string;
  status: PurchaseOrderStatus;
  origin: PurchaseOrderOrigin;
  createdAt: string;
  authorizedAt: string | null;
  receivedAt: string | null;
  itemCount: number;
  supplier: { id: string; legalName: string; tradeName: string | null };
  warehouse: WarehouseRef;
  branch: { id: string; code: string; name: string };
  /** Mínimo `due_date` de sus recepciones a crédito. */
  earliestDueDate: DateOnly | null;
  total?: Amount; // †
}

export interface PurchaseOrderItemView {
  id: string;
  line: number;
  variantId: string;
  productId: string;
  sku: string;
  productName: string;
  variantName: string;
  unit: { code: string; symbol: string; precision: number };
  /** Variante y producto activos hoy (RN-23). */
  isActive: boolean;
  quantity: Quantity;
  receivedQuantity: Quantity;
  /** Pedida − recibida − no recibida (0 en una orden cerrada). */
  pendingQuantity: Quantity;
  notReceivedQuantity: Quantity | null;
  taxProfile: TaxProfile;
  taxRate: string;
  unitCost?: Cost; // †
  discount?: { type: 'percent' | 'amount'; value: Amount } | null; // †
  grossAmount?: Amount; // †
  discountAmount?: Amount; // †
  netAmount?: Amount; // †
  taxAmount?: Amount; // †
  totalAmount?: Amount; // †
  inventoryUnitCost?: Cost; // †
}

export interface PurchaseOrderHistoryEntry {
  fromStatus: PurchaseOrderStatus | null;
  status: PurchaseOrderStatus;
  at: string;
  actor: ActorRef;
  reason: string | null;
  receipt: { id: string; folio: string } | null;
}

export interface GoodsReceiptItemView {
  itemId: string;
  line: number;
  quantity: Quantity;
  unitCost?: Cost; // †
  grossAmount?: Amount; // †
  discountAmount?: Amount; // †
  netAmount?: Amount; // †
  taxAmount?: Amount; // †
  totalAmount?: Amount; // †
}

export interface GoodsReceiptView {
  id: string;
  folio: string;
  receivedOn: DateOnly;
  createdAt: string;
  createdBy: ActorRef;
  invoiceFolio: string | null;
  invoiceDate: DateOnly | null;
  paymentTerms: PaymentTerms;
  creditDays: number | null;
  dueDate: DateOnly | null;
  paymentStatus: PaymentStatus;
  items: GoodsReceiptItemView[];
  totals?: PurchaseTotalsView; // †
}

export interface PurchaseOrderDetail extends PurchaseOrderSummary {
  version: number;
  notes: string | null;
  expectedDate: DateOnly | null;
  updatedAt: string;
  /** Datos vigentes del proveedor (D12). */
  supplier: {
    id: string;
    legalName: string;
    tradeName: string | null;
    rfc: string | null;
    phone: string | null;
    email: string | null;
    creditDays: number;
    isActive: boolean;
    contacts: SupplierContactView[];
  };
  createdBy: ActorRef;
  authorizedBy: ActorRef | null;
  closedBy: ActorRef | null;
  cancelledBy: ActorRef | null;
  closedAt: string | null;
  closeReason: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  header: TicketBlock;
  items: PurchaseOrderItemView[];
  totals?: PurchaseTotalsView; // †
  history: PurchaseOrderHistoryEntry[];
  receipts: GoodsReceiptView[];
}

export interface PurchaseOrderPage {
  items: PurchaseOrderSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** Respuesta de recibir y de la recepción directa (también en la repetición). */
export interface ReceiptOperationResult {
  /** El detalle vigente de la orden. */
  document: PurchaseOrderDetail;
  receiptId: string;
  receiptFolio: string;
  movements: MovementView[];
  balances: BalanceView[];
}
