import { Writable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import {
  REFRESH_COOKIE,
  WEB_ORIGIN,
  postLogin,
  refreshCookieFrom,
} from './support/auth.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
} from './support/fixtures.js';

// AC 14: la salida real de pino (nivel trace) no contiene PIN, tokens ni la
// cookie del refresh.
describe('Logs sin secretos (e2e)', () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  let app: INestApplication<App>;
  let prisma: PrismaClient;

  beforeAll(async () => {
    app = await createTestApp({ logSink: { stream, level: 'trace' } });
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('registra las peticiones de auth sin PIN, tokens ni cookies', async () => {
    const server = app.getHttpServer();
    const org = await createOrganization(prisma);
    const user = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const newPin = '258046';
    const credentials = {
      organizationCode: org.code,
      username: user.username,
      pin: user.pin,
    };
    const secrets: string[] = [user.pin, newPin];

    const native = await postLogin(server, credentials).expect(200);
    secrets.push(native.body.accessToken, native.body.refreshToken);

    const web = await postLogin(server, credentials, { web: true }).expect(200);
    const cookie = refreshCookieFrom(web)!;
    secrets.push(web.body.accessToken, cookie);

    const refreshed = await request(server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: native.body.refreshToken })
      .expect(200);
    secrets.push(refreshed.body.accessToken, refreshed.body.refreshToken);

    const refreshedWeb = await request(server)
      .post('/api/v1/auth/refresh')
      .set('X-Cobros-Client', 'web')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE}=${cookie}`)
      .expect(200);
    secrets.push(
      refreshedWeb.body.accessToken,
      refreshCookieFrom(refreshedWeb)!,
    );

    const changed = await request(server)
      .post('/api/v1/auth/change-pin')
      .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
      .send({ currentPin: user.pin, newPin })
      .expect(200);
    secrets.push(changed.body.accessToken, changed.body.refreshToken);

    // Restablecimiento por un administrador: el PIN temporal tampoco sale.
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    secrets.push(admin.pin);
    const adminLogin = await postLogin(server, {
      organizationCode: org.code,
      username: admin.username,
      pin: admin.pin,
    }).expect(200);
    secrets.push(adminLogin.body.accessToken, adminLogin.body.refreshToken);
    const temporaryPin = '470258';
    await request(server)
      .post(`/api/v1/users/${user.id}/reset-pin`)
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`)
      .send({ temporaryPin })
      .expect(204);
    secrets.push(temporaryPin);

    // Un login fallido también pasa por los logs (warn "login fallido").
    await postLogin(server, { ...credentials, pin: '864200' }).expect(401);
    secrets.push('864200');

    const captured = lines.join('');
    expect(captured).toContain('"url":"/api/v1/auth/login"');
    expect(captured).toContain('login fallido');
    // Los números de pino (hora, pid, duración) podrían contener 6 dígitos
    // seguidos por casualidad: se quitan antes de buscar los PIN.
    const scrubbed = captured.replace(
      /"(time|pid|responseTime|retryAfter)":\d+/g,
      '',
    );
    for (const secret of secrets) {
      expect(secret).toBeTruthy();
      expect(scrubbed).not.toContain(secret);
    }
  });
});
