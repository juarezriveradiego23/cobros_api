import { HttpException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

interface DriverAdapterMeta {
  driverAdapterError?: {
    cause?: { constraint?: { index?: string; fields?: string[] } };
  };
}

/**
 * Nombre de la restricción que violó un P2002/P2003.
 *
 * Con `@prisma/adapter-pg` el error no trae `meta.target`: la restricción
 * viene en `meta.driverAdapterError.cause.constraint.index` (o en `fields`
 * cuando el driver no da el nombre). Por eso los nombres que se mapean están
 * fijados con `map:` en schema.prisma.
 */
export function constraintName(e: unknown): string | undefined {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) {
    return undefined;
  }
  const constraint = (e.meta as DriverAdapterMeta | undefined)
    ?.driverAdapterError?.cause?.constraint;
  return constraint?.index ?? constraint?.fields?.join(',');
}

/** Mensaje de `concurrent_update` (también lo usa el catálogo para interbloqueos). */
export const CONCURRENT_UPDATE_MESSAGE =
  'Otro usuario modificó el producto al mismo tiempo; vuelve a intentarlo';

const CONFLICTS: Record<
  string,
  [status: number, errorCode: string, message: string]
> = {
  users_org_username_key: [
    409,
    'username_taken',
    'Ya existe un usuario con ese nombre en la organización',
  ],
  employees_org_employee_number_key: [
    409,
    'employee_number_taken',
    'Ya existe un trabajador con ese número de empleado',
  ],
  user_roles_org_role_fkey: [400, 'invalid_role', 'Algún rol no existe'],
  employees_org_branch_fkey: [400, 'invalid_branch', 'La sucursal no existe'],
  // Catálogo.
  product_variants_org_sku_key: [
    409,
    'sku_taken',
    'Ya existe una variante con ese SKU en la organización',
  ],
  barcodes_org_code_key: [
    409,
    'barcode_taken',
    'Ese código de barras ya está asignado a otra variante',
  ],
  categories_org_parent_name_key: [
    409,
    'category_name_taken',
    'Ya existe una categoría con ese nombre en el mismo nivel',
  ],
  categories_org_root_name_key: [
    409,
    'category_name_taken',
    'Ya existe una categoría con ese nombre en el mismo nivel',
  ],
  brands_org_name_key: [
    409,
    'brand_name_taken',
    'Ya existe una marca con ese nombre',
  ],
  units_org_code_key: [
    409,
    'unit_code_taken',
    'Ya existe una unidad con ese código',
  ],
  // Índices parciales que los bloqueos deberían hacer imposibles de violar.
  product_prices_one_current_key: [
    409,
    'concurrent_update',
    CONCURRENT_UPDATE_MESSAGE,
  ],
  barcodes_one_primary_key: [
    409,
    'concurrent_update',
    CONCURRENT_UPDATE_MESSAGE,
  ],
  product_images_one_primary_key: [
    409,
    'concurrent_update',
    CONCURRENT_UPDATE_MESSAGE,
  ],
  products_org_category_fkey: [
    400,
    'invalid_category',
    'La categoría no existe o está inactiva',
  ],
  products_org_brand_fkey: [
    400,
    'invalid_brand',
    'La marca no existe o está inactiva',
  ],
  products_org_unit_fkey: [
    400,
    'invalid_unit',
    'La unidad no existe o está inactiva',
  ],
  categories_org_parent_fkey: [
    400,
    'invalid_category_parent',
    'La categoría padre no es válida: no existe',
  ],
};

/**
 * Traduce una violación de restricción conocida a su respuesta HTTP.
 * Devuelve `undefined` si la restricción no está en la tabla: quien llama
 * debe relanzar el error original (500 y log `error`).
 */
export function mapConstraintError(e: unknown): HttpException | undefined {
  const name = constraintName(e);
  const conflict = name === undefined ? undefined : CONFLICTS[name];
  if (!conflict) {
    return undefined;
  }
  const [status, errorCode, message] = conflict;
  return new HttpException(message, status, { errorCode });
}
