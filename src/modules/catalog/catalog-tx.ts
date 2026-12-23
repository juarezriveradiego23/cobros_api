import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js'; // como users.service.ts y common/prisma-errors.ts
import {
  CONCURRENT_UPDATE_MESSAGE,
  constraintName,
  mapConstraintError,
} from '../../common/prisma-errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuditEntry } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Permission } from '../authz/permissions.js';
import { productNotFound, variantNotFound } from './catalog-errors.js';

export type Tx = Prisma.TransactionClient;

/** IP y user agent de la petición, para la auditoría. */
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

/** Fila de auditoría de una operación del catálogo (design §8). */
export function catalogAuditEntry(
  actor: AuthUser,
  context: RequestContext,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown>,
): AuditEntry {
  return {
    organizationId: actor.organizationId,
    actorUserId: actor.id,
    action,
    entityType,
    entityId,
    metadata,
    ...context,
  };
}

/** Tiempo máximo de una transacción del catálogo si no se indica otro. */
export const DEFAULT_TX_TIMEOUT = 5_000;

/** Interbloqueo (40P01) o fallo de serialización (40001), venga de una consulta de modelo o de SQL crudo. */
export function isWriteConflict(
  e: unknown,
): e is Prisma.PrismaClientKnownRequestError {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (e.code === 'P2034') return true;
  // $queryRaw/$executeRaw: Prisma envuelve el error del adaptador en P2010.
  const kind = (
    e.meta as { driverAdapterError?: { cause?: { kind?: string } } } | undefined
  )?.driverAdapterError?.cause?.kind;
  return e.code === 'P2010' && kind === 'TransactionWriteConflict';
}

/**
 * Lo transaccional del catálogo: transacciones de escritura con la política
 * de errores del módulo, bloqueos de producto y variante, y el chequeo de
 * permisos por campo.
 *
 * Orden de bloqueos (evita interbloqueos): producto → variantes (por `id`) →
 * filas de `sequences` en orden alfabético de `code`.
 */
@Injectable()
export class CatalogTx {
  private readonly logger = new Logger(CatalogTx.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Transacción de escritura. Un interbloqueo o conflicto de escritura da 409
   * `concurrent_update`; las violaciones de restricción conocidas
   * (P2002/P2003) se traducen por el nombre de la restricción y las demás se
   * relanzan (500).
   */
  async write<T>(
    fn: (tx: Tx) => Promise<T>,
    options?: { timeout?: number },
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(fn, {
        timeout: options?.timeout ?? DEFAULT_TX_TIMEOUT,
      });
    } catch (e) {
      if (isWriteConflict(e)) {
        // Sin el objeto de error: lleva el SQL y los parámetros.
        this.logger.error({
          code: e.code,
          kind: 'TransactionWriteConflict',
          msg: 'interbloqueo o conflicto de escritura',
        });
        throw new ConflictException(CONCURRENT_UPDATE_MESSAGE, {
          errorCode: 'concurrent_update',
        });
      }
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        (e.code === 'P2002' || e.code === 'P2003')
      ) {
        const mapped = mapConstraintError(e);
        if (e.code === 'P2003' || !mapped) {
          // Una FK cruzada que la validación previa no atrapó es un bug.
          this.logger.error({
            err: e,
            code: e.code,
            msg: mapped
              ? 'violación de FK no atrapada por la validación'
              : 'violación de restricción sin mapear',
          });
        } else if (mapped.errorCode === 'concurrent_update') {
          // Un índice parcial violado indica un bloqueo que faltó.
          this.logger.error({
            code: e.code,
            constraint: constraintName(e),
            msg: 'violación de índice parcial: faltó un bloqueo',
          });
        }
        if (mapped) {
          throw mapped;
        }
      }
      throw e;
    }
  }

  /** `SELECT … FOR UPDATE` del producto; 404 si no es de la organización. */
  async lockProduct(tx: Tx, organizationId: string, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM products
      WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
    if (rows.length === 0) {
      throw productNotFound();
    }
  }

  /** `SELECT … FOR UPDATE` de la variante; 404 si no es de la organización. */
  async lockVariant(tx: Tx, organizationId: string, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM product_variants
      WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
    if (rows.length === 0) {
      throw variantNotFound();
    }
  }

  /** Permiso de un campo dentro de una ruta que pide otro (precio, IVA). */
  requirePermission(actor: AuthUser, permission: Permission): void {
    if (!actor.permissions.has(permission)) {
      throw new ForbiddenException('No tienes permiso para esta operación', {
        errorCode: 'permission_denied',
      });
    }
  }
}
