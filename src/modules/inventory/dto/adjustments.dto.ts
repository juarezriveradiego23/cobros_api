import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  ValidateNested,
} from 'class-validator';
import { trimToNull } from '../../catalog/dto/common.dto.js';
import {
  ADJUSTMENT_REASONS,
  type AdjustmentReason,
  type StockDirection,
} from '../domain/adjustment-rules.js';
import { IsQuantity, IsUnitCost, idOf } from './quantity.validator.js';
import { IsInstant, PageQuery } from './stock.dto.js';

/** Partidas por documento (design §5.5, §5.6). */
export const MAX_DOCUMENT_ITEMS = 200;

export const ADJUSTMENT_STATUSES = ['draft', 'applied', 'cancelled'] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];

const REASON_MESSAGE = `reason debe ser uno de: ${ADJUSTMENT_REASONS.join(', ')}`;

/**
 * Partida de un ajuste. Los campos obligatorios y prohibidos dependen del
 * motivo (design §5.5); los revisa el servicio con `adjustmentItemProblem`.
 */
export class AdjustmentItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'variantId debe ser un UUID' })
  variantId: string;

  @ApiPropertyOptional({ example: '2', description: 'Texto, > 0' })
  @IsOptional()
  @IsQuantity()
  quantity?: string | null;

  @ApiPropertyOptional({ enum: ['inbound', 'outbound'] })
  @IsOptional()
  @IsIn(['inbound', 'outbound'], {
    message: 'direction debe ser inbound u outbound',
  })
  direction?: StockDirection | null;

  @ApiPropertyOptional({ example: '8', description: 'Conteo físico, ≥ 0' })
  @IsOptional()
  @IsQuantity({ allowZero: true })
  countedQuantity?: string | null;

  @ApiPropertyOptional({
    example: '12.5000',
    description: 'Exige inventory.read_costs',
  })
  @IsOptional()
  @IsUnitCost()
  unitCost?: string | null;
}

/** Alta y edición (reemplaza todas las partidas) de un ajuste en borrador. */
export class AdjustmentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId: string;

  @ApiProperty({ enum: ADJUSTMENT_REASONS })
  @IsIn(ADJUSTMENT_REASONS, { message: REASON_MESSAGE })
  reason: AdjustmentReason;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'notes debe ser texto' })
  @Length(1, 500, { message: 'notes debe tener hasta 500 caracteres' })
  notes?: string | null;

  @ApiProperty({ type: [AdjustmentItemDto] })
  @IsArray({ message: 'items debe ser una lista' })
  @ArrayMinSize(1, { message: 'items debe tener al menos una partida' })
  @ArrayMaxSize(MAX_DOCUMENT_ITEMS, {
    message: `items admite como máximo ${MAX_DOCUMENT_ITEMS} partidas`,
  })
  @ArrayUnique(idOf('variantId'), {
    message: 'Hay variantes repetidas en las partidas',
  })
  @ValidateNested({ each: true })
  @Type(() => AdjustmentItemDto)
  items: AdjustmentItemDto[];
}

export class AdjustmentsQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId?: string;

  @ApiPropertyOptional({ enum: ADJUSTMENT_STATUSES })
  @IsOptional()
  @IsIn(ADJUSTMENT_STATUSES, {
    message: 'status debe ser draft, applied o cancelled',
  })
  status?: AdjustmentStatus;

  @ApiPropertyOptional({ enum: ADJUSTMENT_REASONS })
  @IsOptional()
  @IsIn(ADJUSTMENT_REASONS, { message: REASON_MESSAGE })
  reason?: AdjustmentReason;

  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;
}
