import type { SequenceCode } from '../../catalog/sequences.service.js';

/**
 * Código de la secuencia de folios de ventas de una sucursal (design §10):
 * `sale:<branch_id>` en minúsculas (CHECK `sequences_code_check`).
 */
export function saleSequenceCode(branchId: string): SequenceCode {
  return `sale:${branchId.toLowerCase()}`;
}

/**
 * Folio de venta: código de la sucursal en mayúsculas, guion y el número con
 * al menos 6 dígitos (`MATRIZ-000001`, `MATRIZ-1000000`). El número no lleva
 * guiones, así que dos sucursales nunca dan el mismo folio.
 */
export function formatSaleFolio(branchCode: string, value: bigint): string {
  return `${branchCode.toUpperCase()}-${value.toString().padStart(6, '0')}`;
}
