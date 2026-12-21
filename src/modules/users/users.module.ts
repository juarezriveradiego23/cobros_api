import { Module } from '@nestjs/common';
import { PinHasher } from '../auth/pin/pin-hasher.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [UsersController],
  providers: [
    UsersService,
    { provide: PinHasher, useFactory: () => new PinHasher() },
  ],
})
export class UsersModule {}
