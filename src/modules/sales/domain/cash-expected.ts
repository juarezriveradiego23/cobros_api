import { Prisma } from '../../../generated/prisma/client.js';

type Decimal = Prisma.Decimal;

/**
 * Efectivo esperado de una sesión (design §8.3): fondo inicial + Σ
 * `cash_movements` con signo (ventas y entradas > 0; cancelaciones y retiros
 * < 0). La consulta SQL del servicio calcula lo mismo.
 */
export function expectedCash(
  openingFloat: Decimal,
  amounts: readonly Decimal[],
): Decimal {
  return amounts.reduce((acc, amount) => acc.plus(amount), openingFloat);
}

/** Diferencia del cierre: contado − esperado (< 0 faltante, > 0 sobrante). */
export function cashDifference(counted: Decimal, expected: Decimal): Decimal {
  return counted.minus(expected);
}
