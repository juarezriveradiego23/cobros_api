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
import { MAX_DOCUMENT_ITEMS } from './adjustments.dto.js';
import { IsQuantity, idOf } from './quantity.validator.js';
import { IsInstant, PageQuery } from './stock.dto.js';

export const TRANSFER_STATUSES = [
  'draft',
  'sent',
  'received',
  'cancelled',
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

const ITEMS_MESSAGES = {
  array: { message: 'items debe ser una lista' },
  min: { message: 'items debe tener al menos una partida' },
  max: {
    message: `items admite como máximo ${MAX_DOCUMENT_ITEMS} partidas`,
  },
} as const;

export class TransferItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'variantId debe ser un UUID' })
  variantId: string;

  @ApiProperty({ example: '4', description: 'Cantidad enviada, > 0' })
  @IsQuantity()
  quantity: string;
}

/**
 * Alta y edición de una transferencia en borrador. Origen ≠ destino lo
 * revisa el servicio comparando en minúsculas (NIT N1).
 */
export class TransferDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'sourceWarehouseId debe ser un UUID' })
  sourceWarehouseId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'destinationWarehouseId debe ser un UUID' })
  destinationWarehouseId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'notes debe ser texto' })
  @Length(1, 500, { message: 'notes debe tener hasta 500 caracteres' })
  notes?: string | null;

  @ApiProperty({ type: [TransferItemDto] })
  @IsArray(ITEMS_MESSAGES.array)
  @ArrayMinSize(1, ITEMS_MESSAGES.min)
  @ArrayMaxSize(MAX_DOCUMENT_ITEMS, ITEMS_MESSAGES.max)
  @ArrayUnique(idOf('variantId'), {
    message: 'Hay variantes repetidas en las partidas',
  })
  @ValidateNested({ each: true })
  @Type(() => TransferItemDto)
  items: TransferItemDto[];
}

export class ReceiveItemDto {
  @ApiProperty({ format: 'uuid', description: 'Id de la partida' })
  @IsUUID('all', { message: 'itemId debe ser un UUID' })
  itemId: string;

  @ApiProperty({ example: '3', description: '0 ≤ recibida ≤ enviada' })
  @IsQuantity({ allowZero: true })
  receivedQuantity: string;
}

/** Recepción: todas las partidas de la transferencia, una vez cada una. */
export class ReceiveTransferDto {
  @ApiProperty({ type: [ReceiveItemDto] })
  @IsArray(ITEMS_MESSAGES.array)
  @ArrayMinSize(1, ITEMS_MESSAGES.min)
  @ArrayMaxSize(MAX_DOCUMENT_ITEMS, ITEMS_MESSAGES.max)
  @ArrayUnique(idOf('itemId'), { message: 'Hay partidas repetidas' })
  @ValidateNested({ each: true })
  @Type(() => ReceiveItemDto)
  items: ReceiveItemDto[];
}

export class TransfersQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'sourceWarehouseId debe ser un UUID' })
  sourceWarehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'destinationWarehouseId debe ser un UUID' })
  destinationWarehouseId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Origen o destino' })
  @IsOptional()
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId?: string;

  @ApiPropertyOptional({ enum: TRANSFER_STATUSES })
  @IsOptional()
  @IsIn(TRANSFER_STATUSES, {
    message: 'status debe ser draft, sent, received o cancelled',
  })
  status?: TransferStatus;

  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;
}
