import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
} from './support/fixtures.js';

// AC 18 revisado (D1 de plan.md): con límites de 3, el cuarto login y el
// cuarto refresh seguidos desde la misma IP responden 429 con Retry-After
// estándar, y el throttler `default` no se agota.
const LIMITS = { AUTH_RATE_LIMIT: '3', AUTH_REFRESH_RATE_LIMIT: '3' };

describe('Throttling (e2e)', () => {
  const saved: Record<string, string | undefined> = {};
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;

  beforeAll(async () => {
    for (const [key, value] of Object.entries(LIMITS)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    // Import dinámico: ConfigModule.forRoot lee process.env al importarse.
    const { createTestApp } = await import('./support/app.js');
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  function expectTooManyRequests(res: request.Response) {
    expect(res.status).toBe(429);
    expect(res.body.errorCode).toBe('too_many_requests');
    expect(res.headers['retry-after']).toMatch(/^\d+$/);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  }

  it('el cuarto login responde 429 con Retry-After', async () => {
    const org = await createOrganization(prisma);
    const user = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const body = {
      organizationCode: org.code,
      username: user.username,
      pin: user.pin,
    };

    for (let i = 0; i < 3; i++) {
      await request(server).post('/api/v1/auth/login').send(body).expect(200);
    }
    const res = await request(server).post('/api/v1/auth/login').send(body);

    expectTooManyRequests(res);
  });

  it('el cuarto refresh responde 429 con Retry-After', async () => {
    const refreshToken = 'd'.repeat(43);
    for (let i = 0; i < 3; i++) {
      await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken })
        .expect(401);
    }
    const res = await request(server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken });

    expectTooManyRequests(res);
  });

  it('health sigue respondiendo 200 después de los 429', async () => {
    await request(server).get('/api/v1/health').expect(200);
  });
});
