import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsISO8601,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { validationFailed } from '../../catalog/catalog-errors.js';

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
