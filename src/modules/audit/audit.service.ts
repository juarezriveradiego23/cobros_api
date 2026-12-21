import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';

/** Largo máximo del user agent que se guarda. */
export const USER_AGENT_MAX_LENGTH = 200;

/**
 * Claves que nunca se guardan en `metadata`, aunque alguien las pase por
 * error (PIN, hashes, tokens, cookies).
 */
const SECRET_KEY = /pin$|^pin|hash|token|cookie|secret|password/i;

export interface AuditEntry {
  organizationId: string;
  actorUserId?: string | null;
  /** `<dominio>.<acción>`, p. ej. `auth.login_failed`. */
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
  userAgent?: string | null;
}

/** Lo que `record` necesita del cliente: el de Prisma o el de una transacción. */
type AuditClient = Pick<Prisma.TransactionClient, 'auditLog'>;

/** IP y user agent de la petición para la auditoría. */
export function auditRequestContext(req: {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}): { ip: string | null; userAgent: string | null } {
  const userAgent = req.headers['user-agent'];
  return {
    ip: req.ip ?? null,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

/**
 * Registro de auditoría (tabla `audit_logs`, solo inserción). Con `tx`
 * escribe dentro de la transacción del cambio; sin `tx`, por separado.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, tx?: AuditClient): Promise<void> {
    const client: AuditClient = tx ?? this.prisma;
    await client.auditLog.create({
      data: {
        organizationId: entry.organizationId,
        actorUserId: entry.actorUserId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        metadata: withoutSecrets(entry.metadata) as Prisma.InputJsonObject,
        ip: entry.ip ?? null,
        userAgent: entry.userAgent?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
      },
    });
  }
}

function withoutSecrets(
  metadata: Record<string, unknown> = {},
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata).filter(([key]) => !SECRET_KEY.test(key)),
  );
}
