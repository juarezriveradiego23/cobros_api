import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { LoggerModule } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { LOG_SINK, LogSinkModule, type LogSink } from './common/log-sink.js';
import { AppConfig } from './config/app-config.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { authenticationOptions } from './modules/auth/auth.options.js';
import { HealthModule } from './modules/health/health.module.js';
import { QueuesModule } from './queues/queues.module.js';
import { RedisModule } from './redis/redis.module.js';

@Module({
  imports: [
    AppConfigModule,
    LogSinkModule,
    LoggerModule.forRootAsync({
      imports: [LogSinkModule],
      inject: [AppConfig, LOG_SINK],
      useFactory: (config: AppConfig, sink: LogSink) => {
        const opts: Options = {
          level: config.get('LOG_LEVEL'),
          // Nunca escribir credenciales en los logs. pino-http no registra
          // bodies por defecto; las rutas de body son una segunda capa.
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
              'req.body.pin',
              'req.body.currentPin',
              'req.body.newPin',
              'req.body.temporaryPin',
              'req.body.refreshToken',
              'res.body.accessToken',
              'res.body.refreshToken',
            ],
            censor: '[oculto]',
          },
          transport: config.isDevelopment
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
        };
        return {
          pinoHttp: sink
            ? [
                { ...opts, level: sink.level, transport: undefined },
                sink.stream,
              ]
            : opts,
        };
      },
    }),
    DatabaseModule,
    RedisModule,
    QueuesModule,
    // globalGuard: false para fijar el orden de los guards en `providers`.
    AuthenticationModule.forRootAsync({
      globalGuard: false,
      inject: [AppConfig],
      useFactory: authenticationOptions,
    }),
    AuditModule,
    AuthModule,
    HealthModule,
  ],
})
export class AppModule {}
