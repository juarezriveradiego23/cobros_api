import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.js';
import { REDIS_CLIENT } from './redis.constants.js';

@Injectable()
class RedisShutdown implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'ready') {
      await this.redis.quit();
    } else {
      this.redis.disconnect();
    }
  }
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [AppConfig],
      useFactory: (config: AppConfig) => {
        const logger = new Logger('Redis');
        const redis = new Redis({
          host: config.get('REDIS_HOST'),
          port: config.get('REDIS_PORT'),
          lazyConnect: true,
          // Sin cola offline: si Redis no está, los comandos fallan rápido
          // (lo necesita /health para responder 503).
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 2000,
        });
        // Un aviso por caída (ioredis reintenta solo); sin datos de conexión.
        let reported = false;
        redis.on('error', () => {
          if (!reported) {
            reported = true;
            logger.warn('Redis no disponible; reintentando conexión');
          }
        });
        redis.on('ready', () => {
          reported = false;
        });
        return redis;
      },
    },
    RedisShutdown,
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule {}
