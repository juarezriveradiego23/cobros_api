import type { Response } from 'express';

/** Resultado de un comando idempotente: lo que se responde y si fue repetición. */
export interface Replayable<R> {
  result: R;
  replayed: boolean;
}

/**
 * `Idempotent-Replayed: true` solo en la repetición; el cuerpo nunca lleva
 * `replayed`. No cambia el código de estado: lo fija el decorador de la ruta.
 */
export function respond<R>(
  res: Response,
  { result, replayed }: Replayable<R>,
): R {
  if (replayed) {
    res.setHeader('Idempotent-Replayed', 'true');
  }
  return result;
}
