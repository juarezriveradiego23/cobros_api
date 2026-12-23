import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type { TaxProfile } from '../../../generated/prisma/client.js';
import {
  MAX_ATTRIBUTES,
  MAX_BARCODES,
  MAX_VARIANTS,
} from '../domain/limits.js';
import { TAX_PROFILES } from '../domain/tax.js';
import {
  AtLeastOneOf,
  AttributeDto,
  BarcodeCountLimit,
  CATALOG_STATUSES,
  IsOptionalNotNull,
  trim,
  trimEach,
  trimToNull,
  trimUpperToNull,
  UniqueAttributeNames,
  UniqueVariantKeys,
  type CatalogStatus,
} from './common.dto.js';
import { IsMoney } from './money.validator.js';

export const SKU_PATTERN = /^[A-Za-z0-9._-]{1,40}$/;
export const SKU_MESSAGE =
  'sku debe tener de 1 a 40 letras, números, puntos, guiones o guiones bajos';
export const BARCODE_PATTERN = /^[A-Za-z0-9.-]{4,32}$/;
export const BARCODE_MESSAGE =
  'cada código de barras debe tener de 4 a 32 letras, números, puntos o guiones';
const SAT_PRODUCT_KEY_MESSAGE =
  'satProductKey debe tener exactamente 8 dígitos';
const SAT_UNIT_KEY_MESSAGE =
  'satUnitKey debe tener de 1 a 3 letras mayúsculas o números';
const TAX_PROFILE_MESSAGE = 'taxProfile debe ser IVA_16, IVA_8, IVA_0 o EXENTO';

export class ListProductsQuery {
  @ApiPropertyOptional({
    description: 'Nombre (sin acentos), SKU o código (exacto o prefijo)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'search debe ser texto' })
  @Length(1, 60, { message: 'search debe tener de 1 a 60 caracteres' })
  search?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Incluye las subcategorías',
  })
  @IsOptional()
  @IsUUID('all', { message: 'categoryId debe ser un UUID' })
  categoryId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'brandId debe ser un UUID' })
  brandId?: string;

  @ApiPropertyOptional({ enum: CATALOG_STATUSES, default: 'active' })
  @IsOptional()
  @IsIn(CATALOG_STATUSES, {
    message: 'status debe ser active, inactive o all',
  })
  status: CatalogStatus = 'active';

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'page debe ser un entero' })
  @Min(1, { message: 'page debe ser 1 o mayor' })
  page: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'pageSize debe ser un entero' })
  @Min(1, { message: 'pageSize debe ser 1 o mayor' })
  @Max(100, { message: 'pageSize debe ser 100 o menor' })
  pageSize: number = 20;
}

export class CreateVariantDto {
  @ApiPropertyOptional({
    example: 'Rojo / M',
    description:
      'Por defecto: atributos unidos con " / ", "Única" o "Variante N"',
  })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 80, { message: 'name debe tener de 1 a 80 caracteres' })
  name?: string;

  @ApiPropertyOptional({
    example: 'CAM-ROJ-M',
    description: 'Por defecto SKU-000001, …',
  })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'sku debe ser texto' })
  @Matches(SKU_PATTERN, { message: SKU_MESSAGE })
  sku?: string;

  @ApiPropertyOptional({ type: [AttributeDto] })
  @IsOptional()
  @IsArray({ message: 'attributes debe ser una lista' })
  @ArrayMaxSize(MAX_ATTRIBUTES, {
    message: `attributes admite como máximo ${MAX_ATTRIBUTES} atributos`,
  })
  @ValidateNested({ each: true })
  @Type(() => AttributeDto)
  @UniqueAttributeNames()
  attributes?: AttributeDto[];

  @ApiPropertyOptional({
    example: '99.90',
    description: 'IVA incluido; exige prices.update',
  })
  @IsOptional()
  @IsMoney()
  price?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'El primero queda principal',
  })
  @IsOptional()
  @Transform(trimEach)
  @IsArray({ message: 'barcodes debe ser una lista' })
  @ArrayMaxSize(MAX_BARCODES, {
    message: `barcodes admite como máximo ${MAX_BARCODES} códigos`,
  })
  @ArrayUnique({ message: 'barcodes no debe repetir códigos' })
  @IsString({ each: true, message: 'cada código de barras debe ser texto' })
  @Matches(BARCODE_PATTERN, { each: true, message: BARCODE_MESSAGE })
  barcodes?: string[];

  @ApiPropertyOptional({
    description: 'Genera un código interno EAN-13 en la misma transacción',
  })
  @IsOptional()
  @IsBoolean({ message: 'generateBarcode debe ser booleano' })
  @BarcodeCountLimit()
  generateBarcode?: boolean;
}

/** Campos del producto comunes al alta y la edición. */
const PRODUCT_FIELDS = [
  'name',
  'description',
  'categoryId',
  'brandId',
  'unitId',
  'taxProfile',
  'satProductKey',
  'satUnitKey',
] as const;

export class CreateProductDto {
  @ApiProperty({ example: 'Refresco de cola 600 ml' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 120, { message: 'name debe tener de 1 a 120 caracteres' })
  name: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'description debe ser texto' })
  @Length(1, 1000, { message: 'description debe tener hasta 1000 caracteres' })
  description?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all', { message: 'categoryId debe ser un UUID' })
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all', { message: 'brandId debe ser un UUID' })
  brandId?: string | null;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'unitId debe ser un UUID' })
  unitId: string;

  @ApiPropertyOptional({
    enum: TAX_PROFILES,
    default: 'IVA_16',
    description: 'Exige prices.update',
  })
  @IsOptional()
  @IsIn(TAX_PROFILES, { message: TAX_PROFILE_MESSAGE })
  taxProfile?: TaxProfile;

  @ApiPropertyOptional({ example: '50202301', nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'satProductKey debe ser texto' })
  @Matches(/^[0-9]{8}$/, { message: SAT_PRODUCT_KEY_MESSAGE })
  satProductKey?: string | null;

  @ApiPropertyOptional({ example: 'H87', nullable: true })
  @IsOptional()
  @Transform(trimUpperToNull)
  @IsString({ message: 'satUnitKey debe ser texto' })
  @Matches(/^[A-Z0-9]{1,3}$/, { message: SAT_UNIT_KEY_MESSAGE })
  satUnitKey?: string | null;

  @ApiPropertyOptional({
    type: [CreateVariantDto],
    description: 'Sin variantes se crea una "Única"',
  })
  @IsOptional()
  @IsArray({ message: 'variants debe ser una lista' })
  @ArrayMinSize(1, { message: 'variants debe tener al menos una variante' })
  @ArrayMaxSize(MAX_VARIANTS, {
    message: `variants admite como máximo ${MAX_VARIANTS} variantes`,
  })
  @ValidateNested({ each: true })
  @Type(() => CreateVariantDto)
  @UniqueVariantKeys()
  variants?: CreateVariantDto[];
}

/**
 * Edición: al menos un campo. `description`, `categoryId`, `brandId` y las
 * claves SAT aceptan `null` para quitar; `name`, `unitId` y `taxProfile` no.
 */
@AtLeastOneOf(PRODUCT_FIELDS)
export class UpdateProductDto {
  @ApiPropertyOptional({ example: 'Refresco de cola 600 ml' })
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 120, { message: 'name debe tener de 1 a 120 caracteres' })
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'description debe ser texto' })
  @Length(1, 1000, { message: 'description debe tener hasta 1000 caracteres' })
  description?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all', { message: 'categoryId debe ser un UUID' })
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all', { message: 'brandId debe ser un UUID' })
  brandId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptionalNotNull()
  @IsUUID('all', { message: 'unitId debe ser un UUID' })
  unitId?: string;

  @ApiPropertyOptional({
    enum: TAX_PROFILES,
    description: 'Exige prices.update aunque sea igual al actual',
  })
  @IsOptionalNotNull()
  @IsIn(TAX_PROFILES, { message: TAX_PROFILE_MESSAGE })
  taxProfile?: TaxProfile;

  @ApiPropertyOptional({ example: '50202301', nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'satProductKey debe ser texto' })
  @Matches(/^[0-9]{8}$/, { message: SAT_PRODUCT_KEY_MESSAGE })
  satProductKey?: string | null;

  @ApiPropertyOptional({ example: 'H87', nullable: true })
  @IsOptional()
  @Transform(trimUpperToNull)
  @IsString({ message: 'satUnitKey debe ser texto' })
  @Matches(/^[A-Z0-9]{1,3}$/, { message: SAT_UNIT_KEY_MESSAGE })
  satUnitKey?: string | null;
}
