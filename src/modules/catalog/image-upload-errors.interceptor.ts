import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { catchError, type Observable, throwError } from 'rxjs';
import { AppConfig } from '../../config/app-config.js';
import {
  errorCodeOf,
  imageTooLarge,
  validationFailed,
} from './catalog-errors.js';

/** Mensaje de un multipart mal formado (design §6.7). */
export const SINGLE_IMAGE_MESSAGE = 'Envía una sola imagen en el campo "file"';

/**
 * Traduce los errores de multer/busboy al formato de la API. Va **antes** de
 * `FileInterceptor('file')` en `@UseInterceptors`: el error de multer sale por
 * el observable del interceptor siguiente.
 *
 * - `PayloadTooLargeException` → 413 `image_too_large`.
 * - `BadRequestException` o `UnsupportedMediaTypeException` sin `errorCode`
 *   (los de multer/busboy) → 400 `validation_failed`.
 * - Cualquier otro error pasa igual.
 */
@Injectable()
export class ImageUploadErrorsInterceptor implements NestInterceptor {
  constructor(private readonly config: AppConfig) {}

  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next
      .handle()
      .pipe(
        catchError((error: unknown) => throwError(() => this.translate(error))),
      );
  }

  private translate(error: unknown): unknown {
    if (error instanceof PayloadTooLargeException && !errorCodeOf(error)) {
      return imageTooLarge(this.config.get('IMAGE_MAX_BYTES'));
    }
    if (
      (error instanceof BadRequestException ||
        error instanceof UnsupportedMediaTypeException) &&
      !errorCodeOf(error)
    ) {
      return validationFailed(SINGLE_IMAGE_MESSAGE);
    }
    return error;
  }
}
