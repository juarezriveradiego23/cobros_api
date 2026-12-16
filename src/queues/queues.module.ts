import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';

/**
 * Conexión compartida de BullMQ. Las colas se registran en cada módulo de
 * negocio con `BullModule.registerQueue(...)` cuando se necesiten.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        connection: {
          host: config.get('REDIS_HOST'),
          port: config.get('REDIS_PORT'),
        },
      }),
    }),
  ],
})
export class QueuesModule {}
