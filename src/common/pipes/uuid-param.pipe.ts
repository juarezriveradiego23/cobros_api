import { BadRequestException, Injectable, ParseUUIDPipe } from '@nestjs/common';

/**
 * `ParseUUIDPipe` con el formato de error de la API: 400 con
 * `errorCode: 'validation_failed'`, como el ValidationPipe global.
 * Uso: `@Param('id', UuidParamPipe) id: string`. Acepta UUID v7.
 */
@Injectable()
export class UuidParamPipe extends ParseUUIDPipe {
  constructor() {
    super({
      exceptionFactory: () =>
        new BadRequestException({
          message: ['id debe ser un UUID'],
          errorCode: 'validation_failed',
        }),
    });
  }
}
