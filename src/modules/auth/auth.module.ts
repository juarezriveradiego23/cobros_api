import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuth } from './jwt-auth.provider.js';
import { PinAttemptService } from './pin/pin-attempts.service.js';
import { PinHasher } from './pin/pin-hasher.js';
import { PrismaRefreshTokenStore } from './prisma-refresh-token.store.js';
import { SupervisorAuthService } from './supervisor-auth.service.js';

/**
 * `JwtAuth` y `PrismaRefreshTokenStore` se registran en el paquete desde sus
 * constructores, así que basta con declararlos aquí.
 */
@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtAuth,
    PrismaRefreshTokenStore,
    PinAttemptService,
    { provide: PinHasher, useFactory: () => new PinHasher() },
    SupervisorAuthService,
  ],
  // Lo usa SalesModule (descuentos y cancelaciones con PIN de supervisor).
  exports: [SupervisorAuthService],
})
export class AuthModule {}
