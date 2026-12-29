import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CATALOG_STATUSES,
  trim,
  trimToNull,
  trimUpperToNull,
  type CatalogStatus,
} from '../../catalog/dto/common.dto.js';
import { PageQuery } from '../../inventory/dto/stock.dto.js';

/** Contactos por proveedor (CHECK `supplier_contacts_check`: position 1..10). */
export const MAX_SUPPLIER_CONTACTS = 10;
/** Como `branches_phone_check` y `suppliers_phone_check`. */
export const PHONE_PATTERN = /^[0-9 +()-]{1,20}$/;
const PHONE_MESSAGE =
  'phone debe tener de 1 a 20 dígitos, espacios, +, paréntesis o guiones';

export class SupplierContactDto {
  @ApiProperty({ example: 'Jorge Ramírez' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 100, { message: 'name debe tener de 1 a 100 caracteres' })
  name: string;

  @ApiPropertyOptional({ nullable: true, example: 'Ventas' })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'jobTitle debe ser texto' })
  @Length(1, 60, { message: 'jobTitle debe tener hasta 60 caracteres' })
  jobTitle?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '55 8765 4321' })
  @IsOptional()
  @Transform(trimToNull)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsEmail({}, { message: 'email debe ser un correo válido' })
  @MaxLength(254, { message: 'email debe tener hasta 254 caracteres' })
  email?: string | null;
}

/**
 * Alta y edición completa de un proveedor (design de compras §5.1, §5.3).
 * `PUT` reemplaza todo: un opcional omitido queda `null`, `creditDays`
 * omitido 0 y `contacts` omitido sin contactos. `isActive` no está aquí.
 */
export class SupplierDto {
  @ApiProperty({ example: 'Distribuidora del Centro, S.A. de C.V.' })
  @Transform(trim)
  @IsString({ message: 'legalName debe ser texto' })
  @Length(1, 150, { message: 'legalName debe tener de 1 a 150 caracteres' })
  legalName: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'tradeName debe ser texto' })
  @Length(1, 100, { message: 'tradeName debe tener hasta 100 caracteres' })
  tradeName?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 'DCE010101AB1',
    description: '12 (moral) o 13 (física) caracteres; se guarda en mayúsculas',
  })
  @IsOptional()
  @Transform(trimUpperToNull)
  @IsString({ message: 'rfc debe ser texto' })
  rfc?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '5512345678' })
  @IsOptional()
  @Transform(trimToNull)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsEmail({}, { message: 'email debe ser un correo válido' })
  @MaxLength(254, { message: 'email debe tener hasta 254 caracteres' })
  email?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'address debe ser texto' })
  @Length(1, 300, { message: 'address debe tener hasta 300 caracteres' })
  address?: string | null;

  @ApiPropertyOptional({ default: 0, minimum: 0, maximum: 365 })
  @IsOptional()
  @IsInt({ message: 'creditDays debe ser un entero' })
  @Min(0, { message: 'creditDays debe ser 0 o mayor' })
  @Max(365, { message: 'creditDays debe ser 365 o menor' })
  creditDays?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'notes debe ser texto' })
  @Length(1, 1000, { message: 'notes debe tener hasta 1000 caracteres' })
  notes?: string | null;

  @ApiPropertyOptional({ type: [SupplierContactDto] })
  @IsOptional()
  @IsArray({ message: 'contacts debe ser una lista' })
  @ArrayMaxSize(MAX_SUPPLIER_CONTACTS, {
    message: `contacts admite como máximo ${MAX_SUPPLIER_CONTACTS} contactos`,
  })
  @ValidateNested({ each: true })
  @Type(() => SupplierContactDto)
  contacts?: SupplierContactDto[] | null;
}

/** `GET /suppliers`. */
export class SuppliersQuery extends PageQuery {
  @ApiPropertyOptional({
    description: 'Razón social, nombre comercial o RFC (sin acentos)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'search debe ser texto' })
  @Length(1, 100, { message: 'search debe tener de 1 a 100 caracteres' })
  search?: string;

  @ApiPropertyOptional({ enum: CATALOG_STATUSES, default: 'active' })
  @IsOptional()
  @IsIn(CATALOG_STATUSES, {
    message: 'status debe ser active, inactive o all',
  })
  status: CatalogStatus = 'active';
}
