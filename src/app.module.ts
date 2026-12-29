import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  AuthenticationGuard,
  AuthenticationModule,
} from '@nestjs/authentication';
import { StorageModule } from '@nestjs/storage';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { LOG_SINK, LogSinkModule, type LogSink } from './common/log-sink.js';
import { AppThrottlerGuard } from './common/throttling/app-throttler.guard.js';
import { throttlerOptions } from './common/throttling/throttler-options.js';
import { AppConfig } from './config/app-config.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { authenticationOptions } from './modules/auth/auth.options.js';
import { AuthzModule } from './modules/authz/authz.module.js';
import { BranchesModule } from './modules/branches/branches.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { PurchasesModule } from './modules/purchases/purchases.module.js';
import { PermissionsGuard } from './modules/authz/permissions.guard.js';
import { PinChangeGuard } from './modules/authz/pin-change.guard.js';
import { HealthModule } from './modules/health/health.module.js';
import { RolesModule } from './modules/roles/roles.module.js';
import { SalesModule } from './modules/sales/sales.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { QueuesModule } from './queues/queues.module.js';
import { RedisModule } from './redis/redis.module.js';
import { createStorageOptions } from './storage/storage.config.js';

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
              'req.body.supervisor.pin',
              'req.body.payments[*].reference',
              'req.body.reference',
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
    ThrottlerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: throttlerOptions,
    }),
    StorageModule.forRootAsync({
      inject: [AppConfig],
      useFactory: createStorageOptions,
    }),
    AuditModule,
    AuthzModule,
    AuthModule,
    UsersModule,
    RolesModule,
    BranchesModule,
    CatalogModule,
    InventoryModule,
    SalesModule,
    PurchasesModule,
    HealthModule,
  ],
  // Los guards globales van aquí y en este orden (Nest respeta el orden de
  // este arreglo). Ningún otro módulo registra APP_GUARD.
  providers: [
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthenticationGuard },
    { provide: APP_GUARD, useClass: PinChangeGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
