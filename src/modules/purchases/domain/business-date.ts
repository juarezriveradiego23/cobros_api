/** Zona de la fecha de negocio (no hay zona por organización). */
export const BUSINESS_TIME_ZONE = 'America/Mexico_City';

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Fecha de negocio `YYYY-MM-DD` de un instante en `timeZone` (design de
 * compras §9). `en-CA` formatea como `YYYY-MM-DD`.
 */
export function businessDate(
  now: Date,
  timeZone: string = BUSINESS_TIME_ZONE,
): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** `ymd` + `days` días naturales (con `Date.UTC`: sin horario de verano). */
export function addDays(ymd: string, days: number): string {
  const match = YMD.exec(ymd);
  if (!match || !Number.isInteger(days)) {
    throw new Error(`addDays: fecha o días inválidos (${ymd}, ${days})`);
  }
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days),
  );
  return date.toISOString().slice(0, 10);
}

/**
 * Vencimiento de una recepción a crédito (RN-29): fecha de la factura o, si
 * no hay, fecha de la recepción, más los días de crédito. La misma regla la
 * comprueba `goods_receipts_terms_check`.
 */
export function dueDate(input: {
  invoiceDate: string | null;
  receivedOn: string;
  creditDays: number;
}): string {
  return addDays(input.invoiceDate ?? input.receivedOn, input.creditDays);
}
