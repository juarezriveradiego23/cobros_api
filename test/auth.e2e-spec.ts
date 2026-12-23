import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { ROLE_MATRIX } from '../src/modules/authz/permissions.js';
import { createTestApp } from './support/app.js';
import {
  REFRESH_COOKIE,
  WEB_ORIGIN,
  loginNative,
  postLogin,
  refreshCookieFrom,
  refreshCookieLine,
} from './support/auth.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';

// AC 1–6, 9 y 10 de design.md.
describe('Auth (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const credentials = (user: TestUser, pin = user.pin) => ({
    organizationCode: org.code,
    username: user.username,
    pin,
  });

  const cashier = (options: { mustChangePin?: boolean } = {}) =>
    createUser(prisma, { organization: org, roles: ['cashier'], ...options });

  const wrongPin = (user: TestUser) =>
    user.pin === '864200' ? '864201' : '864200';

  function countReason(action: string, userId: string, reason: string) {
    return prisma.auditLog.count({
      where: {
        action,
        entityId: userId,
        metadata: { path: ['reason'], equals: reason },
      },
    });
  }

  function refreshNative(refreshToken: string) {
    return request(server).post('/api/v1/auth/refresh').send({ refreshToken });
  }

  function refreshWeb(cookie: string) {
    return request(server)
      .post('/api/v1/auth/refresh')
      .set('X-Cobros-Client', 'web')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE}=${cookie}`);
  }

  function me(accessToken: string) {
    return request(server)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
  }

  function changePin(accessToken: string, currentPin: string, newPin: string) {
    return request(server)
      .post('/api/v1/auth/change-pin')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPin, newPin });
  }

  describe('AC 1: rutas públicas y protegidas', () => {
    it('sin Authorization, una ruta protegida responde 401', async () => {
      const res = await request(server).get('/api/v1/auth/me').expect(401);
      expect(res.body.errorCode).toBe('missing_credentials');
    });

    it('con un access token inválido responde 401', async () => {
      await me('no-es-un-jwt').expect(401);
    });

    it('health, login, refresh y logout responden sin token', async () => {
      await request(server).get('/api/v1/health').expect(200);
      const login = await request(server)
        .post('/api/v1/auth/login')
        .send({ organizationCode: org.code, username: 'nadie', pin: '135790' })
        .expect(401);
      expect(login.body.errorCode).toBe('invalid_credentials');
      const refresh = await request(server)
        .post('/api/v1/auth/refresh')
        .expect(400);
      expect(refresh.body.errorCode).toBe('refresh_token_required');
      await request(server).post('/api/v1/auth/logout').expect(204);
    });
  });

  describe('AC 2: login', () => {
    it('nativo: tokens en el cuerpo y la sesión del usuario', async () => {
      const user = await cashier();

      const res = await postLogin(server, credentials(user)).expect(200);

      expect(res.body).toMatchObject({
        tokenType: 'Bearer',
        expiresIn: 900,
        user: {
          id: user.id,
          username: user.username,
          mustChangePin: false,
          organization: { id: org.id, code: org.code },
          branch: { id: org.branchId, code: 'matriz' },
          employee: { firstName: 'Prueba' },
          roles: [{ code: 'cashier', name: 'Cajero' }],
          permissions: [...ROLE_MATRIX.cashier].sort(),
        },
      });
      expect(typeof res.body.accessToken).toBe('string');
      expect(res.body.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(res.body.user).not.toHaveProperty('pinHash');
      expect(refreshCookieLine(res)).toBeUndefined();
      expect(await countAudit(prisma, 'auth.login_succeeded', user.id)).toBe(1);
    });

    it('web: sin refresh en el cuerpo y con la cookie HttpOnly', async () => {
      const user = await cashier();

      const res = await postLogin(server, credentials(user), {
        web: true,
      }).expect(200);

      expect(res.body.refreshToken).toBeUndefined();
      expect(res.body.accessToken).toEqual(expect.any(String));
      const line = refreshCookieLine(res);
      expect(refreshCookieFrom(res)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(line).toContain('Max-Age=604800');
      expect(line).toContain('Path=/api/v1/auth');
      expect(line).toContain('HttpOnly');
      expect(line).toContain('Secure');
      expect(line).toContain('SameSite=Strict');
    });

    it('web sin Origin o con un Origin no permitido: 403 origin_not_allowed', async () => {
      const user = await cashier();
      for (const origin of [undefined, 'http://evil.example']) {
        const req = request(server)
          .post('/api/v1/auth/login')
          .set('X-Cobros-Client', 'web')
          .send(credentials(user));
        const res = await (origin ? req.set('Origin', origin) : req).expect(
          403,
        );
        expect(res.body.errorCode).toBe('origin_not_allowed');
      }
    });

    it('normaliza organización y usuario (trim y minúsculas)', async () => {
      const user = await cashier();
      await postLogin(server, {
        organizationCode: ` ${org.code.toUpperCase()} `,
        username: ` ${user.username.toUpperCase()}`,
        pin: user.pin,
      }).expect(200);
    });

    it('GET /auth/me devuelve la sesión actual', async () => {
      const user = await cashier();
      const { accessToken } = await loginNative(server, credentials(user));

      const res = await me(accessToken).expect(200);

      expect(res.body).toMatchObject({
        id: user.id,
        username: user.username,
        roles: [{ code: 'cashier' }],
      });
    });

    it('formato inválido: 400 validation_failed', async () => {
      const res = await request(server)
        .post('/api/v1/auth/login')
        .send({ organizationCode: org.code, username: 'ana', pin: '12345' })
        .expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    });
  });

  describe('AC 3: credenciales incorrectas', () => {
    it('organización, usuario, PIN incorrectos o usuario inactivo: el mismo 401', async () => {
      const user = await cashier();
      const inactive = await cashier();
      await prisma.user.update({
        where: { id: inactive.id },
        data: { status: 'inactive', deactivatedAt: new Date() },
      });

      const attempts = [
        { ...credentials(user), organizationCode: 'no-existe' },
        { ...credentials(user), username: 'no-existe' },
        credentials(user, wrongPin(user)),
        credentials(inactive),
      ];
      const bodies = [];
      for (const body of attempts) {
        const res = await request(server)
          .post('/api/v1/auth/login')
          .send(body)
          .expect(401);
        bodies.push(res.body);
      }

      expect(bodies[0].errorCode).toBe('invalid_credentials');
      expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
      expect(
        await countReason('auth.login_failed', user.id, 'invalid_pin'),
      ).toBe(1);
      expect(
        await countReason('auth.login_failed', inactive.id, 'inactive'),
      ).toBe(1);
    });
  });

  describe('AC 4: bloqueo', () => {
    it('el quinto PIN incorrecto bloquea y luego ni el correcto entra', async () => {
      const user = await cashier();
      for (let i = 0; i < 5; i++) {
        await postLogin(server, credentials(user, wrongPin(user))).expect(401);
      }

      const res = await postLogin(server, credentials(user)).expect(401);

      expect(res.body.errorCode).toBe('invalid_credentials');
      expect(
        await countReason('auth.login_failed', user.id, 'invalid_pin'),
      ).toBe(5);
      expect(await countReason('auth.login_failed', user.id, 'locked')).toBe(1);
      expect(await countAudit(prisma, 'auth.account_locked', user.id)).toBe(1);
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true, failedPinAttempts: true },
      });
      expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
      expect(row.failedPinAttempts).toBe(5);
    });

    it('10 logins incorrectos en paralelo: 5 verificados, 5 bloqueados', async () => {
      const user = await cashier();

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          postLogin(server, credentials(user, wrongPin(user))),
        ),
      );

      expect(results.map((r) => r.status)).toEqual(Array(10).fill(401));
      expect(
        await countReason('auth.login_failed', user.id, 'invalid_pin'),
      ).toBe(5);
      expect(await countReason('auth.login_failed', user.id, 'locked')).toBe(5);
      expect(await countAudit(prisma, 'auth.account_locked', user.id)).toBe(1);
      await postLogin(server, credentials(user)).expect(401);
    });

    it('un login correcto limpia los intentos', async () => {
      const user = await cashier();
      for (let i = 0; i < 4; i++) {
        await postLogin(server, credentials(user, wrongPin(user))).expect(401);
      }
      await postLogin(server, credentials(user)).expect(200);

      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: {
          failedPinAttempts: true,
          lockedUntil: true,
          lastLoginAt: true,
        },
      });
      expect(row).toMatchObject({ failedPinAttempts: 0, lockedUntil: null });
      expect(row.lastLoginAt).not.toBeNull();
    });
  });

  describe('AC 5: refresh rotativo y reutilización', () => {
    it('rota el par; el anterior reutilizado revoca la familia y se audita', async () => {
      const user = await cashier();
      const first = await loginNative(server, credentials(user));

      const rotated = await refreshNative(first.refreshToken).expect(200);
      expect(rotated.body).toMatchObject({
        tokenType: 'Bearer',
        expiresIn: 900,
      });
      expect(rotated.body.refreshToken).not.toBe(first.refreshToken);
      await me(rotated.body.accessToken).expect(200);

      const reused = await refreshNative(first.refreshToken).expect(401);
      expect(reused.body.errorCode).toBe('invalid_refresh_token');
      await refreshNative(rotated.body.refreshToken).expect(401);
      await vi.waitFor(
        async () =>
          expect(
            await countAudit(prisma, 'auth.refresh_token_reused', user.id),
          ).toBe(1),
        { timeout: 2000, interval: 50 },
      );
    });

    it('un token desconocido responde 401 invalid_refresh_token', async () => {
      const res = await refreshNative('a'.repeat(43)).expect(401);
      expect(res.body.errorCode).toBe('invalid_refresh_token');
    });

    it('si cambia sv, el refresh y el access token dejan de servir', async () => {
      const user = await cashier();
      const session = await loginNative(server, credentials(user));
      await prisma.user.update({
        where: { id: user.id },
        data: { sessionVersion: { increment: 1 } },
      });

      await me(session.accessToken).expect(401);
      const res = await refreshNative(session.refreshToken).expect(401);
      expect(res.body.errorCode).toBe('invalid_refresh_token');
    });
  });

  describe('AC 6: refresh web con cookie', () => {
    it('con cookie, cabecera y Origin permitido rota la cookie', async () => {
      const user = await cashier();
      const login = await postLogin(server, credentials(user), {
        web: true,
      }).expect(200);
      const cookie = refreshCookieFrom(login)!;

      const res = await refreshWeb(cookie).expect(200);

      expect(res.body.refreshToken).toBeUndefined();
      const rotated = refreshCookieFrom(res);
      expect(rotated).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(rotated).not.toBe(cookie);
    });

    it('con cookie y sin la cabecera: 403 csrf_header_required', async () => {
      const user = await cashier();
      const login = await postLogin(server, credentials(user), {
        web: true,
      }).expect(200);

      const res = await request(server)
        .post('/api/v1/auth/refresh')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', `${REFRESH_COOKIE}=${refreshCookieFrom(login)}`)
        .expect(403);

      expect(res.body.errorCode).toBe('csrf_header_required');
    });

    it('con la cabecera y Origin no permitido o ausente: 403 origin_not_allowed', async () => {
      const user = await cashier();
      const login = await postLogin(server, credentials(user), {
        web: true,
      }).expect(200);
      const cookie = `${REFRESH_COOKIE}=${refreshCookieFrom(login)}`;

      const evil = await request(server)
        .post('/api/v1/auth/refresh')
        .set('X-Cobros-Client', 'web')
        .set('Origin', 'http://evil.example')
        .set('Cookie', cookie)
        .expect(403);
      const missing = await request(server)
        .post('/api/v1/auth/refresh')
        .set('X-Cobros-Client', 'web')
        .set('Cookie', cookie)
        .expect(403);

      expect(evil.body.errorCode).toBe('origin_not_allowed');
      expect(missing.body.errorCode).toBe('origin_not_allowed');
    });

    it('una cookie inválida responde 401 y la borra', async () => {
      const res = await refreshWeb('b'.repeat(43)).expect(401);

      expect(res.body.errorCode).toBe('invalid_refresh_token');
      expect(refreshCookieLine(res)).toMatch(/Expires=Thu, 01 Jan 1970/);
    });

    it('web sin cookie: 401 invalid_refresh_token', async () => {
      const res = await request(server)
        .post('/api/v1/auth/refresh')
        .set('X-Cobros-Client', 'web')
        .set('Origin', WEB_ORIGIN)
        .expect(401);
      expect(res.body.errorCode).toBe('invalid_refresh_token');
    });
  });

  describe('logout', () => {
    it('nativo: 204, el refresh deja de servir y se audita', async () => {
      const user = await cashier();
      const session = await loginNative(server, credentials(user));

      await request(server)
        .post('/api/v1/auth/logout')
        .send({ refreshToken: session.refreshToken })
        .expect(204);

      await refreshNative(session.refreshToken).expect(401);
      await vi.waitFor(
        async () =>
          expect(await countAudit(prisma, 'auth.logout', user.id)).toBe(1),
        { timeout: 2000, interval: 50 },
      );
    });

    it('web: 204 y borra la cookie', async () => {
      const user = await cashier();
      const login = await postLogin(server, credentials(user), {
        web: true,
      }).expect(200);
      const cookie = refreshCookieFrom(login)!;

      const res = await request(server)
        .post('/api/v1/auth/logout')
        .set('X-Cobros-Client', 'web')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', `${REFRESH_COOKIE}=${cookie}`)
        .expect(204);

      expect(refreshCookieLine(res)).toMatch(/Expires=Thu, 01 Jan 1970/);
      await refreshWeb(cookie).expect(401);
    });

    it('token desconocido: 204; cookie sin cabecera: 403 csrf_header_required', async () => {
      await request(server)
        .post('/api/v1/auth/logout')
        .send({ refreshToken: 'c'.repeat(43) })
        .expect(204);
      const res = await request(server)
        .post('/api/v1/auth/logout')
        .set('Cookie', `${REFRESH_COOKIE}=${'c'.repeat(43)}`)
        .expect(403);
      expect(res.body.errorCode).toBe('csrf_header_required');
    });
  });

  describe('AC 9: restablecimiento de PIN por un administrador', () => {
    it('revoca refresh y access, el temporal obliga a cambiarlo y solo deja me/change-pin', async () => {
      const admin = await createUser(prisma, {
        organization: org,
        roles: ['admin'],
      });
      const { accessToken: adminToken } = await loginNative(
        server,
        credentials(admin),
      );
      const user = await cashier();
      const session = await loginNative(server, credentials(user));
      const temporaryPin = '470258';

      await request(server)
        .post(`/api/v1/users/${user.id}/reset-pin`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ temporaryPin })
        .expect(204);

      const refreshed = await refreshNative(session.refreshToken).expect(401);
      expect(refreshed.body.errorCode).toBe('invalid_refresh_token');
      await me(session.accessToken).expect(401);
      await postLogin(server, credentials(user)).expect(401);

      const temp = await loginNative(server, credentials(user, temporaryPin));
      expect(temp.user.mustChangePin).toBe(true);
      const users = await request(server)
        .get('/api/v1/users')
        .set('Authorization', `Bearer ${temp.accessToken}`)
        .expect(403);
      expect(users.body.errorCode).toBe('pin_change_required');
      await me(temp.accessToken).expect(200);

      const changed = await changePin(
        temp.accessToken,
        temporaryPin,
        '258046',
      ).expect(200);
      expect(changed.body.user.mustChangePin).toBe(false);
      expect(await countAudit(prisma, 'users.pin_reset', user.id)).toBe(1);
    });
  });

  describe('AC 9 (cambio obligatorio) y AC 10: cambio de PIN', () => {
    it('con mustChangePin: login lo indica, me responde y change-pin lo limpia', async () => {
      const user = await cashier({ mustChangePin: true });
      const session = await loginNative(server, credentials(user));
      expect(session.user.mustChangePin).toBe(true);
      await me(session.accessToken).expect(200);

      const res = await changePin(
        session.accessToken,
        user.pin,
        '258046',
      ).expect(200);

      expect(res.body.user.mustChangePin).toBe(false);
      expect(res.body.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await countAudit(prisma, 'auth.pin_changed', user.id)).toBe(1);
    });

    it('PIN débil o igual al actual: 400 pin_policy_violation', async () => {
      const user = await cashier();
      const { accessToken } = await loginNative(server, credentials(user));

      for (const newPin of ['111111', '123456', '987654', user.pin]) {
        const res = await changePin(accessToken, user.pin, newPin).expect(400);
        expect(res.body.errorCode).toBe('pin_policy_violation');
      }
    });

    it('PIN actual incorrecto: 400 invalid_current_pin y cuenta para el bloqueo', async () => {
      const user = await cashier();
      const { accessToken } = await loginNative(server, credentials(user));

      const res = await changePin(accessToken, wrongPin(user), '258046').expect(
        400,
      );

      expect(res.body.errorCode).toBe('invalid_current_pin');
      expect(
        await countReason('auth.login_failed', user.id, 'invalid_current_pin'),
      ).toBe(1);
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { failedPinAttempts: true },
      });
      expect(row.failedPinAttempts).toBe(1);
    });

    it('cuenta bloqueada: 403 account_locked', async () => {
      const user = await cashier();
      const { accessToken } = await loginNative(server, credentials(user));
      for (let i = 0; i < 5; i++) {
        await postLogin(server, credentials(user, wrongPin(user))).expect(401);
      }

      // El bloqueo por login no cierra la sesión abierta.
      await me(accessToken).expect(200);
      const res = await changePin(accessToken, user.pin, '258046').expect(403);
      expect(res.body.errorCode).toBe('account_locked');
    });

    it('el 5.º PIN actual incorrecto responde 403 account_locked y cierra las sesiones', async () => {
      const user = await cashier();
      const session = await loginNative(server, credentials(user));
      const other = await loginNative(server, credentials(user));
      for (let i = 0; i < 4; i++) {
        const res = await changePin(
          session.accessToken,
          wrongPin(user),
          '258046',
        ).expect(400);
        expect(res.body.errorCode).toBe('invalid_current_pin');
      }
      await me(session.accessToken).expect(200);

      const fifth = await changePin(
        session.accessToken,
        wrongPin(user),
        '258046',
      ).expect(403);

      expect(fifth.body.errorCode).toBe('account_locked');
      await me(session.accessToken).expect(401);
      await me(other.accessToken).expect(401);
      await refreshNative(session.refreshToken).expect(401);
      await refreshNative(other.refreshToken).expect(401);
      expect(await countAudit(prisma, 'auth.account_locked', user.id)).toBe(1);
      expect(
        await countReason('auth.login_failed', user.id, 'invalid_current_pin'),
      ).toBe(5);
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { failedPinAttempts: true, lockedUntil: true },
      });
      expect(row.failedPinAttempts).toBe(5);
      expect(row.lockedUntil).not.toBeNull();
      await postLogin(server, credentials(user)).expect(401);
    });

    it('correcto: tokens nuevos, el access anterior deja de servir y last_login_at no cambia', async () => {
      const user = await cashier();
      const session = await loginNative(server, credentials(user));
      const before = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lastLoginAt: true },
      });

      const res = await changePin(
        session.accessToken,
        user.pin,
        '258046',
      ).expect(200);

      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lastLoginAt: true, pinChangedAt: true },
      });
      expect(after.lastLoginAt).toEqual(before.lastLoginAt);
      expect(after.pinChangedAt).not.toBeNull();
      await me(session.accessToken).expect(401);
      await refreshNative(session.refreshToken).expect(401);
      await me(res.body.accessToken).expect(200);
      await postLogin(server, credentials(user)).expect(401);
      await postLogin(server, credentials(user, '258046')).expect(200);
    });

    it('web: cookie nueva y sin refresh en el cuerpo', async () => {
      const user = await cashier();
      const { accessToken } = await loginNative(server, credentials(user));

      const res = await changePin(accessToken, user.pin, '258046')
        .set('X-Cobros-Client', 'web')
        .set('Origin', WEB_ORIGIN)
        .expect(200);

      expect(res.body.refreshToken).toBeUndefined();
      expect(refreshCookieFrom(res)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });
  });
});
