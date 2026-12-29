import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { trim } from '../../catalog/dto/common.dto.js';
import { IsInstant, PageQuery } from '../../inventory/dto/stock.dto.js';

/** `POST /payments/:id/reject`: motivo obligatorio (design §6.3). */
export class RejectPaymentDto {
  @ApiProperty({ example: 'No llegó el depósito' })
  @Transform(trim)
  @IsString({ message: 'reason debe ser texto' })
  @Length(1, 200, { message: 'reason debe tener de 1 a 200 caracteres' })
  reason: string;
}

/** `GET /payments/pending-transfers` (design §5.4.1); fechas sobre `payments.created_at`. */
export class PendingTransfersQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'branchId debe ser un UUID' })
  branchId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'cashRegisterId debe ser un UUID' })
  cashRegisterId?: string;

  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;
}
