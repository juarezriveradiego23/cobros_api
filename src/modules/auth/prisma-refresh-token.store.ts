import { Injectable } from '@nestjs/common';
import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';

/**
 * Refresh tokens de `TokenService` en la tabla `refresh_tokens`. El `id` es
 * el SHA-256 del token (lo calcula el paquete) y `organizationId` sale de
 * `claims.org`. Las revocaciones bloquean las filas en orden de id para que
 * dos revocaciones en paralelo no se bloqueen entre sí.
 */
@Injectable()
export class PrismaRefreshTokenStore implements RefreshTokenStore {
  constructor(
    private readonly prisma: PrismaService,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const row = await this.prisma.refreshToken.findUnique({ where: { id } });
    if (!row) {
      return undefined;
    }
    // El contrato no admite null: los opcionales vuelven como undefined.
    return {
      id: row.id,
      familyId: row.familyId,
      userId: row.userId,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      familyExpiresAt: row.familyExpiresAt,
      ...(row.usedAt && { usedAt: row.usedAt }),
      ...(row.claims !== null && {
        claims: row.claims as Record<string, unknown>,
      }),
    };
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    const organizationId = record.claims?.org;
    if (typeof organizationId !== 'string') {
      // Toda familia se emite con claims.org (AuthService); si falta es un bug.
      throw new Error('saveRefreshToken: el token no trae claims.org');
    }
    await this.prisma.refreshToken.create({
      data: {
        id: record.id,
        familyId: record.familyId,
        organizationId,
        userId: record.userId,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        familyExpiresAt: record.familyExpiresAt,
        usedAt: record.usedAt ?? null,
        claims: record.claims as Prisma.InputJsonObject,
      },
    });
    // Limpieza de familias vencidas, con la hora del reloj de TokenService.
    await this.prisma.$executeRaw`
      DELETE FROM refresh_tokens WHERE id IN (
        SELECT id FROM refresh_tokens
        WHERE family_expires_at <= ${record.createdAt}
        ORDER BY id FOR UPDATE)`;
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    // Compare-and-set: de varias llamadas en paralelo solo una gana.
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { id, usedAt: null },
      data: { usedAt: at },
    });
    return count === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE refresh_tokens SET revoked = true WHERE id IN (
        SELECT id FROM refresh_tokens WHERE family_id = ${familyId}
        ORDER BY id FOR UPDATE)`;
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    // Un token revocado basta: cubre también a un sucesor guardado después.
    const revoked = await this.prisma.refreshToken.findFirst({
      where: { familyId, revoked: true },
      select: { id: true },
    });
    return revoked !== null;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE refresh_tokens SET revoked = true WHERE id IN (
        SELECT id FROM refresh_tokens WHERE user_id = ${userId}::uuid
        ORDER BY id FOR UPDATE)`;
  }
}
