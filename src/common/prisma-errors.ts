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
