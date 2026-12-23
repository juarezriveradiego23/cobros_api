import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Length,
  registerDecorator,
  ValidateIf,
} from 'class-validator';
import { MAX_BARCODES } from '../domain/limits.js';

/** Transformaciones comunes de texto (design §6.3). */
export const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Trim; la cadena vacía queda como `null` (borra en `PATCH`). */
export const trimToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

/** Trim + mayúsculas; la cadena vacía queda como `null` (claves SAT). */
export const trimUpperToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim().toUpperCase();
  return trimmed === '' ? null : trimmed;
};

/** Trim de cada texto de un arreglo. */
export const trimEach = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? value.map((item) => (typeof item === 'string' ? item.trim() : item))
    : value;

/** Opcional, pero si viene no puede ser `null` (a diferencia de `@IsOptional()`). */
export const IsOptionalNotNull = () =>
  ValidateIf((_object: unknown, value: unknown) => value !== undefined);

export const CATALOG_STATUSES = ['active', 'inactive', 'all'] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

/** Filtro de `is_active` para un `status`. */
export function isActiveFilter(status: CatalogStatus): { isActive?: boolean } {
  return status === 'all' ? {} : { isActive: status === 'active' };
}

/** `?status=` de `GET /categories`, `/brands` y `/units`. */
export class StatusQuery {
  @ApiPropertyOptional({ enum: CATALOG_STATUSES, default: 'active' })
  @IsOptional()
  @IsIn(CATALOG_STATUSES, {
    message: 'status debe ser active, inactive o all',
  })
  status: CatalogStatus = 'active';
}

/** `{ name, value }` de una variante (talla, color…). */
export class AttributeDto {
  @ApiProperty({ example: 'talla' })
  @Transform(trim)
  @IsString({ message: 'name debe ser texto' })
  @Length(1, 40, { message: 'name debe tener de 1 a 40 caracteres' })
  name: string;

  @ApiProperty({ example: 'M' })
  @Transform(trim)
  @IsString({ message: 'value debe ser texto' })
  @Length(1, 40, { message: 'value debe tener de 1 a 40 caracteres' })
  value: string;
}

/** Nombres de atributo sin repetir, sin distinguir mayúsculas. */
export function UniqueAttributeNames(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'uniqueAttributeNames',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: (value: unknown) => {
          if (!Array.isArray(value)) return true;
          const names = value
            .map((item: unknown) =>
              item && typeof item === 'object'
                ? (item as { name?: unknown }).name
                : undefined,
            )
            .filter((name): name is string => typeof name === 'string')
            .map((name) => name.trim().toLowerCase());
          return new Set(names).size === names.length;
        },
        defaultMessage: () => 'Los atributos no deben repetir nombre',
      },
    });
  };
}

/**
 * Sobre `generateBarcode`: los códigos capturados más el generado no pasan
 * de 10 por variante.
 */
export function BarcodeCountLimit(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'barcodeCountLimit',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: (value: unknown, args) => {
          const body = args?.object as { barcodes?: unknown };
          const captured = Array.isArray(body.barcodes)
            ? body.barcodes.length
            : 0;
          return captured + (value === true ? 1 : 0) <= MAX_BARCODES;
        },
        defaultMessage: () =>
          `Una variante admite hasta ${MAX_BARCODES} códigos de barras`,
      },
    });
  };
}

interface VariantKeys {
  sku?: unknown;
  barcodes?: unknown;
}

function variantList(value: unknown): VariantKeys[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is VariantKeys => !!item && typeof item === 'object',
      )
    : [];
}

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

/**
 * Sobre `variants` del alta: SKU sin repetir entre variantes (sin distinguir
 * mayúsculas, como `citext`) y códigos de barras sin repetir entre todas las
 * variantes (tal como llegan).
 */
export function UniqueVariantKeys(): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'uniqueVariantSkus',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: (value: unknown) =>
          !hasDuplicates(
            variantList(value)
              .map((variant) => variant.sku)
              .filter((sku): sku is string => typeof sku === 'string')
              .map((sku) => sku.toLowerCase()),
          ),
        defaultMessage: () => 'Hay SKU repetidos en las variantes',
      },
    });
    registerDecorator({
      name: 'uniqueVariantBarcodes',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: (value: unknown) =>
          !hasDuplicates(
            variantList(value).flatMap((variant) =>
              Array.isArray(variant.barcodes)
                ? variant.barcodes.filter(
                    (code): code is string => typeof code === 'string',
                  )
                : [],
            ),
          ),
        defaultMessage: () =>
          'Hay códigos de barras repetidos en las variantes',
      },
    });
  };
}

/**
 * Validador de clase: el cuerpo debe traer al menos uno de `properties`.
 * A diferencia del de `users`, `null` cuenta como presente (`PATCH
 * { "categoryId": null }` quita la categoría).
 */
export function AtLeastOneOf(properties: readonly string[]): ClassDecorator {
  return (target) => {
    registerDecorator({
      name: 'atLeastOneOf',
      target,
      propertyName: '__atLeastOneOf',
      validator: {
        validate: (_value, args) => {
          const body = args?.object as Record<string, unknown>;
          return properties.some((property) => body[property] !== undefined);
        },
        defaultMessage: () =>
          `Debe venir al menos uno de: ${properties.join(', ')}`,
      },
    });
  };
}
