import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  FAILURE_WINDOW_MINUTES,
  LOCKOUT_MINUTES,
  MAX_FAILED_PIN_ATTEMPTS,
} from '../auth.constants.js';

export interface ReservedAttempt {
  /** Intentos reservados en la ventana actual, incluido este. */
  failedPinAttempts: number;
  /** Fecha de fin del bloqueo si esta reserva bloqueó la cuenta. */
  lockedUntil: Date | null;
}

/**
 * Contador de intentos de PIN en la BD (compartido por login y change-pin).
 * Cada verificación reserva su intento **antes** de verificar en una sola
 * sentencia: el bloqueo de fila del UPDATE serializa las reservas en
 * paralelo, así que se verifican como máximo MAX_FAILED_PIN_ATTEMPTS PIN por
 * ventana.
 */
@Injectable()
export class PinAttemptService {
  constructor(private readonly prisma: PrismaService) {}

  /** `null` si la cuenta está bloqueada (no reserva ni alarga el bloqueo). */
  async reserve(userId: string): Promise<ReservedAttempt | null> {
    const rows = await this.prisma.$queryRaw<
      { failed_pin_attempts: number; locked_until: Date | null }[]
    >`
      UPDATE users SET
        failed_pin_attempts = CASE
          WHEN last_failed_pin_at > now() - make_interval(mins => ${FAILURE_WINDOW_MINUTES}::int)
          THEN failed_pin_attempts + 1 ELSE 1 END,
        last_failed_pin_at = now(),
        locked_until = CASE
          WHEN (CASE
                  WHEN last_failed_pin_at > now() - make_interval(mins => ${FAILURE_WINDOW_MINUTES}::int)
                  THEN failed_pin_attempts + 1 ELSE 1 END) >= ${MAX_FAILED_PIN_ATTEMPTS}::int
          THEN now() + make_interval(mins => ${LOCKOUT_MINUTES}::int)
          ELSE NULL END
      WHERE id = ${userId}::uuid
        AND (locked_until IS NULL OR locked_until <= now())
      RETURNING failed_pin_attempts, locked_until`;
    const row = rows[0];
    return row
      ? {
          failedPinAttempts: row.failed_pin_attempts,
          lockedUntil: row.locked_until,
        }
      : null;
  }

  /** PIN correcto en change-pin: limpia el contador sin tocar last_login_at. */
  async clearAttempts(userId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE users SET failed_pin_attempts = 0, last_failed_pin_at = NULL,
        locked_until = NULL
      WHERE id = ${userId}::uuid`;
  }

  /** Login correcto: limpia el contador y registra el login en una escritura. */
  async recordSuccessfulLogin(userId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE users SET failed_pin_attempts = 0, last_failed_pin_at = NULL,
        locked_until = NULL, last_login_at = now()
      WHERE id = ${userId}::uuid`;
  }
}
