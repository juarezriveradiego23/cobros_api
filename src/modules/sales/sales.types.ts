/**
 * Resultado de un comando comercial idempotente (design §7.1). `replayed`:
 * la clave ya se había usado con el mismo cuerpo; el controlador responde lo
 * mismo con la cabecera `Idempotent-Replayed: true`.
 */
export interface CommerceOutcome<T> {
  result: T;
  replayed: boolean;
}

/** Usuario en las respuestas de ventas y caja (cajero, quien cierra, supervisor). */
export interface UserRef {
  id: string;
  username: string;
}

/** Cajero con su nombre para mostrar (§5.5). */
export interface CashierRef extends UserRef {
  displayName: string;
}
