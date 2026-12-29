/**
 * Referencia de pago enmascarada para auditoría, logs y ticket (design §9.3):
 * hasta 4 caracteres sin cambio; si no, `•••` y los últimos 4.
 */
export function maskReference(reference: string): string {
  return reference.length <= 4 ? reference : `•••${reference.slice(-4)}`;
}
