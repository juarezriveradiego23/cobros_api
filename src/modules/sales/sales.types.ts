/**
 * Resultado de un comando comercial idempotente (design §7.1). `replayed`:
 * la clave ya se había usado con el mismo cuerpo; el controlador responde lo
 * mismo con la cabecera `Idempotent-Replayed: true`.
 */
export interface CommerceOutcome<T> {
  result: T;
  replayed: boolean;
}

/** Usuario en las respuestas de ventas y caja (cajero, quien cierra, supervisor). */
export interface UserRef {
  id: string;
  username: string;
}

/** Cajero con su nombre para mostrar (§5.5). */
export interface CashierRef extends UserRef {
  displayName: string;
}

/** Sucursal, caja o almacén en las respuestas. */
export interface NamedRef {
  id: string;
  code: string;
  name: string;
}

/** Página de un listado (`PageQuery`). */
export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

// Cajas y sesiones (design §8).

export interface CashRegisterView {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  deactivatedAt: string | null;
  branch: NamedRef;
  warehouse: NamedRef;
  /** Sesión abierta de la caja, si hay. */
  openSession: { id: string; cashier: CashierRef; openedAt: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface CashSessionView {
  id: string;
  status: 'open' | 'closed';
  cashRegister: NamedRef;
  branch: NamedRef;
  warehouse: NamedRef;
  cashier: CashierRef;
  openedAt: string;
  openingFloat: string;
  /** Ventas `completed` de la sesión. */
  salesCount: number;
  salesTotal: string;
  /** En vivo si está abierta; el guardado al cerrar si está cerrada. */
  expectedCash: string;
  closedAt: string | null;
  closedBy: UserRef | null;
  closeReason: string | null;
  countedCash: string | null;
  difference: string | null;
  closeNotes: string | null;
}

/** Entrada (`in`) o retiro (`out`) de efectivo; `amount` sin signo. */
export interface CashMovementView {
  id: string;
  cashSessionId: string;
  type: 'in' | 'out';
  amount: string;
  reason: string;
  createdAt: string;
  createdBy: UserRef;
}

/** Datos vigentes del ticket (§15.2), en el detalle de venta y en el corte. */
export interface TicketBlock {
  /** Nombre comercial o, sin él, el nombre de la organización. */
  tradeName: string;
  footer: string | null;
  branchName: string;
  address: string | null;
  phone: string | null;
}

export interface AmountCount {
  count: number;
  amount: string;
}

export interface TaxDetailView {
  taxProfile: string;
  taxRate: string;
  baseAmount: string;
  taxAmount: string;
}

/** Corte de caja (design §8.4). */
export interface CashReport {
  session: CashSessionView;
  /** La sesión sigue abierta: cifras en vivo, sin contado ni diferencia. */
  preliminary: boolean;
  ticket: TicketBlock;
  sales: {
    completedCount: number;
    completedTotal: string;
    cancelledCount: number;
    cancelledTotal: string;
    discountTotal: string;
  };
  payments: ({ method: string; name: string } & AmountCount)[];
  transfers: {
    pending: AmountCount;
    verified: AmountCount;
    rejected: AmountCount;
  };
  voided: { cards: AmountCount; transfers: AmountCount };
  taxDetails: TaxDetailView[];
  cash: {
    openingFloat: string;
    cashReceived: string;
    changeGiven: string;
    cashSales: string;
    cashRefunds: string;
    deposits: string;
    withdrawals: string;
    expectedCash: string;
  };
  movements: Omit<CashMovementView, 'cashSessionId'>[];
  countedCash: string | null;
  difference: string | null;
}

// POS (design §15.1).

export interface PosUnit {
  code: string;
  symbol: string;
  precision: number;
}

export interface PosVariant {
  variantId: string;
  sku: string;
  productName: string;
  variantName: string;
  unit: PosUnit & { allowsFraction: boolean };
  primaryBarcode: string | null;
  price: string | null;
  taxProfile: string | null;
  onHand: string;
}

export interface PosSettings {
  allowNegativeStock: boolean;
  discountLimitPercent: string;
  canAuthorizeDiscount: boolean;
}

export interface DiscountView {
  type: 'percent' | 'amount';
  value: string;
  amount: string;
}

/** Partida de la cotización (§5.5). */
export interface QuoteLine {
  line: number;
  variantId: string;
  sku: string;
  productName: string;
  variantName: string;
  unit: PosUnit;
  quantity: string;
  unitPrice: string;
  taxProfile: string;
  taxRate: string;
  grossAmount: string;
  lineDiscount: DiscountView | null;
  globalDiscountAmount: string;
  totalAmount: string;
  baseAmount: string;
  taxAmount: string;
  onHand: string;
  /** `quantity > onHand`: con negativos permitidos la partida quedaría negativa. */
  stockWarning: boolean;
}

/** Cotización y cuerpo `quote` del 409 `total_mismatch` (§5.5). */
export interface SaleQuote {
  lines: QuoteLine[];
  subtotal: string;
  globalDiscount: DiscountView | null;
  discountTotal: string;
  taxTotal: string;
  total: string;
  taxDetails: TaxDetailView[];
  maxDiscountPercent: string;
  discountLimitPercent: string;
  /** Ya considera si el usuario tiene `sales.authorize_discount`. */
  requiresAuthorization: boolean;
  allowNegativeStock: boolean;
}

// Ventas (design §5.5).

/**
 * `costed`: salió con costo. `resolved`: salió sin costo y las entradas
 * costearon toda la cantidad. `partial` y `pending`: aún sin costo.
 * `cancelled`: salió sin costo y la venta se canceló (ya no está pendiente).
 */
export type SaleLineCostStatus =
  | 'costed'
  | 'resolved'
  | 'partial'
  | 'pending'
  | 'cancelled';

/**
 * Partida del detalle: la de la cotización sin `onHand`. Con
 * `inventory.read_costs`, `unitCost` efectivo (`null` si falta costear) y
 * `costStatus`.
 */
export interface SaleLineView extends Omit<QuoteLine, 'onHand'> {
  unitCost?: string | null;
  costStatus?: SaleLineCostStatus;
}

export interface SalePaymentView {
  id: string;
  line: number;
  method: string;
  methodName: string;
  amount: string;
  tendered: string;
  changeAmount: string;
  reference: string | null;
  status: string;
  statusChangedAt: string;
}

export interface SaleFlags {
  hasRejectedPayment: boolean;
  hasPendingTransfer: boolean;
  /** Algún pago espera su reembolso (`refund_pending`). */
  hasPendingRefund: boolean;
}

export type RefundStatusView = 'pending' | 'completed' | 'rejected';
export type RefundMethodView = 'transfer' | 'cash';

/** Reembolso en el detalle de la venta. */
export interface SaleRefundView {
  id: string;
  paymentId: string;
  paymentLine: number;
  /** Forma del pago original. */
  method: string;
  amount: string;
  status: RefundStatusView;
  /** Cómo se devolvió (`null` en el efectivo de la cancelación y mientras está pendiente). */
  completionMethod: RefundMethodView | null;
  completionReference: string | null;
  completedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
}

export interface SaleDetail {
  id: string;
  folio: string;
  status: 'completed' | 'cancelled';
  origin: string;
  createdAt: string;
  clientCreatedAt: string | null;
  deviceId: string | null;
  branch: NamedRef;
  cashRegister: NamedRef;
  cashSession: { id: string; isOpen: boolean };
  warehouse: NamedRef;
  cashier: CashierRef;
  customer: null;
  lines: SaleLineView[];
  globalDiscount: DiscountView | null;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  cashReceived: string;
  changeAmount: string;
  taxDetails: TaxDetailView[];
  payments: SalePaymentView[];
  /** Reembolsos de la cancelación (efectivo ya completado, transferencias por devolver). */
  refunds: SaleRefundView[];
  /** Σ de los pagos rechazados. */
  balanceDue: string;
  flags: SaleFlags;
  discountAuthorization: {
    authorizedBy: UserRef;
    maxDiscountPercent: string;
    limitPercent: string;
  } | null;
  cancellation: {
    cancelledAt: string;
    cancelledBy: UserRef;
    authorizedBy: UserRef;
    reason: string;
  } | null;
  ticket: TicketBlock;
}

export interface SaleListRow {
  id: string;
  folio: string;
  createdAt: string;
  cashRegister: { id: string; name: string };
  cashier: UserRef;
  total: string;
  status: 'completed' | 'cancelled';
  paymentMethods: string[];
  flags: SaleFlags;
}

// Pagos (design §6.3).

/** Respuesta de verificar o rechazar: el pago con su venta. */
export interface PaymentView extends SalePaymentView {
  saleId: string;
  folio: string;
}

/** Renglón de `GET /refunds` y respuesta de completar o rechazar. */
export interface RefundView extends SaleRefundView {
  saleId: string;
  folio: string;
  /** Motivo de la cancelación. */
  reason: string;
  createdAt: string;
  createdBy: UserRef;
  branch: { id: string; name: string };
  cashRegister: { id: string; name: string };
  /** Referencia del pago original. */
  paymentReference: string | null;
  completionNotes: string | null;
  completedBy: UserRef | null;
  rejectedBy: UserRef | null;
}

export interface PendingTransferRow {
  id: string;
  saleId: string;
  folio: string;
  createdAt: string;
  branch: { id: string; name: string };
  cashRegister: { id: string; name: string };
  cashier: UserRef;
  amount: string;
  reference: string | null;
}

// Datos del ticket (design §15.2).

export interface TicketSettings {
  tradeName: string | null;
  effectiveTradeName: string;
  footer: string | null;
  branches: {
    id: string;
    code: string;
    name: string;
    address: string | null;
    phone: string | null;
  }[];
}
