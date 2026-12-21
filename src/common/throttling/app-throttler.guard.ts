import {
  HttpException,
  HttpStatus,
  Injectable,
  type ExecutionContext,
} from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import type { Response } from 'express';

/**
 * ThrottlerGuard con la respuesta de la API: 429 `too_many_requests` y la
 * cabecera estándar `Retry-After`. El paquete solo la pone sin sufijo para el
 * throttler `default`; los demás traen `Retry-After-auth`, etc.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const res = context.switchToHttp().getResponse<Response>();
    // Segundos enteros (el storage ya hace Math.ceil).
    res.setHeader('Retry-After', String(detail.timeToBlockExpire));
    this.logger.warn({
      msg: 'límite de peticiones excedido',
      limit: detail.limit,
      retryAfter: detail.timeToBlockExpire,
    });
    throw new HttpException(
      'Demasiados intentos, espera un momento',
      HttpStatus.TOO_MANY_REQUESTS,
      { errorCode: 'too_many_requests' },
    );
  }
}
