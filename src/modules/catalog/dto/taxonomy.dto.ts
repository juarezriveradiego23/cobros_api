import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  registerDecorator,
} from 'class-validator';
import {
  AtLeastOneOf,
  IsOptionalNotNull,
  trim,
  trimUpperToNull,
} from './common.dto.js';

const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export const SAT_UNIT_KEY_PATTERN = /^[A-Z0-9]{1,3}$/;
const SAT_UNIT_KEY_MESSAGE =
  'satUnitKey debe tener de 1 a 3 letras mayúsculas o números';

/** `allowsFraction` ⇔ `precision` de 1 a 3; sin fracción, `precision` = 0. */
export function unitPrecisionProblem(
  allowsFraction: boolean,
  precision: number,
): string | undefined {
  if (allowsFraction && (precision < 1 || precision > 3)) {
    return 'precision debe ser de 1 a 3 si la unidad admite fracciones';
  }
  if (!allowsFraction && precision !== 0) {
    return 'precision debe ser 0 si la unidad no admite fracciones';
  }
  return undefined;
}

/** Sobre `precision` del alta: combinación válida con `allowsFraction`. */
function MatchesFraction(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'matchesFraction',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: (value: unknown, args) => {
          const body = args?.object as { allowsFraction?: unknown };
          if (
            typeof value !== 'number' ||
            typeof body.allowsFraction !== 'boolean'
          ) {
            return true; // Lo reportan IsInt / IsBoolean.
          }
          return unitPrecisionProblem(body.allowsFraction, value) === undefined;
        },
        defaultMessage: (args) => {
          const body = args?.object as { allowsFraction?: boolean };
          return (
            unitPrecisionProblem(
              body.allowsFraction === true,
              Number(args?.value),
            ) ?? 'precision no es válida'
          );
        },
      },
    });
  };
}

export class CreateCategoryDto {
  @ApiProperty({ example: 'Bebidas' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 60, { message: 'name debe tener de 1 a 60 caracteres' })
  name: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Sin padre = raíz',
  })
  @IsOptional()
  @IsUUID('all', { message: 'parentId debe ser un UUID' })
  parentId?: string | null;
}

@AtLeastOneOf(['name', 'parentId'])
export class UpdateCategoryDto {
  @ApiPropertyOptional({ example: 'Bebidas' })
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 60, { message: 'name debe tener de 1 a 60 caracteres' })
  name?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: '`null` = raíz',
  })
  @IsOptional()
  @IsUUID('all', { message: 'parentId debe ser un UUID' })
  parentId?: string | null;
}

export class CreateBrandDto {
  @ApiProperty({ example: 'La Costeña' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 60, { message: 'name debe tener de 1 a 60 caracteres' })
  name: string;
}

export class UpdateBrandDto extends CreateBrandDto {}

export class CreateUnitDto {
  @ApiProperty({
    example: 'pza',
    description: 'a-z 0-9 _ -, 1 a 16; no editable',
  })
  @Transform(trimLower)
  @IsString({ message: 'code debe ser texto' })
  @Matches(/^[a-z0-9_-]{1,16}$/, {
    message:
      'code debe tener de 1 a 16 letras, números, guiones o guiones bajos',
  })
  code: string;

  @ApiProperty({ example: 'Pieza' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 40, { message: 'name debe tener de 1 a 40 caracteres' })
  name: string;

  @ApiProperty({ example: 'pza' })
  @Transform(trim)
  @IsString({ message: 'symbol debe ser texto' })
  @Length(1, 10, { message: 'symbol debe tener de 1 a 10 caracteres' })
  symbol: string;

  @ApiProperty()
  @IsBoolean({ message: 'allowsFraction debe ser booleano' })
  allowsFraction: boolean;

  @ApiProperty({ minimum: 0, maximum: 3 })
  @IsInt({ message: 'precision debe ser un entero' })
  @Min(0, { message: 'precision debe ser de 0 a 3' })
  @Max(3, { message: 'precision debe ser de 0 a 3' })
  @MatchesFraction()
  precision: number;

  @ApiPropertyOptional({ example: 'H87', nullable: true })
  @IsOptional()
  @Transform(trimUpperToNull)
  @IsString({ message: 'satUnitKey debe ser texto' })
  @Matches(SAT_UNIT_KEY_PATTERN, { message: SAT_UNIT_KEY_MESSAGE })
  satUnitKey?: string | null;
}

/** Sin `code` (no editable). La combinación final se valida en el servicio. */
@AtLeastOneOf(['name', 'symbol', 'allowsFraction', 'precision', 'satUnitKey'])
export class UpdateUnitDto {
  @ApiPropertyOptional({ example: 'Pieza' })
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 40, { message: 'name debe tener de 1 a 40 caracteres' })
  name?: string;

  @ApiPropertyOptional({ example: 'pza' })
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString({ message: 'symbol debe ser texto' })
  @Length(1, 10, { message: 'symbol debe tener de 1 a 10 caracteres' })
  symbol?: string;

  @ApiPropertyOptional()
  @IsOptionalNotNull()
  @IsBoolean({ message: 'allowsFraction debe ser booleano' })
  allowsFraction?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 3 })
  @IsOptionalNotNull()
  @IsInt({ message: 'precision debe ser un entero' })
  @Min(0, { message: 'precision debe ser de 0 a 3' })
  @Max(3, { message: 'precision debe ser de 0 a 3' })
  precision?: number;

  @ApiPropertyOptional({ example: 'H87', nullable: true })
  @IsOptional()
  @Transform(trimUpperToNull)
  @IsString({ message: 'satUnitKey debe ser texto' })
  @Matches(SAT_UNIT_KEY_PATTERN, { message: SAT_UNIT_KEY_MESSAGE })
  satUnitKey?: string | null;
}
