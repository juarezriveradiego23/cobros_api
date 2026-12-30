import type { Replayable } from './command-response.js';

/**
 * Tipos de respuesta del inventario (design §9.4). Cantidades con la
 * precisión de la unidad, costos con 4 decimales e importes con 2, todo como
 * texto. Las claves marcadas † solo aparecen con `inventory.read_costs` (se
 * omiten, no van en `null`).
 */
export type Quantity = string;
export type Cost = string;
export type Amount = string;

export interface WarehouseInfo {
  id: string;
  code: string;
  name: string;
  branch: { id: string; code: string; name: string };
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface WarehouseRef {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}
export interface StockUnit {
  symbol: string;
  precision: number;
}
export interface VariantRef {
  id: string;
  name: string;
  sku: string;
  isActive: boolean;
}
export interface ProductRef {
  id: string;
  name: string;
  isActive: boolean;
}
export interface ActorRef {
  id: string;
  username: string;
}

export interface StockEntry {
  warehouse: WarehouseRef;
  onHand: Quantity;
  reserved: Quantity;
  available: Quantity;
  minimum: Quantity | null;
  belowMinimum: boolean;
  /** Existencia < 0 (venta del POS con `allow_negative_stock`). */
  isNegative: boolean;
  /** `null` si no hay fila de saldo. */
  updatedAt: string | null;
  averageCost?: Cost | null; // †
  /** † `"0.00"` sin promedio. */
  stockValue?: Amount;
  /**
   * Cantidad vendida sin costo que ninguna entrada ha costeado (`"0"` si no
   * hay). Solo en el listado de existencias y en el saldo del kardex.
   */
  costPendingQuantity?: Quantity;
}
export interface StockRow extends StockEntry {
  inventoryId: string;
  variant: VariantRef;
  product: ProductRef;
  unit: StockUnit;
}
export interface StockPage {
  items: StockRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** Una entrada por almacén activo (cero si no hay fila), por `code`. */
export interface VariantStock {
  variant: VariantRef;
  product: ProductRef;
  unit: StockUnit;
  warehouses: StockEntry[];
}
export interface ProductStock {
  product: ProductRef;
  unit: StockUnit;
  variants: { variant: VariantRef; warehouses: StockEntry[] }[];
}

export interface VariantOption {
  variant: VariantRef;
  product: ProductRef;
  unit: StockUnit;
  /** Perfil de IVA del producto (lo usa el formulario de compras). */
  taxProfile: 'IVA_16' | 'IVA_8' | 'IVA_0' | 'EXENTO';
  primaryBarcode: string | null;
  onHand: Quantity;
  reserved: Quantity;
  available: Quantity;
  averageCost?: Cost | null; // †
}
export interface VariantOptionPage {
  items: VariantOption[];
  total: number;
  page: number;
  pageSize: number;
}

export type MovementType =
  | 'initial_stock'
  | 'adjustment_in'
  | 'adjustment_out'
  | 'transfer_out'
  | 'transfer_in'
  | 'sale'
  | 'sale_return'
  | 'purchase_receipt'
  | 'supplier_return'
  | 'sale_cancellation';

export interface DocumentRef {
  type: 'adjustment' | 'transfer' | 'sale' | 'purchase_receipt';
  id: string;
  folio: string;
  /** Solo con `purchase_receipt`: la orden de compra de la recepción. */
  purchaseOrder?: { id: string; folio: string };
}
/** Movimiento del otro lado de una resolución de costo. */
export interface CostLink {
  movementId: string;
  sequence: number;
  type: MovementType;
  document: DocumentRef | null;
  quantity: Quantity;
  unitCost: Cost;
  amount: Amount;
}

/** Costo de una salida de venta sin costo (†). */
export interface CostResolutionView {
  /** `cancelled`: la venta se canceló; ya no cuenta para el costo de ventas. */
  status: 'pending' | 'partial' | 'resolved' | 'cancelled';
  resolvedQuantity: Quantity;
  pendingQuantity: Quantity;
  /** Costo unitario resuelto; solo con `status: 'resolved'`. */
  unitCost: Cost | null;
  /** Entradas que la costearon, por `sequence`. */
  sources: CostLink[];
}

export interface KardexEntry {
  id: string;
  sequence: number;
  createdAt: string;
  type: MovementType;
  direction: 'inbound' | 'outbound';
  /** Con signo: `"-2"`. */
  quantity: Quantity;
  onHandAfter: Quantity;
  document: DocumentRef | null;
  actor: ActorRef | null;
  unitCost?: Cost | null; // †
  averageCostAfter?: Cost | null; // †
  /** Salida de venta sin costo: lo que falta por costear (`"0"` si ya no); `null` en los demás. */
  costPendingQuantity: Quantity | null;
  /** † Solo en la salida de venta sin costo; `null` en los demás. */
  costResolution?: CostResolutionView | null;
  /** † Solo en las entradas: las salidas que costeó (vacío si ninguna). */
  resolves?: CostLink[];
}
export interface KardexPage {
  variant: VariantRef;
  product: ProductRef;
  unit: StockUnit;
  balance: StockEntry;
  items: KardexEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdjustmentItemView {
  id: string;
  line: number;
  variant: VariantRef;
  product: ProductRef;
  unit: StockUnit;
  direction: 'inbound' | 'outbound' | null;
  quantity: Quantity | null;
  countedQuantity: Quantity | null;
  expectedQuantity: Quantity | null;
  difference: Quantity | null;
  /** Solo en `draft`: existencia actual en el almacén. */
  currentOnHand: Quantity | null;
  /** Del movimiento, si se aplicó con movimiento. */
  onHandAfter: Quantity | null;
  unitCost?: Cost | null; // †
  appliedUnitCost?: Cost | null; // †
}
export interface AdjustmentSummary {
  id: string;
  folio: string;
  warehouse: WarehouseRef;
  reason: string;
  status: 'draft' | 'applied' | 'cancelled';
  itemCount: number;
  createdBy: ActorRef | null;
  createdAt: string;
  appliedAt: string | null;
}
export interface AdjustmentDetail extends AdjustmentSummary {
  notes: string | null;
  appliedBy: ActorRef | null;
  cancelledBy: ActorRef | null;
  cancelledAt: string | null;
  updatedAt: string;
  items: AdjustmentItemView[];
}
export interface AdjustmentPage {
  items: AdjustmentSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TransferItemView {
  id: string;
  line: number;
  variant: VariantRef;
  product: ProductRef;
  unit: StockUnit;
  quantity: Quantity;
  receivedQuantity: Quantity | null;
  shortageQuantity: Quantity | null;
  sentUnitCost?: Cost | null; // †
  shortageValue?: Amount | null; // †
}
export interface TransferSummary {
  id: string;
  folio: string;
  source: WarehouseRef;
  destination: WarehouseRef;
  status: 'draft' | 'sent' | 'received' | 'cancelled';
  itemCount: number;
  createdBy: ActorRef | null;
  createdAt: string;
  sentAt: string | null;
  receivedAt: string | null;
}
export interface TransferDetail extends TransferSummary {
  notes: string | null;
  sentBy: ActorRef | null;
  receivedBy: ActorRef | null;
  cancelledBy: ActorRef | null;
  cancelledAt: string | null;
  updatedAt: string;
  items: TransferItemView[];
  /** † `null` antes de recibir. */
  shortageValueTotal?: Amount | null;
}
export interface TransferPage {
  items: TransferSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface MovementView {
  id: string;
  variantId: string;
  warehouseId: string;
  sequence: number;
  type: MovementType;
  /** Con signo: `"-2"`. */
  quantity: Quantity;
  onHandAfter: Quantity;
  line: number | null;
  unitCost?: Cost | null; // †
  averageCostAfter?: Cost | null; // †
}
export interface BalanceView {
  variantId: string;
  warehouseId: string;
  onHand: Quantity;
  averageCost?: Cost | null; // †
}
/** Respuesta de aplicar, enviar y recibir: un `balances` por movimiento, en el orden de `movements` (§5.5 paso 5). */
export interface OperationResult<T> {
  document: T;
  movements: MovementView[];
  balances: BalanceView[];
}

/** Interno: lo devuelven los servicios de comandos; el controlador pone la cabecera y responde `result` (§8.4). */
export type CommandOutcome<T> = Replayable<OperationResult<T>>;
