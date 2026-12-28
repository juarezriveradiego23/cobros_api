import {
  BadRequestException,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { Request } from 'express';

/**
 * Valor de la cabecera `Idempotency-Key` (design §8.2): un solo valor que sea
 * un UUID; se devuelve en minúsculas. Si no, 400 `validation_failed` con el
 * formato del ValidationPipe global.
 */
export function parseIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !isUUID(value, 'all')) {
    throw new BadRequestException({
      message: ['Idempotency-Key es obligatoria y debe ser un UUID'],
      errorCode: 'validation_failed',
    });
  }
  return value.toLowerCase();
}

/** Cabecera `Idempotency-Key` obligatoria de aplicar, enviar y recibir. */
export const IdempotencyKey = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string =>
    parseIdempotencyKey(
      context.switchToHttp().getRequest<Request>().headers['idempotency-key'],
    ),
);
