import { Injectable } from '@nestjs/common';
import type { PurchaseItem } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { validationFailed } from '../catalog/catalog-errors.js';
import { SequencesService } from '../catalog/sequences.service.js';
import { formatQuantity } from '../inventory/domain/quantity.js';
import { operationHash } from '../inventory/domain/request-hash.js';
import type { Replayable } from '../inventory/command-response.js';
import { invalidWarehouse } from '../inventory/inventory-errors.js';
import { showCosts } from '../inventory/inventory-mappers.js';
import {
  InventoryOperationsService,
  type OperationKey,
} from '../inventory/inventory-operations.service.js';
import {
  InventoryTx,
  inventoryAuditEntry,
  type RequestContext,
  type Tx,
} from '../inventory/inventory-tx.js';
import { ticketBlock } from '../sales/sales-queries.js';
import { businessDate } from './domain/business-date.js';
import {
  calculatePurchase,
  type PurchaseCalcOk,
} from './domain/purchase-calculator.js';
import {
  formatPurchaseFolio,
  purchaseOrderSequenceCode,
} from './domain/purchase-folio.js';
import { authorizePayload, reasonPayload } from './domain/request-hash.js';
import type {
  AuthorizeDto,
  PurchaseOrderDraftDto,
  PurchaseOrdersQuery,
  ReasonDto,
} from './dto/purchase-orders.dto.js';
import {
  calcInput,
  calcOrThrow,
  checkVariant,
  readVariants,
  snapshotOf,
  validateDraft,
} from './purchase-draft.js';
import {
  insertOrder,
  orderItemsData,
  orderTotalsData,
} from './purchase-order-writer.js';
import {
  invalidDocumentState,
  invalidSupplier,
  purchaseOrderChanged,
  purchaseOrderNotFound,
} from './purchases-errors.js';
import {
  dateOnlyValue,
  toPurchaseOrderDetail,
  toPurchaseOrderSummary,
} from './purchases-mappers.js';
import {
  ORDER_DETAIL_INCLUDE,
  ORDER_SUMMARY_INCLUDE,
  dueFilterProblem,
  lockPurchaseOrder,
  purchaseOrdersWhere,
  type LockedPurchaseOrder,
} from './purchases-queries.js';
import type {
  PurchaseOrderDetail,
  PurchaseOrderPage,
} from './purchases.types.js';

/**
 * Órdenes de compra (design de compras §5.4, §5.5, §5.8): listado, detalle,
 * crear y editar el borrador, autorizar, cerrar y cancelar. Ninguno de estos
 * comandos toca `inventories` ni `inventory_movements` (AC-007): solo
 * `GoodsReceiptsService` llama al ledger.
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryTx: InventoryTx,
    private readonly operations: InventoryOperationsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  async list(
    actor: AuthUser,
    query: PurchaseOrdersQuery,
  ): Promise<PurchaseOrderPage> {
    const problem = dueFilterProblem(query);
    if (problem) {
      throw validationFailed(problem);
    }
    const where = purchaseOrdersWhere(
      actor.organizationId,
      query,
      businessDate(new Date()),
    );
    const [rows, total] = await Promise.all([
      this.prisma.purchaseOrder.findMany({
        where,
        include: ORDER_SUMMARY_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    const dueDates =
      rows.length === 0
        ? []
        : await this.prisma.goodsReceipt.groupBy({
            by: ['purchaseOrderId'],
            where: {
              organizationId: actor.organizationId,
              purchaseOrderId: { in: rows.map((row) => row.id) },
              paymentTerms: 'credit',
            },
            _min: { dueDate: true },
          });
    const dueByOrder = new Map(
      dueDates.map((row) => [row.purchaseOrderId, row._min.dueDate]),
    );
    const costs = showCosts(actor);
    return {
      items: rows.map((row) =>
        toPurchaseOrderSummary(row, dueByOrder.get(row.id) ?? null, costs),
      ),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  get(actor: AuthUser, id: string): Promise<PurchaseOrderDetail> {
    return this.detail(this.prisma, actor, id);
  }

  /** Detalle vigente (también el de las repeticiones idempotentes, §6). */
  async detail(
    client: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<PurchaseOrderDetail> {
    const row = await client.purchaseOrder.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
      include: ORDER_DETAIL_INCLUDE,
    });
    if (!row) {
      throw purchaseOrderNotFound();
    }
    const header = await ticketBlock(
      client,
      actor.organizationId,
      row.branchId,
    );
    return toPurchaseOrderDetail(row, { showCosts: showCosts(actor), header });
  }

  /** Borrador con folio `OC-` de su sucursal, versión 1 y evento `null → draft` (§5.4). */
  create(
    actor: AuthUser,
    dto: PurchaseOrderDraftDto,
    context: RequestContext,
  ): Promise<PurchaseOrderDetail> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const draft = await validateDraft(tx, organizationId, dto);
      const branchId = draft.warehouse.branchId;
      const folio = formatPurchaseFolio(
        'OC',
        draft.warehouse.branchCode,
        await this.sequences.next(
          tx,
          organizationId,
          purchaseOrderSequenceCode(branchId),
        ),
      );
      const order = await insertOrder(tx, {
        organizationId,
        branchId,
        warehouseId: draft.warehouse.id,
        supplierId: draft.supplier.id,
        folio,
        status: 'draft',
        origin: 'normal',
        createdById: actor.id,
        notes: dto.notes ?? null,
        expectedDate: dto.expectedDate ?? null,
        lines: draft.lines,
        calc: draft.calc,
      });
      await this.record(tx, actor, context, 'purchase_orders.created', order.id, {
        folio,
        supplierId: draft.supplier.id,
        warehouseId: draft.warehouse.id,
        lines: draft.lines.length,
        total: draft.calc.total.toFixed(2),
      });
      return this.detail(tx, actor, order.id);
    });
  }

  /**
   * Reemplaza el borrador completo (partidas borradas e insertadas 1…n),
   * `version + 1`, sin evento. El almacén solo cambia dentro de la sucursal
   * de la orden (D11). Sin control de versión (D19).
   */
  update(
    actor: AuthUser,
    id: string,
    dto: PurchaseOrderDraftDto,
    context: RequestContext,
  ): Promise<PurchaseOrderDetail> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const order = await lockPurchaseOrder(tx, organizationId, id);
      if (order.status !== 'draft') {
        throw invalidDocumentState(order.status);
      }
      const draft = await validateDraft(tx, organizationId, dto, {
        branchId: order.branch_id,
      });
      await tx.purchaseItem.deleteMany({
        where: { organizationId, purchaseOrderId: order.id },
      });
      await tx.purchaseItem.createMany({
        data: orderItemsData(organizationId, order.id, draft.lines, draft.calc),
      });
      await tx.purchaseOrder.update({
        where: { id: order.id },
        data: {
          supplierId: draft.supplier.id,
          warehouseId: draft.warehouse.id,
          notes: dto.notes ?? null,
          expectedDate: dto.expectedDate
            ? dateOnlyValue(dto.expectedDate)
            : null,
          ...orderTotalsData(draft.calc),
          version: { increment: 1 },
        },
      });
      await this.record(tx, actor, context, 'purchase_orders.updated', order.id, {
        folio: order.folio,
        version: order.version + 1,
        supplierId: draft.supplier.id,
        warehouseId: draft.warehouse.id,
        lines: draft.lines.length,
        total: draft.calc.total.toFixed(2),
      });
      return this.detail(tx, actor, order.id);
    });
  }

  /**
   * `draft → authorized` con la versión revisada (RN-44) y `Idempotency-Key`
   * (§5.5): bloqueo → clave → estado → validación → escritura.
   */
  authorize(
    actor: AuthUser,
    id: string,
    dto: AuthorizeDto,
    operationId: string,
    context: RequestContext,
  ): Promise<Replayable<PurchaseOrderDetail>> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const order = await lockPurchaseOrder(tx, organizationId, id);
      const key = this.key(actor, operationId, 'purchase_authorize', order, {
        payload: authorizePayload({ actorId: actor.id, version: dto.version }),
      });
      if (await this.operations.findReplay(tx, key)) {
        return { result: await this.detail(tx, actor, order.id), replayed: true };
      }
      if (order.status !== 'draft') {
        throw invalidDocumentState(order.status);
      }
      if (dto.version !== order.version) {
        throw purchaseOrderChanged();
      }
      // Proveedor FOR SHARE (nivel 3): choca con una desactivación en curso.
      const [supplier] = await tx.$queryRaw<{ is_active: boolean }[]>`
        SELECT is_active FROM suppliers
        WHERE organization_id = ${organizationId}::uuid AND id = ${order.supplier_id}::uuid
        FOR SHARE`;
      if (!supplier?.is_active) {
        throw invalidSupplier(409);
      }
      const items = await tx.purchaseItem.findMany({
        where: { organizationId, purchaseOrderId: order.id },
        orderBy: { lineNumber: 'asc' },
      });
      await this.lockCatalogAndWarehouse(tx, organizationId, order, items);
      // Relectura con los productos ya FOR SHARE (sentencia nueva, RN-23, RN-44).
      const variants = await readVariants(
        tx,
        organizationId,
        items.map((item) => item.variantId),
      );
      for (const item of items) {
        const variant = checkVariant(
          variants.get(item.variantId),
          item.lineNumber,
          item.quantity,
          409,
        );
        // Solo lo descriptivo del catálogo se vuelve a fotografiar; perfil,
        // costo y descuento son lo capturado y no se releen.
        const snapshot = snapshotOf(variant);
        await tx.purchaseItem.update({
          where: { id: item.id },
          data: {
            sku: snapshot.sku,
            productName: snapshot.productName,
            variantName: snapshot.variantName,
            unitCode: snapshot.unitCode,
            unitSymbol: snapshot.unitSymbol,
            unitPrecision: snapshot.unitPrecision,
          },
        });
      }
      const calc = this.assertAmounts(items);
      const now = new Date();
      await tx.purchaseOrder.update({
        where: { id: order.id },
        data: {
          status: 'authorized',
          authorizedById: actor.id,
          authorizedAt: now,
        },
      });
      await tx.purchaseOrderEvent.create({
        data: {
          organizationId,
          purchaseOrderId: order.id,
          fromStatus: 'draft',
          status: 'authorized',
          createdById: actor.id,
          createdAt: now,
        },
      });
      await this.operations.insert(tx, key, actor.id);
      await this.record(
        tx,
        actor,
        context,
        'purchase_orders.authorized',
        order.id,
        {
          folio: order.folio,
          version: order.version,
          total: calc.total.toFixed(2),
        },
      );
      return { result: await this.detail(tx, actor, order.id), replayed: false };
    });
  }

  /** `partially_received → closed`: lo pendiente queda como no recibido (RN-05). */
  close(
    actor: AuthUser,
    id: string,
    dto: ReasonDto,
    operationId: string,
    context: RequestContext,
  ): Promise<Replayable<PurchaseOrderDetail>> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const order = await lockPurchaseOrder(tx, organizationId, id);
      const key = this.key(actor, operationId, 'purchase_close', order, {
        payload: reasonPayload({ actorId: actor.id, reason: dto.reason }),
      });
      if (await this.operations.findReplay(tx, key)) {
        return { result: await this.detail(tx, actor, order.id), replayed: true };
      }
      if (order.status !== 'partially_received') {
        throw invalidDocumentState(order.status);
      }
      const items = await tx.purchaseItem.findMany({
        where: { organizationId, purchaseOrderId: order.id },
        orderBy: { lineNumber: 'asc' },
      });
      const notReceived: { line: number; sku: string; quantity: string }[] =
        [];
      for (const item of items) {
        const missing = item.quantity.minus(item.receivedQuantity);
        await tx.purchaseItem.update({
          where: { id: item.id },
          data: { notReceivedQuantity: missing },
        });
        if (missing.greaterThan(0)) {
          notReceived.push({
            line: item.lineNumber,
            sku: item.sku,
            quantity: formatQuantity(missing, item.unitPrecision),
          });
        }
      }
      const now = new Date();
      await tx.purchaseOrder.update({
        where: { id: order.id },
        data: {
          status: 'closed',
          closedById: actor.id,
          closedAt: now,
          closeReason: dto.reason,
        },
      });
      await tx.purchaseOrderEvent.create({
        data: {
          organizationId,
          purchaseOrderId: order.id,
          fromStatus: 'partially_received',
          status: 'closed',
          reason: dto.reason,
          createdById: actor.id,
          createdAt: now,
        },
      });
      await this.operations.insert(tx, key, actor.id);
      await this.record(tx, actor, context, 'purchase_orders.closed', order.id, {
        folio: order.folio,
        reason: dto.reason,
        notReceived,
      });
      return { result: await this.detail(tx, actor, order.id), replayed: false };
    });
  }

  /** `draft | authorized → cancelled` (una autorizada nunca tiene recepciones). */
  cancel(
    actor: AuthUser,
    id: string,
    dto: ReasonDto,
    operationId: string,
    context: RequestContext,
  ): Promise<Replayable<PurchaseOrderDetail>> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const order = await lockPurchaseOrder(tx, organizationId, id);
      const key = this.key(actor, operationId, 'purchase_cancel', order, {
        payload: reasonPayload({ actorId: actor.id, reason: dto.reason }),
      });
      if (await this.operations.findReplay(tx, key)) {
        return { result: await this.detail(tx, actor, order.id), replayed: true };
      }
      if (order.status !== 'draft' && order.status !== 'authorized') {
        throw invalidDocumentState(order.status);
      }
      const now = new Date();
      await tx.purchaseOrder.update({
        where: { id: order.id },
        data: {
          status: 'cancelled',
          cancelledById: actor.id,
          cancelledAt: now,
          cancelReason: dto.reason,
        },
      });
      await tx.purchaseOrderEvent.create({
        data: {
          organizationId,
          purchaseOrderId: order.id,
          fromStatus: order.status,
          status: 'cancelled',
          reason: dto.reason,
          createdById: actor.id,
          createdAt: now,
        },
      });
      await this.operations.insert(tx, key, actor.id);
      await this.record(
        tx,
        actor,
        context,
        'purchase_orders.cancelled',
        order.id,
        { folio: order.folio, reason: dto.reason, fromStatus: order.status },
      );
      return { result: await this.detail(tx, actor, order.id), replayed: false };
    });
  }

  private key(
    actor: AuthUser,
    operationId: string,
    kind: 'purchase_authorize' | 'purchase_close' | 'purchase_cancel',
    order: LockedPurchaseOrder,
    { payload }: { payload: unknown },
  ): OperationKey {
    return {
      organizationId: actor.organizationId,
      operationId,
      kind,
      documentId: order.id,
      requestHash: operationHash(kind, order.id, payload),
      purchaseOrderId: order.id,
    };
  }

  /**
   * Niveles 4 a 6 del orden de bloqueos (§8): productos `FOR SHARE` →
   * unidades `FOR SHARE` (sentencia nueva) → almacén `FOR SHARE` (inactivo →
   * 409 `invalid_warehouse`).
   */
  private async lockCatalogAndWarehouse(
    tx: Tx,
    organizationId: string,
    order: LockedPurchaseOrder,
    items: readonly { productId: string }[],
  ): Promise<void> {
    const productIds = [...new Set(items.map((item) => item.productId))];
    await tx.$queryRaw`
      SELECT id FROM products
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${productIds}::uuid[])
      ORDER BY id FOR SHARE`;
    const products = await tx.$queryRaw<{ unit_id: string }[]>`
      SELECT unit_id FROM products
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${productIds}::uuid[])`;
    const unitIds = [...new Set(products.map((p) => p.unit_id))];
    await tx.$queryRaw`
      SELECT id FROM units
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${unitIds}::uuid[])
      ORDER BY id FOR SHARE`;
    const [warehouse] = await tx.$queryRaw<{ is_active: boolean }[]>`
      SELECT is_active FROM warehouses
      WHERE organization_id = ${organizationId}::uuid AND id = ${order.warehouse_id}::uuid
      FOR SHARE`;
    if (!warehouse?.is_active) {
      throw invalidWarehouse(409);
    }
  }

  /**
   * Los importes no cambian al autorizar (dependen solo de q, c, perfil y
   * descuento): se recalculan y, si difieren de lo guardado, es un bug (500).
   */
  private assertAmounts(items: readonly PurchaseItem[]): PurchaseCalcOk {
    const calc = calcOrThrow(
      calculatePurchase(
        items.map((item) => calcInput({ ...item, line: item.lineNumber })),
      ),
    );
    calc.lines.forEach((line, index) => {
      const item = items[index];
      const same =
        item.grossAmount.equals(line.grossAmount) &&
        item.discountAmount.equals(line.discountAmount) &&
        item.netAmount.equals(line.netAmount) &&
        item.taxAmount.equals(line.taxAmount) &&
        item.totalAmount.equals(line.totalAmount) &&
        item.inventoryUnitCost.equals(line.inventoryUnitCost);
      if (!same) {
        throw new Error(
          `PurchaseOrdersService.authorize: importes de la partida ${item.lineNumber} distintos de la calculadora`,
        );
      }
    });
    return calc;
  }

  private record(
    tx: Tx,
    actor: AuthUser,
    context: RequestContext,
    action: string,
    id: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      inventoryAuditEntry(
        actor,
        context,
        action,
        'purchase_order',
        id,
        metadata,
      ),
      tx,
    );
  }
}
