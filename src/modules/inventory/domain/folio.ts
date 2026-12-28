/** Prefijo del folio: `AJ-` ajustes, `TR-` transferencias. */
export type FolioPrefix = 'AJ' | 'TR';

/**
 * Folio de un documento con el número de `SequencesService.next`: al menos
 * 6 dígitos (`AJ-000001`, `TR-000123`, `AJ-1000000`), como pide la CHECK
 * `^AJ-[0-9]{6,}$` / `^TR-[0-9]{6,}$`.
 */
export function formatFolio(prefix: FolioPrefix, value: bigint): string {
  return `${prefix}-${value.toString().padStart(6, '0')}`;
}
