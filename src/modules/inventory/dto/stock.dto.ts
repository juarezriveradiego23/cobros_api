import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { validationFailed } from '../../catalog/catalog-errors.js';
import { trim } from '../../catalog/dto/common.dto.js';
import type { MovementType } from '../inventory.types.js';
import { IsQuantity } from './quantity.validator.js';

/**
 * Instante con hora y zona, a lo sumo 3 decimales de segundo (design §9.3.2).
 * `@IsISO8601({ strict: true })` solo también acepta `"2026-12-01"`.
 */
export const INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
export const INSTANT_MESSAGE =
  'from y to deben ser instantes ISO 8601 con zona';

/** `from`/`to` opcionales de los listados: fecha posible (`@IsISO8601`) con hora y zona (`@Matches`). */
export const IsInstant = () =>
  applyDecorators(
    ApiPropertyOptional({ example: '2026-12-01T06:00:00.000Z' }),
    IsOptional(),
    IsISO8601({ strict: true }, { message: INSTANT_MESSAGE }),
    Matches(INSTANT_PATTERN, { message: INSTANT_MESSAGE }),
  );

/** Filtro de Prisma para `from ≤ x ≤ to`; 400 `validation_failed` si `from > to`. */
export function instantRange(
  from: string | undefined,
  to: string | undefined,
): { gte?: Date; lte?: Date } | undefined {
  if (from === undefined && to === undefined) {
    return undefined;
  }
  const gte = from === undefined ? undefined : new Date(from);
  const lte = to === undefined ? undefined : new Date(to);
  if (gte && lte && gte > lte) {
    throw validationFailed('from debe ser anterior o igual a to');
  }
  return { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) };
}

/** Paginación de los listados del inventario, como `ListProductsQuery`. */
export class PageQuery {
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

/** Booleano de query: solo `"true"` y `"false"` (con `@Type(() => Boolean)`, `"false"` sería `true`). */
export const queryBoolean = ({ value }: { value: unknown }) =>
  value === 'true' ? true : value === 'false' ? false : value;

/** Lista de query separada por comas → arreglo (`"a,b"` → `["a", "b"]`). */
export const commaList = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')
    : value;

/** Búsqueda por nombre (sin acentos), SKU o código (prefijo), como `GET /products`. */
export const SearchField = () =>
  applyDecorators(
    ApiPropertyOptional({
      description: 'Nombre (sin acentos), SKU o código (prefijo)',
    }),
    IsOptional(),
    Transform(trim),
    IsString({ message: 'search debe ser texto' }),
    Length(1, 60, { message: 'search debe tener de 1 a 60 caracteres' }),
  );

/** `GET /inventory/stock` (design §9.3.2). */
export class StockQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId?: string;

  @SearchField()
  search?: string;

  @ApiPropertyOptional({
    description: 'true: solo disponible < mínimo (mínimo no nulo)',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'belowMinimum debe ser true o false' })
  belowMinimum?: boolean;

  @ApiPropertyOptional({ description: 'true: solo existencia distinta de 0' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'nonZero debe ser true o false' })
  nonZero?: boolean;
  @ApiPropertyOptional({ description: 'true: solo existencia negativa' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'negative debe ser true o false' })
  negative?: boolean;

  @ApiPropertyOptional({
    description: 'true: solo saldos con ventas pendientes de costo',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'costPending debe ser true o false' })
  costPending?: boolean;
}

/** `GET /inventory/warehouses/:warehouseId/variants` (buscador de los documentos). */
export class VariantOptionsQuery extends PageQuery {
  @SearchField()
  search?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'includeInactive debe ser true o false' })
  includeInactive: boolean = false;
}

export const MOVEMENT_TYPES = [
  'initial_stock',
  'adjustment_in',
  'adjustment_out',
  'transfer_out',
  'transfer_in',
  'sale',
  'sale_return',
  'purchase_receipt',
  'supplier_return',
  'sale_cancellation',
] as const satisfies readonly MovementType[];

/** Kardex de una variante en un almacén. */
export class KardexQuery extends PageQuery {
  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;

  @ApiPropertyOptional({
    description: `Separados por comas: ${MOVEMENT_TYPES.join(', ')}`,
    example: 'initial_stock,adjustment_in',
  })
  @IsOptional()
  @Transform(commaList)
  @IsArray({ message: 'types debe ser una lista separada por comas' })
  @IsIn(MOVEMENT_TYPES, {
    each: true,
    message: `types admite: ${MOVEMENT_TYPES.join(', ')}`,
  })
  types?: MovementType[];

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
  @IsOptional()
  @IsIn(['asc', 'desc'], { message: 'order debe ser asc o desc' })
  order: 'asc' | 'desc' = 'asc';
}

/** `PUT …/minimum`: `null` quita el mínimo (sin alerta). */
export class MinimumDto {
  @ApiProperty({ example: '5.000', nullable: true, type: String })
  @ValidateIf((_object, value) => value !== null)
  @IsQuantity({ allowZero: true })
  minimumQuantity: string | null;
}
