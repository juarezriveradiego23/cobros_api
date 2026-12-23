/** Identidad de un movimiento en el kardex (`inventory_movements_kardex_key`). */
export interface MovementIdentity {
  variantId: string;
  warehouseId: string;
  sequence: number;
}

/** Movimiento planeado por el ledger, en el orden de `lines`. */
export interface PlannedMovement extends MovementIdentity {
  line?: number;
}

const keyOf = (m: MovementIdentity) =>
  `${m.variantId}:${m.warehouseId}:${m.sequence}`;

/**
 * Empareja las filas que devolvió `createManyAndReturn` (en cualquier orden)
 * con los movimientos planeados por `(variantId, warehouseId, sequence)` y
 * las devuelve en el orden de `planned`, con su `line`. Lanza `Error` si el
 * número de filas no coincide o si una fila no tiene pareja (design §6.2
 * paso 4).
 */
export function attachLines<R extends MovementIdentity>(
  rows: readonly R[],
  planned: readonly PlannedMovement[],
): (R & { line?: number })[] {
  if (rows.length !== planned.length) {
    throw new Error(
      `attachLines: ${rows.length} filas para ${planned.length} movimientos planeados`,
    );
  }
  const byKey = new Map<string, R>();
  for (const row of rows) {
    byKey.set(keyOf(row), row);
  }
  return planned.map((movement) => {
    const row = byKey.get(keyOf(movement));
    if (!row) {
      throw new Error(`attachLines: falta la fila ${keyOf(movement)}`);
    }
    byKey.delete(keyOf(movement));
    return movement.line === undefined
      ? { ...row }
      : { ...row, line: movement.line };
  });
}
