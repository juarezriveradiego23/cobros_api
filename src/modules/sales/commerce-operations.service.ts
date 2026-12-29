import { Injectable } from '@nestjs/common';
import type { CommerceOperation } from '../../generated/prisma/client.js';
import type { Tx } from './commerce-tx.js';
import type { CommerceOperationKind } from './domain/request-hash.js';
import { idempotencyKeyReused } from './sales-errors.js';

/** Clave de una operación comercial idempotente (design §7.2). */
export interface CommerceOperationKey {
  organizationId: string;
  /** `Idempotency-Key` en minúsculas. */
  operationId: string;
  kind: CommerceOperationKind;
  /** `commerceHash(kind, payload)`. */
  requestHash: string;
}

/** Documento que creó o cambió la operación (exactamente uno, CHECK `commerce_operations_document_check`). */
export type CommerceOperationDocument =
  | { saleId: string }
  | { cashSessionId: string }
  | { cashMovementId: string }
  | { paymentId: string }
  | { refundId: string };

/** Lo que `check` necesita: el cliente raíz (comprobación previa) o una transacción. */
type OperationsClient = Pick<Tx, 'commerceOperation'>;

/**
 * Claves de idempotencia de ventas, caja y pagos (tabla
 * `commerce_operations`), insertadas en la misma transacción que el comando:
 * si el comando falla, la clave no queda.
 */
@Injectable()
export class CommerceOperationsService {
  /**
   * `null` si la clave es nueva; la fila si es una repetición (mismo `kind`
   * y hash); 409 `idempotency_key_reused` si se usó con otro `kind` u otro
   * hash. Sirve fuera de la transacción (comprobación previa de confirmar y
   * cancelar, §7.4) y dentro, después de los bloqueos del documento.
   */
  async check(
    client: OperationsClient,
    key: CommerceOperationKey,
  ): Promise<CommerceOperation | null> {
    const existing = await client.commerceOperation.findUnique({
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
      return existing;
    }
    throw idempotencyKeyReused();
  }

  /**
   * Registra la clave con su documento. Una carrera con la misma clave da
   * P2002 en `commerce_operations_pkey` → 409 `idempotency_key_reused`
   * (CommerceTx).
   */
  async insert(
    tx: Tx,
    key: CommerceOperationKey,
    document: CommerceOperationDocument,
    actorId: string,
  ): Promise<void> {
    await tx.commerceOperation.create({
      data: {
        organizationId: key.organizationId,
        operationId: key.operationId,
        kind: key.kind,
        saleId: 'saleId' in document ? document.saleId : null,
        cashSessionId:
          'cashSessionId' in document ? document.cashSessionId : null,
        cashMovementId:
          'cashMovementId' in document ? document.cashMovementId : null,
        paymentId: 'paymentId' in document ? document.paymentId : null,
        refundId: 'refundId' in document ? document.refundId : null,
        requestHash: key.requestHash,
        createdById: actorId,
      },
    });
  }
}
