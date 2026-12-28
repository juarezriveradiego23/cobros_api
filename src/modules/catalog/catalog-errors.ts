import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { MAX_BARCODES, MAX_IMAGES, MAX_VARIANTS } from './domain/limits.js';

/** Errores del catálogo con su `errorCode` (design §6.5). */

export const productNotFound = () =>
  new NotFoundException('El producto no existe', {
    errorCode: 'product_not_found',
  });

export const variantNotFound = () =>
  new NotFoundException('La variante no existe', {
    errorCode: 'variant_not_found',
  });

export const categoryNotFound = () =>
  new NotFoundException('La categoría no existe', {
    errorCode: 'category_not_found',
  });

export const brandNotFound = () =>
  new NotFoundException('La marca no existe', {
    errorCode: 'brand_not_found',
  });

export const unitNotFound = () =>
  new NotFoundException('La unidad no existe', {
    errorCode: 'unit_not_found',
  });

/** Búsqueda del POS sin resultado activo. */
export const barcodeLookupNotFound = () =>
  new NotFoundException('No hay un producto activo con ese código', {
    errorCode: 'barcode_not_found',
  });

/** `:barcodeId` que no es de la variante. */
export const barcodeNotFound = () =>
  new NotFoundException('El código no existe', {
    errorCode: 'barcode_not_found',
  });

export const invalidCategory = () =>
  new BadRequestException('La categoría no existe o está inactiva', {
    errorCode: 'invalid_category',
  });

export const invalidBrand = () =>
  new BadRequestException('La marca no existe o está inactiva', {
    errorCode: 'invalid_brand',
  });

export const invalidUnit = () =>
  new BadRequestException('La unidad no existe o está inactiva', {
    errorCode: 'invalid_unit',
  });

export const invalidCategoryParent = (reason: string) =>
  new BadRequestException(`La categoría padre no es válida: ${reason}`, {
    errorCode: 'invalid_category_parent',
  });

export const lastActiveVariant = () =>
  new ConflictException(
    'El producto debe conservar al menos una variante activa',
    { errorCode: 'last_active_variant' },
  );

export const tooManyVariants = () =>
  new ConflictException(`Un producto admite hasta ${MAX_VARIANTS} variantes`, {
    errorCode: 'too_many_variants',
  });

export const tooManyBarcodes = () =>
  new ConflictException(
    `Una variante admite hasta ${MAX_BARCODES} códigos de barras`,
    { errorCode: 'too_many_barcodes' },
  );

export const barcodeSequenceExhausted = () =>
  new ConflictException('Se agotaron los códigos internos de la organización', {
    errorCode: 'barcode_sequence_exhausted',
  });

export const imageNotFound = () =>
  new NotFoundException('La imagen no existe', {
    errorCode: 'image_not_found',
  });

export const tooManyImages = () =>
  new ConflictException(`Un producto admite hasta ${MAX_IMAGES} imágenes`, {
    errorCode: 'too_many_images',
  });

export const unsupportedImageType = () =>
  new UnsupportedMediaTypeException(
    'Solo se aceptan imágenes JPEG, PNG o WebP',
    { errorCode: 'unsupported_image_type' },
  );

/** 413 con el máximo en MB (sale de `IMAGE_MAX_BYTES`). */
export const imageTooLarge = (maxBytes: number) => {
  const mb = maxBytes / (1024 * 1024);
  const shown = Number.isInteger(mb) ? String(mb) : mb.toFixed(1);
  return new PayloadTooLargeException(
    `La imagen supera el máximo de ${shown} MB`,
    { errorCode: 'image_too_large' },
  );
};

export const storageUnavailable = (): HttpException =>
  new ServiceUnavailableException(
    'El almacenamiento de imágenes no está disponible; intenta más tarde',
    { errorCode: 'storage_unavailable' },
  );

/** Cambio de unidad de un producto con movimientos de inventario (design §5.9 del inventario). */
export const unitChangeBlocked = () =>
  new ConflictException(
    'No se puede cambiar la unidad: el producto ya tiene movimientos de inventario',
    { errorCode: 'unit_change_blocked' },
  );

/** Bajar la precisión de una unidad usada en movimientos de inventario. */
export const unitInUse = () =>
  new ConflictException(
    'No se puede reducir la precisión: hay productos con esta unidad que ya tienen movimientos de inventario',
    { errorCode: 'unit_in_use' },
  );

/** `errorCode` de un `HttpException`, si lo trae (propiedad o cuerpo). */
export function errorCodeOf(error: HttpException): string | undefined {
  if (error.errorCode) {
    return error.errorCode;
  }
  const body = error.getResponse();
  if (body && typeof body === 'object' && 'errorCode' in body) {
    const code = (body as { errorCode?: unknown }).errorCode;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/** 400 con el formato del ValidationPipe global. */
export const validationFailed = (message: string) =>
  new BadRequestException({
    message: [message],
    errorCode: 'validation_failed',
  });
