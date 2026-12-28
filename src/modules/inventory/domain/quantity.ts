import { Prisma } from '../../../generated/prisma/client.js';

type Decimal = Prisma.Decimal;

/**
 * Cantidad de entrada (design §5.1): texto sin signo, sin ceros a la
 * izquierda y hasta 7 dígitos enteros. Admite hasta 6 decimales en la
 * sintaxis para que `"1.2505"` llegue a la regla de precisión de la unidad
 * (400 `invalid_quantity_precision`) y no a `validation_failed`.
 */
export const QUANTITY_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,6})?$/;

/** Mayor cantidad admitida (columnas `Decimal(13, 3)` con CHECK ≤ 9999999.999). */
export const MAX_QUANTITY = new Prisma.Decimal('9999999.999');

/**
 * La cantidad como `Decimal` si `value` es un texto que cumple
 * `QUANTITY_PATTERN`, no pasa de `MAX_QUANTITY` y es mayor que 0 (o igual,
 * con `allowZero`); si no, `undefined`. Un número JSON (`5`) no se acepta.
 */
export function parseQuantity(
  value: unknown,
  options: { allowZero?: boolean } = {},
): Decimal | undefined {
  if (typeof value !== 'string' || !QUANTITY_PATTERN.test(value)) {
    return undefined;
  }
  const quantity = new Prisma.Decimal(value);
  if (quantity.greaterThan(MAX_QUANTITY)) {
    return undefined;
  }
  if (quantity.isZero() && !options.allowZero) {
    return undefined;
  }
  return quantity;
}

/**
 * ¿La cantidad cabe en la precisión de la unidad? Los ceros a la derecha no
 * cuentan: `"1.250"` tiene 2 decimales y `"5.0"` ninguno.
 */
export function fitsPrecision(quantity: Decimal, precision: number): boolean {
  return quantity.decimalPlaces() <= precision;
}

/**
 * Única conversión de una cantidad a texto de salida: la precisión de la
 * unidad, o más decimales si el valor guardado los tiene (no redondea:
 * `"1.5"` con precisión 0 sale `"1.5"`). `"1.25"` kg → `"1.250"`, `"5"` pza → `"5"`.
 */
export function formatQuantity(quantity: Decimal, precision: number): string {
  return quantity.toFixed(Math.max(precision, quantity.decimalPlaces()));
}
