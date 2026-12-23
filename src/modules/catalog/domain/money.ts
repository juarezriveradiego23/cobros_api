import { Prisma } from '../../../generated/prisma/client.js';

type Decimal = Prisma.Decimal;

/**
 * Importe de entrada: texto con 0, 1 o 2 decimales, sin ceros a la izquierda
 * y hasta 7 dígitos enteros (≤ 9 999 999.99). Además debe ser > 0.
 */
export const MONEY_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;

/**
 * El importe como `Decimal` si `value` es un texto que cumple
 * `MONEY_PATTERN` y es mayor que 0; si no, `undefined`. Un número JSON
 * (`99.9`) no se acepta: los importes viajan como texto.
 */
export function parseMoney(value: unknown): Decimal | undefined {
  if (typeof value !== 'string' || !MONEY_PATTERN.test(value)) {
    return undefined;
  }
  const amount = new Prisma.Decimal(value);
  return amount.greaterThan(0) ? amount : undefined;
}

/** Importe de salida: siempre 2 decimales (`"99.90"`). */
export function formatMoney(amount: Decimal): string {
  return amount.toFixed(2);
}
