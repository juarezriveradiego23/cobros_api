import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString } from 'class-validator';
import {
  normalizeTicketFooter,
  normalizeTicketText,
} from '../domain/ticket-text.js';

/** Trim y cadena vacía → `null`; lo que no es texto pasa tal cual (lo rechaza `IsString`). */
const text = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeTicketText(value) : value;

/** Además `\r\n` → `\n`. */
const footer = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeTicketFooter(value) : value;

/**
 * `PUT /ticket-settings` (design §15.2). Un campo ausente no cambia; `null`
 * o la cadena vacía lo borran. Los límites (§2.2) los revisa el servicio con
 * `ticketTextProblem`.
 */
export class TicketSettingsDto {
  @ApiPropertyOptional({
    nullable: true,
    example: 'Abarrotes Demo',
    description: '1 a 80; sin él, el ticket usa el nombre de la organización',
  })
  @IsOptional()
  @Transform(text)
  @IsString({ message: 'tradeName debe ser texto' })
  tradeName?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '¡Gracias por su compra!',
    description: 'Hasta 300 caracteres y 5 renglones',
  })
  @IsOptional()
  @Transform(footer)
  @IsString({ message: 'footer debe ser texto' })
  footer?: string | null;
}

/** `PUT /ticket-settings/branches/:branchId`. */
export class BranchTicketSettingsDto {
  @ApiPropertyOptional({ nullable: true, description: 'Hasta 200 caracteres' })
  @IsOptional()
  @Transform(text)
  @IsString({ message: 'address debe ser texto' })
  address?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '55 1234 5678',
    description: '1 a 20 dígitos, espacios, +, paréntesis o guiones',
  })
  @IsOptional()
  @Transform(text)
  @IsString({ message: 'phone debe ser texto' })
  phone?: string | null;
}
