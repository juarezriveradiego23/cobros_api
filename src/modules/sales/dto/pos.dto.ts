import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsUUID,
  registerDecorator,
  ValidateNested,
  type ValidationOptions,
} from 'class-validator';
import { parseMoney } from '../../catalog/domain/money.js';
import { IsQuantity, idOf } from '../../inventory/dto/quantity.validator.js';
import { PageQuery, SearchField } from '../../inventory/dto/stock.dto.js';

/** Partidas por venta (design §5.4). */
export const MAX_SALE_ITEMS = 200;

export const DISCOUNT_TYPES = ['percent', 'amount'] as const;
export type DiscountTypeInput = (typeof DISCOUNT_TYPES)[number];

/**
 * Valor de un descuento: importe con `MONEY_PATTERN` mayor que 0 y, si el
 * descuento es en porcentaje, a lo sumo 100.
 */
function IsDiscountValue(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isDiscountValue',
      target: target.constructor,
      propertyName: propertyName as string,
      options,
      validator: {
        validate: (value: unknown, args) => {
          const parsed = parseMoney(value);
          if (parsed === undefined) {
            return false;
          }
          const type = (args?.object as { type?: unknown } | undefined)?.type;
          return type !== 'percent' || parsed.lessThanOrEqualTo(100);
        },
        defaultMessage: () =>
          'value debe ser un importe en texto mayor que 0 con hasta 2 decimales (a lo sumo 100 en porcentaje)',
      },
    });
  };
}

export class DiscountDto {
  @ApiProperty({ enum: DISCOUNT_TYPES })
  @IsIn(DISCOUNT_TYPES, { message: 'type debe ser percent o amount' })
  type: DiscountTypeInput;

  @ApiProperty({ example: '10', description: 'Porcentaje (≤ 100) o monto' })
  @IsDiscountValue()
  value: string;
}

export class SaleItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'variantId debe ser un UUID' })
  variantId: string;

  @ApiProperty({ example: '2', description: 'Texto, > 0' })
  @IsQuantity()
  quantity: string;

  @ApiPropertyOptional({ type: DiscountDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  discount?: DiscountDto;
}

/** Partidas y descuento global: lo común a cotizar y confirmar. */
export class QuoteDto {
  @ApiProperty({ type: [SaleItemDto] })
  @IsArray({ message: 'items debe ser una lista' })
  @ArrayMinSize(1, { message: 'items debe tener al menos una partida' })
  @ArrayMaxSize(MAX_SALE_ITEMS, {
    message: `items admite como máximo ${MAX_SALE_ITEMS} partidas`,
  })
  @ArrayUnique(idOf('variantId'), {
    message: 'Hay variantes repetidas en las partidas',
  })
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  items: SaleItemDto[];

  @ApiPropertyOptional({ type: DiscountDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  globalDiscount?: DiscountDto;
}

/** `GET /pos/variants` (design §15.1). */
export class PosVariantsQuery extends PageQuery {
  @SearchField()
  search?: string;
}
