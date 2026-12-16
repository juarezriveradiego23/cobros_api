import { Inject, Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../../redis/redis.constants.js';
import { HEALTH_CHECK_TIMEOUT_MS } from './database.health.js';
import { TimeoutError, withTimeout } from './with-timeout.js';

@Injectable()
export class RedisHealthIndicator {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly health: HealthIndicatorService,
  ) {}

  async isHealthy(key = 'redis' as const) {
    const indicator = this.health.check(key);
    try {
      const pong = await withTimeout(this.ping(), HEALTH_CHECK_TIMEOUT_MS);
      if (pong !== 'PONG') {
        return indicator.down({ message: 'unexpected response' });
      }
      return indicator.up();
    } catch (error) {
      return indicator.down({
        message: error instanceof TimeoutError ? 'timeout' : 'unreachable',
      });
    }
  }

  private async ping(): Promise<string> {
    // El cliente usa lazyConnect: la primera vez hay que conectar a mano,
    // porque sin cola offline el PING fallaría antes de conectar.
    if (this.redis.status === 'wait' || this.redis.status === 'end') {
      await this.redis.connect();
    }
    return this.redis.ping();
  }
}
