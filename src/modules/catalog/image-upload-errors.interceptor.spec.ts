import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  HttpException,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { firstValueFrom, of, throwError } from 'rxjs';
import type { AppConfig } from '../../config/app-config.js';
import { unsupportedImageType } from './catalog-errors.js';
import {
  ImageUploadErrorsInterceptor,
  SINGLE_IMAGE_MESSAGE,
} from './image-upload-errors.interceptor.js';

describe('ImageUploadErrorsInterceptor', () => {
  const config = {
    get: vi.fn().mockReturnValue(5 * 1024 * 1024),
  } as unknown as AppConfig;
  const interceptor = new ImageUploadErrorsInterceptor(config);
  const context = {} as ExecutionContext;

  const run = (error: unknown) => {
    const next: CallHandler = { handle: () => throwError(() => error) };
    return firstValueFrom(interceptor.intercept(context, next)).catch(
      (e: unknown) => e,
    );
  };

  it('deja pasar la respuesta sin errores', async () => {
    const next: CallHandler = { handle: () => of('ok') };
    await expect(
      firstValueFrom(interceptor.intercept(context, next)),
    ).resolves.toBe('ok');
  });

  it('413 de multer → image_too_large con el máximo de IMAGE_MAX_BYTES', async () => {
    const error = (await run(
      new PayloadTooLargeException('File too large'),
    )) as HttpException;
    expect(error).toBeInstanceOf(PayloadTooLargeException);
    expect(error.getStatus()).toBe(413);
    expect(error.getResponse()).toMatchObject({
      message: 'La imagen supera el máximo de 5 MB',
      errorCode: 'image_too_large',
    });
  });

  it.each([
    ['Unexpected file field', new BadRequestException('Unexpected file field')],
    ['Too many files', new BadRequestException('Too many files')],
    [
      'contenido no multipart',
      new UnsupportedMediaTypeException('Unsupported content type'),
    ],
  ])('400 de multer (%s) → validation_failed', async (_name, original) => {
    const error = (await run(original)) as HttpException;
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toEqual({
      message: [SINGLE_IMAGE_MESSAGE],
      errorCode: 'validation_failed',
    });
  });

  it('los errores con errorCode pasan igual', async () => {
    const own = unsupportedImageType();
    expect(await run(own)).toBe(own);
    const validation = new BadRequestException({
      message: ['id debe ser un UUID'],
      errorCode: 'validation_failed',
    });
    expect(await run(validation)).toBe(validation);
  });

  it('otros errores pasan igual', async () => {
    const notFound = new NotFoundException();
    expect(await run(notFound)).toBe(notFound);
    const plain = new Error('boom');
    expect(await run(plain)).toBe(plain);
  });
});
