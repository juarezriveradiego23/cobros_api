import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { MAX_ATTRIBUTES } from '../domain/limits.js';
import {
  AtLeastOneOf,
  AttributeDto,
  IsOptionalNotNull,
  trim,
  UniqueAttributeNames,
} from './common.dto.js';
import { IsMoney } from './money.validator.js';
import {
  BARCODE_PATTERN,
  SKU_MESSAGE,
  SKU_PATTERN,
} from './products.dto.js';

/** Edición de una variante; ningún campo acepta `null`. */
@AtLeastOneOf(['name', 'sku', 'attributes'])
export class UpdateVariantDto {
  @ApiPropertyOptional({ example: 'Rojo / M' })
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 80, { message: 'name debe tener de 1 a 80 caracteres' })
  name?: string;

  @ApiPropertyOptional({ example: 'CAM-ROJ-M' })
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString({ message: 'sku debe ser texto' })
  @Matches(SKU_PATTERN, { message: SKU_MESSAGE })
  sku?: string;

  @ApiPropertyOptional({
    type: [AttributeDto],
    description: 'Reemplaza el arreglo completo; [] quita todos',
  })
  @IsOptionalNotNull()
  @IsArray({ message: 'attributes debe ser una lista' })
  @ArrayMaxSize(MAX_ATTRIBUTES, {
    message: `attributes admite como máximo ${MAX_ATTRIBUTES} atributos`,
  })
  @ValidateNested({ each: true })
  @Type(() => AttributeDto)
  @UniqueAttributeNames()
  attributes?: AttributeDto[];
}

export class SetPriceDto {
  @ApiProperty({ example: '99.90', description: 'IVA incluido' })
  @IsMoney()
  price: string;
}

export class AddBarcodeDto {
  @ApiProperty({ example: '7501055363063' })
  @Transform(trim)
  @IsString({ message: 'code debe ser texto' })
  @Matches(BARCODE_PATTERN, {
    message: 'code debe tener de 4 a 32 letras, números, puntos o guiones',
  })
  code: string;

  @ApiPropertyOptional({
    description: 'Lo deja como principal (el primero siempre lo es)',
  })
  @IsOptional()
  @IsBoolean({ message: 'isPrimary debe ser booleano' })
  isPrimary?: boolean;
}
