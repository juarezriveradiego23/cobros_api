import type { SequenceCode } from '../../catalog/sequences.service.js';

/**
 * Secuencia de folios de órdenes de compra de una sucursal (RN-32):
 * `purchase_order:<branch_id>` en minúsculas (CHECK `sequences_code_check`).
 */
export function purchaseOrderSequenceCode(branchId: string): SequenceCode {
  return `purchase_order:${branchId.toLowerCase()}`;
}

/** Secuencia de folios de recepciones de una sucursal (RN-33): `goods_receipt:<branch_id>`. */
export function goodsReceiptSequenceCode(branchId: string): SequenceCode {
  return `goods_receipt:${branchId.toLowerCase()}`;
}

/**
 * Folio de orden (`OC`) o de recepción (`RC`): prefijo, código de la sucursal
 * en mayúsculas y el número con al menos 6 dígitos (`OC-MATRIZ-000001`,
 * `RC-MATRIZ-1000000`).
 */
export function formatPurchaseFolio(
  prefix: 'OC' | 'RC',
  branchCode: string,
  value: bigint,
): string {
  return `${prefix}-${branchCode.toUpperCase()}-${value.toString().padStart(6, '0')}`;
}
