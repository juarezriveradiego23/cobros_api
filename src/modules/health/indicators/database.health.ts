import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { PrismaService } from '../../../database/prisma.service.js';
import { TimeoutError, withTimeout } from './with-timeout.js';

export const HEALTH_CHECK_TIMEOUT_MS = 1500;

@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly prisma: PrismaService,
    private readonly health: HealthIndicatorService,
  ) {}

  async isHealthy(key = 'database' as const) {
    const indicator = this.health.check(key);
    try {
      await withTimeout(
        this.prisma.$queryRaw`SELECT 1`,
        HEALTH_CHECK_TIMEOUT_MS,
      );
      return indicator.up();
    } catch (error) {
      // Mensaje genérico: nunca exponer URLs ni credenciales.
      return indicator.down({
        message: error instanceof TimeoutError ? 'timeout' : 'unreachable',
      });
    }
  }
}
