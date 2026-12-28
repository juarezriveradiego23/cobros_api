import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import { IsMoney } from '../../catalog/dto/money.validator.js';
import { trim } from '../../catalog/dto/common.dto.js';
import {
  IsInstant,
  PageQuery,
  queryBoolean,
} from '../../inventory/dto/stock.dto.js';

/** Fondo inicial y contado del cierre: como `MONEY_PATTERN`, pero admite 0. */
export const CASH_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;

const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

// Cajas (design §8.1).

export class CreateCashRegisterDto {
  @ApiProperty({ example: 'caja-1' })
  @Transform(trimLower)
  @IsString({ message: 'code debe ser texto' })
  @Matches(/^[a-z0-9_-]{1,16}$/, {
    message: 'code debe tener de 1 a 16 letras minúsculas, números, - o _',
  })
  code: string;

  @ApiProperty({ example: 'Caja 1' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 60, { message: 'name debe tener de 1 a 60 caracteres' })
  name: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'branchId debe ser un UUID' })
  branchId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Por defecto, el almacén predeterminado de la sucursal',
  })
  @IsOptional()
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId?: string;
}

/** `code` y `branchId` no se editan (los rechaza `forbidNonWhitelisted`). */
export class UpdateCashRegisterDto {
  @ApiPropertyOptional({ example: 'Caja 1' })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 60, { message: 'name debe tener de 1 a 60 caracteres' })
  name?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'warehouseId debe ser un UUID' })
  warehouseId?: string;
}

export class CashRegistersQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'branchId debe ser un UUID' })
  branchId?: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Exige cash_registers.manage',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean({ message: 'includeInactive debe ser true o false' })
  includeInactive: boolean = false;
}

// Sesiones (design §8.2).

export class OpenCashSessionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'cashRegisterId debe ser un UUID' })
  cashRegisterId: string;

  @ApiProperty({ example: '500.00', description: 'Texto, admite 0' })
  @IsString({ message: 'openingFloat debe ser texto' })
  @Matches(CASH_AMOUNT_PATTERN, {
    message:
      'openingFloat debe ser un importe con hasta 2 decimales, de 0 a 9,999,999.99 (texto, p. ej. "500.00")',
  })
  openingFloat: string;
}

export class CashMovementDto {
  @ApiProperty({ enum: ['in', 'out'] })
  @IsIn(['in', 'out'], { message: 'type debe ser in u out' })
  type: 'in' | 'out';

  @ApiProperty({ example: '200.00' })
  @IsMoney()
  amount: string;

  @ApiProperty({ example: 'Cambio para la caja' })
  @Transform(trim)
  @IsString({ message: 'reason debe ser texto' })
  @Length(1, 200, { message: 'reason debe tener de 1 a 200 caracteres' })
  reason: string;
}

export class CloseCashSessionDto {
  @ApiProperty({ example: '590.00', description: 'Texto, admite 0' })
  @IsString({ message: 'countedCash debe ser texto' })
  @Matches(CASH_AMOUNT_PATTERN, {
    message:
      'countedCash debe ser un importe con hasta 2 decimales, de 0 a 9,999,999.99 (texto, p. ej. "590.00")',
  })
  countedCash: string;

  /** R1: con `trim`; la cadena vacía no pasa `Length(1, 500)` (la app la omite). */
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'notes debe ser texto' })
  @Length(1, 500, { message: 'notes debe tener de 1 a 500 caracteres' })
  notes?: string;

  @ApiPropertyOptional({
    description: 'Obligatorio al cerrar la sesión de otro cajero',
  })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'reason debe ser texto' })
  @Length(1, 200, { message: 'reason debe tener de 1 a 200 caracteres' })
  reason?: string;
}

export const CASH_SESSION_STATUSES = ['open', 'closed'] as const;

/** `GET /cash-sessions` (design §8.5); fechas sobre `opened_at`. */
export class CashSessionsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: CASH_SESSION_STATUSES })
  @IsOptional()
  @IsIn(CASH_SESSION_STATUSES, { message: 'status debe ser open o closed' })
  status?: 'open' | 'closed';

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'cashRegisterId debe ser un UUID' })
  cashRegisterId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Sin reports.cash se ignora (solo las propias)',
  })
  @IsOptional()
  @IsUUID('all', { message: 'cashierId debe ser un UUID' })
  cashierId?: string;

  @IsInstant()
  from?: string;

  @IsInstant()
  to?: string;
}
