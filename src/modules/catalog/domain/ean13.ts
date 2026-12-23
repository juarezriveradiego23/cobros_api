/** Mayor `n` de la secuencia `internal_barcode` (10 dígitos). */
export const INTERNAL_BARCODE_MAX = 9_999_999_999n;

/**
 * Dígito verificador EAN-13 de los primeros 12 dígitos: pesos 1, 3, 1, 3…
 * desde la izquierda; `(10 - suma % 10) % 10`.
 */
export function ean13CheckDigit(first12: string): number {
  if (!/^[0-9]{12}$/.test(first12)) {
    throw new RangeError('ean13CheckDigit espera exactamente 12 dígitos');
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Código interno EAN-13 de uso en tienda: `'20'` + `n` con 10 dígitos +
 * verificador. `n` debe estar en [1, 9 999 999 999].
 */
export function internalBarcode(n: bigint): string {
  if (n < 1n || n > INTERNAL_BARCODE_MAX) {
    throw new RangeError(
      `internalBarcode: n fuera de rango [1, ${INTERNAL_BARCODE_MAX}]`,
    );
  }
  const first12 = `20${n.toString().padStart(10, '0')}`;
  return `${first12}${ean13CheckDigit(first12)}`;
}
