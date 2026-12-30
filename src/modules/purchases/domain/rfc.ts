/**
 * RFC del proveedor (RN-36): persona moral 12 caracteres, persona física 13.
 * Misma expresión que la CHECK `suppliers_rfc_check`; la fecha `AAMMDD` la
 * revisa solo la API. No se verifica la homoclave contra el SAT.
 */
export const RFC_PATTERN = /^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{2}[0-9A]$/u;

export const RFC_FORMAT_MESSAGE =
  'El RFC debe tener 12 caracteres (persona moral) o 13 (persona física) con el formato del SAT';
export const RFC_DATE_MESSAGE =
  'La fecha del RFC (AAMMDD) no es una fecha válida';

/** Recorta y pasa a mayúsculas (la ñ queda Ñ). */
export function normalizeRfc(value: string): string {
  return value.trim().toUpperCase();
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Mensaje del problema de un RFC ya normalizado, o `null` si es válido.
 * El 29 de febrero solo vale con `AA % 4 = 0` (año de 2 dígitos).
 */
export function rfcProblem(rfc: string): string | null {
  if (!RFC_PATTERN.test(rfc)) {
    return RFC_FORMAT_MESSAGE;
  }
  // Las letras son 3 o 4; luego vienen AAMMDD y los 3 de la homoclave. Ñ es
  // una sola unidad UTF-16, así que `length` cuenta caracteres.
  const date = rfc.slice(rfc.length - 9, rfc.length - 3);
  const year = Number(date.slice(0, 2));
  const month = Number(date.slice(2, 4));
  const day = Number(date.slice(4, 6));
  if (month < 1 || month > 12) {
    return RFC_DATE_MESSAGE;
  }
  const maxDay = month === 2 && year % 4 === 0 ? 29 : DAYS_IN_MONTH[month - 1];
  return day >= 1 && day <= maxDay ? null : RFC_DATE_MESSAGE;
}
