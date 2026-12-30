import { Injectable } from '@nestjs/common';
import { Prisma, type PurchaseItem } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { validationFailed } from '../catalog/catalog-errors.js';
import { SequencesService } from '../catalog/sequences.service.js';
import type { Replayable } from '../inventory/command-response.js';
import { fitsPrecision, formatQuantity } from '../inventory/domain/quantity.js';
import { operationHash } from '../inventory/domain/request-hash.js';
import { invalidQuantityPrecision } from '../inventory/inventory-errors.js';
import { InventoryLedgerService } from '../inventory/inventory-ledger.service.js';
import {
  showCosts,
  toOperationResult,
  type MovementLine,
} from '../inventory/inventory-mappers.js';
import {
  InventoryOperationsService,
  type OperationKey,
} from '../inventory/inventory-operations.service.js';
import {
  INVENTORY_COMMAND_TIMEOUT,
  InventoryTx,
  inventoryAuditEntry,
  type RequestContext,
  type Tx,
} from '../inventory/inventory-tx.js';
import { businessDate, dueDate } from './domain/business-date.js';
import {
  formatPurchaseFolio,
  goodsReceiptSequenceCode,
  purchaseOrderSequenceCode,
} from './domain/purchase-folio.js';
import {
  directReceiptPayload,
  receiptPayload,
} from './domain/request-hash.js';
import type {
  DirectReceiptDto,
  ReceiveDto,
} from './dto/purchase-orders.dto.js';
import { writeReceipt, type ReceiptTerms } from './goods-receipt-writer.js';
import { checkVariant, readVariants, validateDraft } from './purchase-draft.js';
import { insertOrder } from './purchase-order-writer.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import {
  duplicateSupplierInvoice,
  invalidDocumentState,
  invalidPurchaseItem,
  receiptExceedsPending,
} from './purchases-errors.js';
import { lockPurchaseOrder } from './purchases-queries.js';
import type { ReceiptOperationResult } from './purchases.types.js';

type Decimal = Prisma.Decimal;

/** Factura y condición de pago tal como llegaron en el cuerpo. */
interface TermsInput {
  invoiceFolio?: string | null;
  invoiceDate?: string | null;
  paymentTerms?: 'cash' | 'credit' | null;
  creditDays?: number | null;
}

/** Factura y condición de pago del cuerpo, tal como llegaron (para el hash, §6). */
const invoiceTermsOf = (dto: TermsInput): TermsInput => ({
  invoiceFolio: dto.invoiceFolio,
  invoiceDate: dto.invoiceDate,
  paymentTerms: dto.paymentTerms,
  creditDays: dto.creditDays,
});

/**
 * Condición de pago (RN-28, design de compras §5.1): sin `paymentTerms`,
 * crédito con los días del proveedor si tiene, si no contado; `credit` sin
 * días toma los del proveedor (0 → 400). Vencimiento con la fecha de la
 * factura o la de la recepción (§9).
 */
function resolveTerms(
  input: TermsInput,
  supplierCreditDays: number,
  receivedOn: string,
): ReceiptTerms {
  const invoiceDate = input.invoiceDate ?? null;
  if (invoiceDate !== null && invoiceDate > receivedOn) {
    throw validationFailed(
      'La fecha de la factura no puede ser posterior a la recepción',
    );
  }
  const terms =
    input.paymentTerms ?? (supplierCreditDays > 0 ? 'credit' : 'cash');
  if (terms === 'cash') {
    return {
      invoiceFolio: input.invoiceFolio ?? null,
      invoiceDate,
      paymentTerms: 'cash',
      creditDays: null,
      dueDate: null,
    };
  }
  const creditDays = input.creditDays ?? supplierCreditDays;
  if (creditDays <= 0) {
    throw validationFailed('Captura los días de crédito');
  }
  return {
    invoiceFolio: input.invoiceFolio ?? null,
    invoiceDate,
    paymentTerms: 'credit',
    creditDays,
    dueDate: dueDate({ invoiceDate, receivedOn, creditDays }),
  };
}

/**
 * Recepciones de compra (design de compras §5.6, §5.7): recibir una orden
 * autorizada (parcial o completa) y la recepción directa. Es el único
 * servicio de compras que escribe existencias (vía el ledger).
 */
@Injectable()
export class GoodsReceiptsService {
  constructor(
    private readonly inventoryTx: InventoryTx,
    private readonly ledger: InventoryLedgerService,
    private readonly operations: InventoryOperationsService,
    private readonly sequences: SequencesService,
    private readonly orders: PurchaseOrdersService,
    private readonly audit: AuditService,
  ) {}

  /** Recibir (`authorized | partially_received`) con `Idempotency-Key` (§5.6). */
  receive(
    actor: AuthUser,
    id: string,
    dto: ReceiveDto,
    operationId: string,
    context: RequestContext,
  ): Promise<Replayable<ReceiptOperationResult>> {
    const received = dto.items.map((item) => ({
      itemId: item.itemId.toLowerCase(),
      quantity: new Prisma.Decimal(item.quantity),
    }));
    return this.inventoryTx.write(
      async (tx) => {
        const organizationId = actor.organizationId;
        // 1. Orden FOR UPDATE.
        const order = await lockPurchaseOrder(tx, organizationId, id);
        // 2. Clave.
        const key: OperationKey = {
          organizationId,
          operationId,
          kind: 'purchase_receive',
          documentId: order.id,
          requestHash: operationHash(
            'purchase_receive',
            order.id,
            receiptPayload({
              ...invoiceTermsOf(dto),
              actorId: actor.id,
              items: received,
            }),
          ),
          purchaseOrderId: order.id,
        };
        const existing = await this.operations.findReplay(tx, key);
        if (existing) {
          return {
            result: await this.result(
              tx,
              actor,
              order.id,
              existing.goodsReceiptId!,
              'purchase_receive',
            ),
            replayed: true,
          };
        }
        // 3. Estado.
        if (order.status !== 'authorized' && order.status !== 'partially_received') {
          throw invalidDocumentState(order.status);
        }
        // 4. Partidas (sentencia nueva después del bloqueo) y cantidades.
        const items = await tx.purchaseItem.findMany({
          where: { organizationId, purchaseOrderId: order.id },
          orderBy: { lineNumber: 'asc' },
        });
        const quantities = this.receivedQuantities(items, received);
        // 5. Proveedor (sin exigir activo, RN-38), fecha y condición de pago.
        const supplier = await tx.supplier.findUniqueOrThrow({
          where: {
            organizationId_id: { organizationId, id: order.supplier_id },
          },
          select: { creditDays: true },
        });
        const now = new Date();
        const receivedOn = businessDate(now);
        const terms = resolveTerms(dto, supplier.creditDays, receivedOn);
        // 6. Factura repetida del proveedor (el índice único es el respaldo en carrera).
        await this.checkInvoice(tx, organizationId, order.supplier_id, terms);
        // 7–8. Recepción, movimientos y recibido por partida.
        const written = await writeReceipt(
          tx,
          { ledger: this.ledger, sequences: this.sequences },
          {
            organizationId,
            actorId: actor.id,
            order: {
              id: order.id,
              branchId: order.branch_id,
              warehouseId: order.warehouse_id,
              supplierId: order.supplier_id,
            },
            receivedOn,
            terms,
            items,
            received: quantities,
          },
        );
        // 8.6. Estado siempre (updated_at refleja la recepción) y un evento por recepción (D14).
        await tx.purchaseOrder.update({
          where: { id: order.id },
          data: {
            status: written.status,
            ...(written.status === 'received' ? { receivedAt: now } : {}),
          },
        });
        await tx.purchaseOrderEvent.create({
          data: {
            organizationId,
            purchaseOrderId: order.id,
            fromStatus: order.status,
            status: written.status,
            goodsReceiptId: written.receiptId,
            createdById: actor.id,
            createdAt: now,
          },
        });
        // 9. Clave con la recepción nueva.
        await this.operations.insert(
          tx,
          { ...key, goodsReceiptId: written.receiptId },
          actor.id,
        );
        // 10. Auditoría.
        await this.audit.record(
          inventoryAuditEntry(
            actor,
            context,
            'goods_receipts.created',
            'goods_receipt',
            written.receiptId,
            {
              folio: written.receiptFolio,
              purchaseOrderId: order.id,
              orderFolio: order.folio,
              lines: items
                .filter((item) => quantities.has(item.id))
                .map((item) => ({
                  line: item.lineNumber,
                  sku: item.sku,
                  quantity: formatQuantity(
                    quantities.get(item.id)!,
                    item.unitPrecision,
                  ),
                })),
              invoiceFolio: terms.invoiceFolio,
              paymentTerms: terms.paymentTerms,
              dueDate: terms.dueDate,
              orderStatusAfter: written.status,
            },
          ),
          tx,
        );
        return {
          result: await this.result(
            tx,
            actor,
            order.id,
            written.receiptId,
            'purchase_receive',
          ),
          replayed: false,
        };
      },
      { timeout: INVENTORY_COMMAND_TIMEOUT },
    );
  }

  /**
   * Recepción directa (§5.7, D2): orden `received` de origen `direct` y su
   * recepción completa en un paso, con exactamente un evento `null → received`.
   */
  receiveDirect(
    actor: AuthUser,
    dto: DirectReceiptDto,
    operationId: string,
    context: RequestContext,
  ): Promise<Replayable<ReceiptOperationResult>> {
    return this.inventoryTx.write(
      async (tx) => {
        const organizationId = actor.organizationId;
        // 1. Bloqueo consultivo de la clave (nivel 0): serializa la misma clave.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId}::text || ':purchase_direct:' || ${operationId}::text, 0))`;
        // 2. Clave sin documento; el payload es el cuerpo tal como llegó.
        const key: OperationKey = {
          organizationId,
          operationId,
          kind: 'purchase_receive_direct',
          documentId: null,
          requestHash: operationHash(
            'purchase_receive_direct',
            null,
            directReceiptPayload({
              ...invoiceTermsOf(dto),
              actorId: actor.id,
              supplierId: dto.supplierId,
              warehouseId: dto.warehouseId,
              notes: dto.notes,
              items: dto.items.map((item) => ({
                variantId: item.variantId,
                quantity: new Prisma.Decimal(item.quantity),
                unitCost: new Prisma.Decimal(item.unitCost),
                taxProfile: item.taxProfile ?? null,
                discount: item.discount
                  ? {
                      type: item.discount.type,
                      value: new Prisma.Decimal(item.discount.value),
                    }
                  : null,
              })),
            }),
          ),
        };
        const existing = await this.operations.findReplay(tx, key);
        if (existing) {
          return {
            result: await this.result(
              tx,
              actor,
              existing.purchaseOrderId!,
              existing.goodsReceiptId!,
              'purchase_receive_direct',
            ),
            replayed: true,
          };
        }
        // 3. Borrador con el proveedor FOR SHARE (nivel 3) y la calculadora.
        const draft = await validateDraft(tx, organizationId, dto, {
          lockSupplier: true,
        });
        const branchId = draft.warehouse.branchId;
        // 4. Un solo `now` para todo el comando (D22).
        const now = new Date();
        const receivedOn = businessDate(now);
        const terms = resolveTerms(dto, draft.supplier.creditDays, receivedOn);
        await this.checkInvoice(tx, organizationId, draft.supplier.id, terms);
        // 5. Saldos y relectura de variantes con los productos ya FOR SHARE.
        await this.ledger.lock(
          tx,
          organizationId,
          draft.lines.map((line) => ({
            variantId: line.variantId,
            warehouseId: draft.warehouse.id,
            line: line.line,
          })),
        );
        const variants = await readVariants(
          tx,
          organizationId,
          draft.lines.map((line) => line.variantId),
        );
        for (const line of draft.lines) {
          checkVariant(variants.get(line.variantId), line.line, line.quantity, 400);
        }
        // Las dos secuencias en orden alfabético (nivel 8) y el folio OC-.
        await this.sequences.lock(tx, organizationId, [
          goodsReceiptSequenceCode(branchId),
          purchaseOrderSequenceCode(branchId),
        ]);
        const folio = formatPurchaseFolio(
          'OC',
          draft.warehouse.branchCode,
          await this.sequences.next(
            tx,
            organizationId,
            purchaseOrderSequenceCode(branchId),
          ),
        );
        // 6. Orden recibida (sin evento) y su recepción completa.
        const order = await insertOrder(tx, {
          organizationId,
          branchId,
          warehouseId: draft.warehouse.id,
          supplierId: draft.supplier.id,
          folio,
          status: 'received',
          origin: 'direct',
          createdById: actor.id,
          notes: dto.notes ?? null,
          expectedDate: null,
          now,
          lines: draft.lines,
          calc: draft.calc,
        });
        const written = await writeReceipt(
          tx,
          { ledger: this.ledger, sequences: this.sequences },
          {
            organizationId,
            actorId: actor.id,
            order: {
              id: order.id,
              branchId,
              warehouseId: draft.warehouse.id,
              supplierId: draft.supplier.id,
            },
            receivedOn,
            terms,
            items: order.items,
            received: new Map(order.items.map((item) => [item.id, item.quantity])),
          },
        );
        if (written.status !== 'received') {
          throw new Error('receiveDirect: la recepción directa debe quedar completa');
        }
        await tx.purchaseOrderEvent.create({
          data: {
            organizationId,
            purchaseOrderId: order.id,
            fromStatus: null,
            status: 'received',
            goodsReceiptId: written.receiptId,
            createdById: actor.id,
            createdAt: now,
          },
        });
        // 7. Clave y auditoría (una sola, D16).
        await this.operations.insert(
          tx,
          { ...key, purchaseOrderId: order.id, goodsReceiptId: written.receiptId },
          actor.id,
        );
        await this.audit.record(
          inventoryAuditEntry(
            actor,
            context,
            'purchase_orders.received_direct',
            'purchase_order',
            order.id,
            {
              folio,
              receiptFolio: written.receiptFolio,
              supplierId: draft.supplier.id,
              warehouseId: draft.warehouse.id,
              lines: draft.lines.length,
              total: draft.calc.total.toFixed(2),
              invoiceFolio: terms.invoiceFolio,
            },
          ),
          tx,
        );
        return {
          result: await this.result(
            tx,
            actor,
            order.id,
            written.receiptId,
            'purchase_receive_direct',
          ),
          replayed: false,
        };
      },
      { timeout: INVENTORY_COMMAND_TIMEOUT },
    );
  }

  /**
   * Cuerpo contra las partidas de la orden (§5.6 paso 4): `itemId` ajeno →
   * 400 `invalid_purchase_item`; todas en 0 → 400; precisión de la partida →
   * 400; más de lo pendiente → 409 `receipt_exceeds_pending` (la primera por
   * `line`). Devuelve solo las de qᵣ > 0.
   */
  private receivedQuantities(
    items: readonly PurchaseItem[],
    received: readonly { itemId: string; quantity: Decimal }[],
  ): Map<string, Decimal> {
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const entry of received) {
      if (!byId.has(entry.itemId)) {
        throw invalidPurchaseItem(entry.itemId);
      }
    }
    const quantities = new Map(
      received
        .filter((entry) => entry.quantity.greaterThan(0))
        .map((entry) => [entry.itemId, entry.quantity]),
    );
    if (quantities.size === 0) {
      throw validationFailed('Captura al menos una cantidad recibida');
    }
    for (const item of items) {
      const quantity = quantities.get(item.id);
      if (quantity === undefined) {
        continue;
      }
      if (!fitsPrecision(quantity, item.unitPrecision)) {
        throw invalidQuantityPrecision(
          item.lineNumber,
          item.sku,
          item.unitSymbol,
          item.unitPrecision,
        );
      }
      const pending = item.quantity.minus(item.receivedQuantity);
      if (quantity.greaterThan(pending)) {
        throw receiptExceedsPending(
          item.lineNumber,
          item.sku,
          formatQuantity(quantity, item.unitPrecision),
          formatQuantity(pending, item.unitPrecision),
        );
      }
    }
    return quantities;
  }

  /** Factura del proveedor ya registrada (citext: sin distinguir mayúsculas) → 409 con su recepción. */
  private async checkInvoice(
    tx: Tx,
    organizationId: string,
    supplierId: string,
    terms: ReceiptTerms,
  ): Promise<void> {
    if (terms.invoiceFolio === null) {
      return;
    }
    const found = await tx.goodsReceipt.findFirst({
      where: {
        organizationId,
        supplierId,
        supplierInvoiceFolio: terms.invoiceFolio,
      },
      select: { folio: true },
    });
    if (found) {
      throw duplicateSupplierInvoice(found.folio);
    }
  }

  /**
   * Respuesta de recibir y de la directa, igual en la primera vez y en la
   * repetición: la recepción y los movimientos de la operación original y el
   * detalle vigente de la orden (§6).
   */
  private async result(
    tx: Tx,
    actor: AuthUser,
    orderId: string,
    receiptId: string,
    kind: 'purchase_receive' | 'purchase_receive_direct',
  ): Promise<ReceiptOperationResult> {
    const document = await this.orders.detail(tx, actor, orderId);
    const receipt = await tx.goodsReceipt.findUniqueOrThrow({
      where: { id: receiptId },
      select: { id: true, folio: true },
    });
    const movements = await this.operations.movements(
      tx,
      actor.organizationId,
      kind,
      receipt.id,
    );
    const lineByVariant = new Map<string, MovementLine>(
      document.items.map((item) => [
        item.variantId,
        { line: item.line, precision: item.unit.precision },
      ]),
    );
    const { movements: views, balances } = toOperationResult(
      document,
      movements,
      lineByVariant,
      showCosts(actor),
    );
    return {
      document,
      receiptId: receipt.id,
      receiptFolio: receipt.folio,
      movements: views,
      balances,
    };
  }
}
