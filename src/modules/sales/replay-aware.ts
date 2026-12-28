import type { Response } from 'express';
import type { CommerceOutcome } from './sales.types.js';

/**
 * Cuerpo de un comando idempotente; en una repetición agrega la cabecera
 * `Idempotent-Replayed: true` (design §7.1), como el inventario. El
 * controlador recibe `res` con `@Res({ passthrough: true })`.
 */
export function replayAware<T>(res: Response, outcome: CommerceOutcome<T>): T {
  if (outcome.replayed) {
    res.setHeader('Idempotent-Replayed', 'true');
  }
  return outcome.result;
}
