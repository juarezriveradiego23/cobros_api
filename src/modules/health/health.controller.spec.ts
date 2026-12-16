import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TerminusModule } from '@nestjs/terminus';
import { PrismaService } from '../../database/prisma.service.js';
import { REDIS_CLIENT } from '../../redis/redis.constants.js';
import { HealthController } from './health.controller.js';
import { DatabaseHealthIndicator } from './indicators/database.health.js';
import { RedisHealthIndicator } from './indicators/redis.health.js';

describe('HealthController', () => {
  const prisma = { $queryRaw: vi.fn() };
  const redis = { status: 'ready', connect: vi.fn(), ping: vi.fn() };
  let controller: HealthController;

  beforeEach(async () => {
    vi.resetAllMocks();
    redis.status = 'ready';
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule.forRoot({ logger: false })],
      controllers: [HealthController],
      providers: [
        DatabaseHealthIndicator,
        RedisHealthIndicator,
        { provide: PrismaService, useValue: prisma },
        { provide: REDIS_CLIENT, useValue: redis },
      ],
    }).compile();
    controller = moduleRef.get(HealthController);
  });

  it('responde ok cuando PostgreSQL y Redis están arriba', async () => {
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    redis.ping.mockResolvedValue('PONG');

    await expect(controller.check()).resolves.toEqual({
      status: 'ok',
      info: { database: { status: 'up' }, redis: { status: 'up' } },
      error: {},
      details: { database: { status: 'up' }, redis: { status: 'up' } },
    });
  });

  it('conecta Redis la primera vez (lazyConnect)', async () => {
    redis.status = 'wait';
    prisma.$queryRaw.mockResolvedValue([]);
    redis.connect.mockResolvedValue(undefined);
    redis.ping.mockResolvedValue('PONG');

    await expect(controller.check()).resolves.toMatchObject({ status: 'ok' });
    expect(redis.connect).toHaveBeenCalledOnce();
  });

  it('lanza 503 con mensaje genérico cuando Redis está caído', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    redis.ping.mockRejectedValue(
      new Error('connect ECONNREFUSED 127.0.0.1:6379'),
    );

    const error: unknown = await controller.check().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: 'error',
      info: { database: { status: 'up' } },
      error: { redis: { status: 'down', message: 'unreachable' } },
      details: {
        database: { status: 'up' },
        redis: { status: 'down', message: 'unreachable' },
      },
    });
  });
});
