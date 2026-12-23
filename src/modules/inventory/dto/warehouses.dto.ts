import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import {
  AtLeastOneOf,
  IsOptionalNotNull,
  trim,
} from '../../catalog/dto/common.dto.js';

const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

/** Alta de almacén (design §5.7, §9.3.1). `code` y `branchId` no se editan. */
export class CreateWarehouseDto {
  @ApiProperty({
    example: 'bodega',
    description: 'a-z 0-9 _ -, 1 a 16; no editable',
  })
  @Transform(trimLower)
  @IsString({ message: 'code debe ser texto' })
  @Matches(/^[a-z0-9_-]{1,16}$/, {
    message:
      'code debe tener de 1 a 16 letras, números, guiones o guiones bajos',
  })
  code: string;

  @ApiProperty({ example: 'Bodega' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 60, { message: 'name debe tener de 1 a 60 caracteres' })
  name: string;

  @ApiProperty({ format: 'uuid', description: 'Sucursal activa; no editable' })
  @IsUUID('all', { message: 'branchId debe ser un UUID' })
  branchId: string;

  @ApiPropertyOptional({
    description: 'Desmarca el predeterminado anterior de la sucursal',
  })
  @IsOptional()
  @IsBoolean({ message: 'isDefault debe ser booleano' })
  isDefault?: boolean;
}

/** Edición: `name` y/o `isDefault: true` (el predeterminado se cambia marcando otro). */
@AtLeastOneOf(['name', 'isDefault'])
export class UpdateWarehouseDto {
  @ApiPropertyOptional({ example: 'Bodega norte' })
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 60, { message: 'name debe tener de 1 a 60 caracteres' })
  name?: string;

  @ApiPropertyOptional({ enum: [true] })
  @IsOptional()
  @Equals(true, {
    message: 'Para cambiar el predeterminado marca otro almacén',
  })
  isDefault?: true;
}
