import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { IsMoney } from '../../catalog/dto/money.validator.js';
import { trim, trimToNull } from '../../catalog/dto/common.dto.js';
import {
  INSTANT_PATTERN,
  IsInstant,
  PageQuery,
  queryBoolean,
} from '../../inventory/dto/stock.dto.js';
import { MAX_PAYMENTS } from '../domain/payment-rules.js';
import { QuoteDto } from './pos.dto.js';

export const PAYMENT_METHOD_CODES = ['cash', 'card', 'transfer'] as const;
export type PaymentMethodInput = (typeof PAYMENT_METHOD_CODES)[number];

const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

const CLIENT_CREATED_AT_MESSAGE =
  'clientCreatedAt debe ser un instante ISO 8601 con zona';

/** Usuario y PIN del supervisor (design §4.3); nunca entran al hash ni a los logs. */
export class SupervisorDto {
  @ApiProperty({ example: 'gerente' })
  @Transform(trimLower)
  @IsString({ message: 'supervisor.username debe ser texto' })
  @Matches(/^[a-z0-9._-]{3,32}$/, {
    message:
      'supervisor.username debe tener de 3 a 32 letras, números, puntos o guiones',
  })
  username: string;

  @ApiProperty({ example: '123456', description: '6 dígitos' })
  @IsString({ message: 'supervisor.pin debe ser texto' })
  @Matches(/^[0-9]{6}$/, {
    message: 'supervisor.pin debe tener exactamente 6 dígitos',
  })
  pin: string;
}

/**
 * Pago pedido. Las reglas que dependen de la forma (referencia prohibida u
 * obligatoria, Luhn, un solo efectivo) las revisa `validatePaymentShape`.
 */
export class SalePaymentDto {
  @ApiProperty({ enum: PAYMENT_METHOD_CODES })
  @IsIn(PAYMENT_METHOD_CODES, {
    message: 'method debe ser cash, card o transfer',
  })
  method: PaymentMethodInput;

  @ApiProperty({ example: '300.00', description: 'Lo que entrega el cliente' })
  @IsMoney()
  amount: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Autorización de la tarjeta o referencia de la transferencia',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'reference debe ser texto' })
  reference?: string | null;
}

/** `POST /sales` (design §5.4, §6.1). */
export class ConfirmSaleDto extends QuoteDto {
  @ApiProperty({ type: [SalePaymentDto] })
  @IsArray({ message: 'payments debe ser una lista' })
  @ArrayMinSize(1, { message: 'payments debe tener al menos un pago' })
  @ArrayMaxSize(MAX_PAYMENTS, {
    message: `payments admite como máximo ${MAX_PAYMENTS} pagos`,
  })
  @ValidateNested({ each: true })
  @Type(() => SalePaymentDto)
  payments: SalePaymentDto[];

  @ApiProperty({ example: '252.40', description: 'Total que mostró la app' })
  @IsMoney()
  expectedTotal: string;

  @ApiPropertyOptional({ type: SupervisorDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SupervisorDto)
  supervisor?: SupervisorDto;

  @ApiPropertyOptional({ example: '2026-12-28T19:00:53.584Z' })
  @IsOptional()
  @IsISO8601({ strict: true }, { message: CLIENT_CREATED_AT_MESSAGE })
  @Matches(INSTANT_PATTERN, { message: CLIENT_CREATED_AT_MESSAGE })
  clientCreatedAt?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'deviceId debe ser un UUID' })
  deviceId?: string;
}

/** `POST /sales/:id/cancel` (design §6.2). */
export class CancelSaleDto {
  @ApiProperty({ example: 'El cliente devolvió el producto' })
  @Transform(trim)
  @IsString({ message: 'reason debe ser texto' })
  @Length(1, 200, { message: 'reason debe tener de 1 a 200 caracteres' })
  reason: string;

  @ApiPropertyOptional({ type: SupervisorDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SupervisorDto)
  supervisor?: SupervisorDto;
}

export const SALE_STATUSES = ['completed', 'cancelled'] as const;

/** `GET /sales` (design §5.4.1). */
export class SalesQuery extends PageQuery {
  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'cashRegisterId debe ser un UUID' })
  cashRegisterId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'cashSessionId debe ser un UUID' })
  cashSessionId?: string;

  @ApiPropertyOptional({ enum: SALE_STATUSES })
  @IsOptional()
  @IsIn(SALE_STATUSES, { message: 'status debe ser completed o cancelled' })
  status?: 'completed' | 'cancelled';

  @ApiPropertyOptional({ enum: PAYMENT_METHOD_CODES })
  @IsOptional()
  @IsIn(PAYMENT_METHOD_CODES, {
    message: 'paymentMethod debe ser cash, card o transfer',
  })
  paymentMethod?: PaymentMethodInput;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'hasRejectedPayment debe ser true o false' })
  hasRejectedPayment?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'hasPendingTransfer debe ser true o false' })
  hasPendingTransfer?: boolean;

  @ApiPropertyOptional({ description: 'Prefijo, sin distinguir mayúsculas' })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'folio debe ser texto' })
  @Length(1, 40, { message: 'folio debe tener de 1 a 40 caracteres' })
  folio?: string;
}
