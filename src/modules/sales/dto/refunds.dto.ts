import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Length,
  ValidateIf,
} from 'class-validator';
import { trim } from '../../catalog/dto/common.dto.js';
import { IsInstant, PageQuery } from '../../inventory/dto/stock.dto.js';

export const REFUND_STATUSES = ['pending', 'completed', 'rejected'] as const;
export const REFUND_METHODS = ['transfer', 'cash'] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];

/** `GET /refunds`; fechas sobre `refunds.created_at`. */
export class RefundsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: REFUND_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(REFUND_STATUSES, {
    message: 'status debe ser pending, completed o rejected',
  })
  status: (typeof REFUND_STATUSES)[number] = 'pending';

  @ApiPropertyOptional({
    enum: REFUND_METHODS,
    description: 'Forma del pago original',
  })
  @IsOptional()
  @IsIn(REFUND_METHODS, { message: 'method debe ser cash o transfer' })
  method?: RefundMethod;

  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;
}

/**
 * `POST /refunds/:id/complete`: cómo se devolvió. Con `transfer` la
 * referencia (clave de rastreo) es obligatoria; con `cash`, opcional.
 */
export class CompleteRefundDto {
  @ApiProperty({ enum: REFUND_METHODS })
  @IsIn(REFUND_METHODS, { message: 'method debe ser transfer o cash' })
  method: RefundMethod;

  @ApiPropertyOptional({ example: 'SPEI 0042', maxLength: 64 })
  @ValidateIf(
    (o: CompleteRefundDto) =>
      o.method === 'transfer' ||
      (o.reference !== undefined && o.reference !== null),
  )
  @Transform(trim)
  @IsString({ message: 'reference debe ser texto' })
  @Length(1, 64, { message: 'reference debe tener de 1 a 64 caracteres' })
  reference?: string | null;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'notes debe ser texto' })
  @Length(1, 500, { message: 'notes debe tener de 1 a 500 caracteres' })
  notes?: string | null;
}

/** `POST /refunds/:id/reject`: el reembolso no procede, con motivo. */
export class RejectRefundDto {
  @ApiProperty({ example: 'El cliente aceptó un cambio de producto' })
  @Transform(trim)
  @IsString({ message: 'reason debe ser texto' })
  @Length(1, 200, { message: 'reason debe tener de 1 a 200 caracteres' })
  reason: string;
}
