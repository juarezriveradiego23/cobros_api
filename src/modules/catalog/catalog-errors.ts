import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { MAX_BARCODES, MAX_VARIANTS } from './domain/limits.js';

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

/** 400 con el formato del ValidationPipe global. */
export const validationFailed = (message: string) =>
  new BadRequestException({
    message: [message],
    errorCode: 'validation_failed',
  });
