import { Injectable } from '@nestjs/common';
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
  /** Id del documento leído de la BD. */
  documentId: string;
  requestHash: string;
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
   * Paso 2 de §8.4, con el documento ya bloqueado: `true` si la clave ya se
   * usó en esta misma operación (repetición), `false` si es nueva, y 409
   * `idempotency_key_reused` si se usó en otra (otro tipo, documento o hash).
   */
  async isReplay(tx: Tx, key: OperationKey): Promise<boolean> {
    const existing = await tx.inventoryOperation.findUnique({
      where: {
        organizationId_operationId: {
          organizationId: key.organizationId,
          operationId: key.operationId,
        },
      },
    });
    if (!existing) {
      return false;
    }
    const documentId =
      key.kind === 'adjustment_apply'
        ? existing.adjustmentId
        : existing.transferId;
    if (
      existing.kind === key.kind &&
      documentId === key.documentId.toLowerCase() &&
      existing.requestHash === key.requestHash
    ) {
      return true;
    }
    throw idempotencyKeyReused();
  }

  /** Paso 4 de §8.4. Una carrera con la misma clave en otro documento da P2002 en la PK → 409 (InventoryTx). */
  async insert(tx: Tx, key: OperationKey, actorId: string): Promise<void> {
    const isAdjustment = key.kind === 'adjustment_apply';
    await tx.inventoryOperation.create({
      data: {
        organizationId: key.organizationId,
        operationId: key.operationId,
        kind: key.kind,
        adjustmentId: isAdjustment ? key.documentId : null,
        transferId: isAdjustment ? null : key.documentId,
        requestHash: key.requestHash,
        createdById: actorId,
      },
    });
  }

  /**
   * Movimientos que dejó una operación (§8.5): ajuste por `adjustment_id`;
   * envío y recepción por `transfer_id` y tipo.
   */
  movements(
    tx: Tx,
    organizationId: string,
    kind: OperationKind,
    documentId: string,
  ): Promise<MovementRow[]> {
    const where =
      kind === 'adjustment_apply'
        ? { organizationId, adjustmentId: documentId }
        : {
            organizationId,
            transferId: documentId,
            type:
              kind === 'transfer_send'
                ? ('transfer_out' as const)
                : ('transfer_in' as const),
          };
    return tx.inventoryMovement.findMany({
      where,
      select: MOVEMENT_SELECT,
      orderBy: [{ sequence: 'asc' }, { id: 'asc' }],
    });
  }
}
