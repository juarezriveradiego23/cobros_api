import { Injectable } from '@nestjs/common';
import type {
  InventoryOperation,
  Prisma,
} from '../../generated/prisma/client.js';
import type { OperationKind } from './domain/request-hash.js';
import { idempotencyKeyReused } from './inventory-errors.js';
import type { MovementRow } from './inventory-mappers.js';
import type { Tx } from './inventory-tx.js';

/** Operación idempotente: clave, tipo, documento y hash (design §8). */
export interface OperationKey {
  organizationId: string;
  /** `Idempotency-Key` en minúsculas. */
  operationId: string;
  kind: OperationKind;
  /**
   * Id del documento leído de la BD, el que se compara en la repetición.
   * `null` solo con 'purchase_receive_direct' (el documento aún no existía).
   */
  documentId: string | null;
  requestHash: string;
  /** Solo para insert. Todos los purchase_* llenan purchase_order_id; recibir y directa, también goods_receipt_id. */
  purchaseOrderId?: string;
  goodsReceiptId?: string;
}

/** Columna del documento que se compara en la repetición; `undefined` = no se compara (directa). */
function storedDocumentId(
  row: InventoryOperation,
  kind: OperationKind,
): string | null | undefined {
  switch (kind) {
    case 'adjustment_apply':
      return row.adjustmentId;
    case 'transfer_send':
    case 'transfer_receive':
      return row.transferId;
    case 'purchase_authorize':
    case 'purchase_receive':
    case 'purchase_close':
    case 'purchase_cancel':
      return row.purchaseOrderId;
    case 'purchase_receive_direct':
      return undefined;
  }
}

/** Columnas de un movimiento para las respuestas. */
export const MOVEMENT_SELECT = {
  id: true,
  variantId: true,
  warehouseId: true,
  sequence: true,
  type: true,
  quantity: true,
  unitCost: true,
  onHandAfter: true,
  averageCostAfter: true,
} as const;

/**
 * Claves de idempotencia del inventario (tabla `inventory_operations`), en la
 * misma transacción que los movimientos: o quedan las dos cosas o ninguna.
 */
@Injectable()
export class InventoryOperationsService {
  /**
   * Paso 2 de §8.4, con el documento ya bloqueado: la fila si la clave ya se
   * usó en esta misma operación (repetición), `null` si es nueva, y 409
   * `idempotency_key_reused` si se usó en otra (otro tipo, documento o hash).
   * Con 'purchase_receive_direct' no se compara documento (no existía).
   */
  async findReplay(
    tx: Tx,
    key: OperationKey,
  ): Promise<InventoryOperation | null> {
    const existing = await tx.inventoryOperation.findUnique({
      where: {
        organizationId_operationId: {
          organizationId: key.organizationId,
          operationId: key.operationId,
        },
      },
    });
    if (!existing) {
      return null;
    }
    if (
      existing.kind === key.kind &&
      existing.requestHash === key.requestHash
    ) {
      const stored = storedDocumentId(existing, key.kind);
      if (
        stored === undefined ||
        (key.documentId !== null && stored === key.documentId.toLowerCase())
      ) {
        return existing;
      }
    }
    throw idempotencyKeyReused();
  }

  /** `findReplay` para ajustes y transferencias: `true` si es repetición. */
  async isReplay(tx: Tx, key: OperationKey): Promise<boolean> {
    return (await this.findReplay(tx, key)) !== null;
  }

  /** Paso 4 de §8.4. Una carrera con la misma clave en otro documento da P2002 en la PK → 409 (InventoryTx). */
  async insert(tx: Tx, key: OperationKey, actorId: string): Promise<void> {
    await tx.inventoryOperation.create({
      data: {
        organizationId: key.organizationId,
        operationId: key.operationId,
        kind: key.kind,
        ...documentColumns(key),
        requestHash: key.requestHash,
        createdById: actorId,
      },
    });
  }

  /**
   * Movimientos que dejó una operación (§8.5): ajuste por `adjustment_id`;
   * envío y recepción por `transfer_id` y tipo; recibir y directa de compras
   * por `goods_receipt_id` (`documentId` es la recepción). Los demás
   * `purchase_*` no tienen movimientos.
   */
  movements(
    tx: Tx,
    organizationId: string,
    kind: OperationKind,
    documentId: string,
  ): Promise<MovementRow[]> {
    return tx.inventoryMovement.findMany({
      where: movementWhere(organizationId, kind, documentId),
      select: MOVEMENT_SELECT,
      orderBy: [{ sequence: 'asc' }, { id: 'asc' }],
    });
  }
}

function movementWhere(
  organizationId: string,
  kind: OperationKind,
  documentId: string,
): Prisma.InventoryMovementWhereInput {
  switch (kind) {
    case 'adjustment_apply':
      return { organizationId, adjustmentId: documentId };
    case 'transfer_send':
      return { organizationId, transferId: documentId, type: 'transfer_out' };
    case 'transfer_receive':
      return { organizationId, transferId: documentId, type: 'transfer_in' };
    case 'purchase_receive':
    case 'purchase_receive_direct':
      return {
        organizationId,
        goodsReceiptId: documentId,
        type: 'purchase_receipt',
      };
    case 'purchase_authorize':
    case 'purchase_close':
    case 'purchase_cancel':
      throw new Error(
        `InventoryOperationsService.movements: ${kind} no tiene movimientos`,
      );
  }
}

/**
 * Columnas de documento por tipo (switch exhaustivo). Un purchase_* sin
 * `purchaseOrderId`, o recibir/directa sin `goodsReceiptId`, es un bug del
 * servicio (Error → 500; la CHECK inventory_operations_document_check es el
 * respaldo).
 */
function documentColumns(key: OperationKey): {
  adjustmentId: string | null;
  transferId: string | null;
  purchaseOrderId: string | null;
  goodsReceiptId: string | null;
} {
  const none = {
    adjustmentId: null,
    transferId: null,
    purchaseOrderId: null,
    goodsReceiptId: null,
  };
  switch (key.kind) {
    case 'adjustment_apply':
      return { ...none, adjustmentId: requireId(key, key.documentId) };
    case 'transfer_send':
    case 'transfer_receive':
      return { ...none, transferId: requireId(key, key.documentId) };
    case 'purchase_authorize':
    case 'purchase_close':
    case 'purchase_cancel':
      return { ...none, purchaseOrderId: requireId(key, key.purchaseOrderId) };
    case 'purchase_receive':
    case 'purchase_receive_direct':
      return {
        ...none,
        purchaseOrderId: requireId(key, key.purchaseOrderId),
        goodsReceiptId: requireId(key, key.goodsReceiptId),
      };
  }
}

function requireId(key: OperationKey, id: string | null | undefined): string {
  if (id == null) {
    throw new Error(
      `InventoryOperationsService.insert: falta el documento de ${key.kind}`,
    );
  }
  return id;
}
