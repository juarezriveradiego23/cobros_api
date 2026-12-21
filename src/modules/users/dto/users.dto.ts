import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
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

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

const USER_STATUSES = ['active', 'inactive'] as const;

/** Campos editables con `PATCH /users/:id`. */
const UPDATABLE_FIELDS = [
  'firstName',
  'lastName',
  'employeeNumber',
  'branchId',
  'roleIds',
] as const;

/**
 * Validador de clase: el cuerpo debe traer al menos uno de `properties`.
 * Se registra sobre una propiedad que no existe en el DTO, así corre aunque
 * todas las demás sean opcionales y falten.
 */
function AtLeastOneOf(properties: readonly string[]): ClassDecorator {
  return (target) => {
    registerDecorator({
      name: 'atLeastOneOf',
      target,
      propertyName: '__atLeastOneOf',
      validator: {
        validate: (_value, args) => {
          const body = args?.object as Record<string, unknown>;
          return properties.some(
            (property) =>
              body[property] !== undefined && body[property] !== null,
          );
        },
        defaultMessage: () =>
          `Debe venir al menos uno de: ${properties.join(', ')}`,
      },
    });
  };
}

export class CreateUserDto {
  @ApiProperty({ example: 'cajero1', description: '3 a 32: a-z 0-9 . _ -' })
  @Transform(trimLower)
  @IsString({ message: 'username debe ser texto' })
  @Matches(/^[a-z0-9._-]{3,32}$/, {
    message: 'username debe tener de 3 a 32 letras, números, puntos o guiones',
  })
  username: string;

  @ApiProperty({
    example: '258046',
    description: 'PIN temporal de 6 dígitos; el usuario lo cambia al entrar',
  })
  @IsString({ message: 'temporaryPin debe ser texto' })
  @Matches(/^\d{6}$/, {
    message: 'temporaryPin debe tener exactamente 6 dígitos',
  })
  temporaryPin: string;

  @ApiProperty({ example: 'Ana' })
  @Transform(trim)
  @IsString({ message: 'firstName debe ser texto' })
  @Length(1, 80, { message: 'firstName debe tener de 1 a 80 caracteres' })
  firstName: string;

  @ApiProperty({ example: 'López' })
  @Transform(trim)
  @IsString({ message: 'lastName debe ser texto' })
  @Length(1, 80, { message: 'lastName debe tener de 1 a 80 caracteres' })
  lastName: string;

  @ApiProperty({ example: 'CAJ-001' })
  @Transform(trim)
  @IsString({ message: 'employeeNumber debe ser texto' })
  @Matches(/^[A-Za-z0-9-]{1,20}$/, {
    message: 'employeeNumber debe tener de 1 a 20 letras, números o guiones',
  })
  employeeNumber: string;

  @ApiProperty({
    format: 'uuid',
    description: 'Sucursal activa (GET /branches)',
  })
  @IsUUID('all', { message: 'branchId debe ser un UUID' })
  branchId: string;

  @ApiProperty({
    type: [String],
    format: 'uuid',
    description: '1 a 10 roles distintos (GET /roles)',
  })
  @IsArray({ message: 'roleIds debe ser una lista' })
  @ArrayMinSize(1, { message: 'roleIds debe tener al menos un rol' })
  @ArrayMaxSize(10, { message: 'roleIds admite como máximo 10 roles' })
  @ArrayUnique({ message: 'roleIds no debe repetir roles' })
  @IsUUID('all', { each: true, message: 'cada roleId debe ser un UUID' })
  roleIds: string[];
}

@AtLeastOneOf(UPDATABLE_FIELDS)
export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'Ana' })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'firstName debe ser texto' })
  @Length(1, 80, { message: 'firstName debe tener de 1 a 80 caracteres' })
  firstName?: string;

  @ApiPropertyOptional({ example: 'López' })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'lastName debe ser texto' })
  @Length(1, 80, { message: 'lastName debe tener de 1 a 80 caracteres' })
  lastName?: string;

  @ApiPropertyOptional({ example: 'CAJ-001' })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'employeeNumber debe ser texto' })
  @Matches(/^[A-Za-z0-9-]{1,20}$/, {
    message: 'employeeNumber debe tener de 1 a 20 letras, números o guiones',
  })
  employeeNumber?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'branchId debe ser un UUID' })
  branchId?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'Reemplaza el conjunto completo: 1 a 10 roles distintos',
  })
  @IsOptional()
  @IsArray({ message: 'roleIds debe ser una lista' })
  @ArrayMinSize(1, { message: 'roleIds debe tener al menos un rol' })
  @ArrayMaxSize(10, { message: 'roleIds admite como máximo 10 roles' })
  @ArrayUnique({ message: 'roleIds no debe repetir roles' })
  @IsUUID('all', { each: true, message: 'cada roleId debe ser un UUID' })
  roleIds?: string[];
}

export class ListUsersQuery {
  @ApiPropertyOptional({ enum: USER_STATUSES })
  @IsOptional()
  @IsIn(USER_STATUSES, { message: 'status debe ser active o inactive' })
  status?: (typeof USER_STATUSES)[number];

  @ApiPropertyOptional({
    description: 'Busca en usuario, nombre, apellido y número de empleado',
  })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: 'search debe ser texto' })
  @Length(1, 50, { message: 'search debe tener de 1 a 50 caracteres' })
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'page debe ser un entero' })
  @Min(1, { message: 'page debe ser 1 o mayor' })
  page: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'pageSize debe ser un entero' })
  @Min(1, { message: 'pageSize debe ser 1 o mayor' })
  @Max(100, { message: 'pageSize debe ser 100 o menor' })
  pageSize: number = 20;
}

export class ResetPinDto {
  @ApiProperty({
    example: '258046',
    description: 'PIN temporal de 6 dígitos; el usuario lo cambia al entrar',
  })
  @IsString({ message: 'temporaryPin debe ser texto' })
  @Matches(/^\d{6}$/, {
    message: 'temporaryPin debe tener exactamente 6 dígitos',
  })
  temporaryPin: string;
}
