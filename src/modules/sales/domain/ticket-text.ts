/** Límites de los datos del ticket (design §2.2; mismas reglas que las CHECK). */
export const TRADE_NAME_MAX_LENGTH = 80;
export const TICKET_FOOTER_MAX_LENGTH = 300;
export const TICKET_FOOTER_MAX_LINES = 5;
export const BRANCH_ADDRESS_MAX_LENGTH = 200;
export const BRANCH_PHONE_PATTERN = /^[0-9 +()-]{1,20}$/;

export type TicketTextField = 'tradeName' | 'footer' | 'address' | 'phone';

/** Largo en caracteres (puntos de código), como `char_length` de PostgreSQL. */
const length = (value: string) => Array.from(value).length;

/** Texto del ticket: trim; cadena vacía → `null`. */
export function normalizeTicketText(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Pie del ticket: `\r\n` → `\n`, trim y cadena vacía → `null`. */
export function normalizeTicketFooter(
  value: string | null | undefined,
): string | null {
  return normalizeTicketText(value?.replace(/\r\n/g, '\n'));
}

/**
 * Mensaje de error de un dato del ticket ya normalizado, o `null` si es
 * válido. `null` (sin dato) siempre es válido.
 */
export function ticketTextProblem(
  field: TicketTextField,
  value: string | null,
): string | null {
  if (value === null) {
    return null;
  }
  switch (field) {
    case 'tradeName':
      return length(value) <= TRADE_NAME_MAX_LENGTH
        ? null
        : `El nombre comercial admite a lo sumo ${TRADE_NAME_MAX_LENGTH} caracteres`;
    case 'footer':
      if (length(value) > TICKET_FOOTER_MAX_LENGTH) {
        return `El pie del ticket admite a lo sumo ${TICKET_FOOTER_MAX_LENGTH} caracteres`;
      }
      return value.split('\n').length <= TICKET_FOOTER_MAX_LINES
        ? null
        : `El pie del ticket admite a lo sumo ${TICKET_FOOTER_MAX_LINES} renglones`;
    case 'address':
      return length(value) <= BRANCH_ADDRESS_MAX_LENGTH
        ? null
        : `La dirección admite a lo sumo ${BRANCH_ADDRESS_MAX_LENGTH} caracteres`;
    case 'phone':
      return BRANCH_PHONE_PATTERN.test(value)
        ? null
        : 'El teléfono admite de 1 a 20 dígitos, espacios, +, paréntesis y guiones';
  }
}
