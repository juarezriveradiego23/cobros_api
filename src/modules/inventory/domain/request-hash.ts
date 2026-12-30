import { createHash } from 'node:crypto';
import type { Prisma } from '../../../generated/prisma/client.js';

export type OperationKind =
  | 'adjustment_apply'
  | 'transfer_send'
  | 'transfer_receive'
  | 'purchase_authorize'
  | 'purchase_receive'
  | 'purchase_receive_direct'
  | 'purchase_close'
  | 'purchase_cancel';

/**
 * Hash de una operación idempotente (design §8.3): SHA-256 hex de
 * `JSON.stringify({ kind, documentId, payload })`. `documentId` es el id
 * leído de la BD; se pasa a minúsculas por si el llamador usó el de la ruta.
 * `null` solo en la recepción directa (el documento aún no existe): queda
 * `"documentId":null`.
 */
export function operationHash(
  kind: OperationKind,
  documentId: string | null,
  payload: unknown,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        kind,
        documentId: documentId === null ? null : documentId.toLowerCase(),
        payload,
      }),
    )
    .digest('hex');
}

/**
 * `payload` de `transfer_receive`: `[itemId, cantidad]` con el id en
 * minúsculas, ordenado por id. `toFixed()` sin argumento quita los ceros a la
 * derecha sin redondear: `"3"` = `"3.000"`, pero `"1.2504"` ≠ `"1.250"`.
 */
export function receivePayload(
  items: readonly { itemId: string; receivedQuantity: Prisma.Decimal }[],
): [string, string][] {
  return items
    .map((item): [string, string] => [
      item.itemId.toLowerCase(),
      item.receivedQuantity.toFixed(),
    ])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
