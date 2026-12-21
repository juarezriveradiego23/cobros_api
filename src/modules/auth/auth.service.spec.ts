import { Logger, UnauthorizedException } from '@nestjs/common';
import {
  RefreshTokenError,
  type AuthenticationEvents,
  type RefreshTokenMapOptions,
  type TokenService,
} from '@nestjs/authentication';
import type { Response } from 'express';
import { Subject } from 'rxjs';
import type { AppConfig } from '../../config/app-config.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { AuthService } from './auth.service.js';
import type { PinAttemptService } from './pin/pin-attempts.service.js';
import type { PinHasher } from './pin/pin-hasher.js';

const CLAIMS = { org: 'org-1', sv: 3, amr: ['pin'] };

function activeUser(overrides: Record<string, unknown> = {}) {
  return {
    status: 'active',
    sessionVersion: 3,
    organization: { status: 'active' },
    ...overrides,
  };
}

describe('AuthService.refresh', () => {
  const prisma = { user: { findUnique: vi.fn() } };
  /** TokenService falso: invoca el mapper como el paquete, con (claims, userId). */
  const tokens = {
    refresh: vi.fn(async (_token: string, options?: RefreshTokenMapOptions) => {
      const mapped = await options!.claims!(structuredClone(CLAIMS), 'user-id');
      mappedClaims = mapped;
      return { accessToken: 'access', refreshToken: 'next', expiresIn: 900 };
    }),
  };
  const config = {
    get: (key: string) =>
      ({ AUTH_COOKIE_SECURE: true, JWT_REFRESH_TTL: '7d' })[key],
    isDevelopment: false,
  };
  let mappedClaims: Record<string, unknown> | undefined;
  let service: AuthService;
  let res: {
    cookie: ReturnType<typeof vi.fn>;
    clearCookie: ReturnType<typeof vi.fn>;
  };

  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mappedClaims = undefined;
    res = { cookie: vi.fn(), clearCookie: vi.fn() };
    service = new AuthService(
      prisma as unknown as PrismaService,
      tokens as unknown as TokenService,
      { events$: new Subject() } as unknown as AuthenticationEvents,
      {} as PinHasher,
      {} as PinAttemptService,
      {} as AuditService,
      config as unknown as AppConfig,
    );
  });

  async function expectInvalidRefresh(promise: Promise<unknown>) {
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      statusCode: 401,
      errorCode: 'invalid_refresh_token',
    });
  }

  it('RefreshTokenError en web: 401 invalid_refresh_token y borra la cookie del res recibido', async () => {
    tokens.refresh.mockRejectedValueOnce(new RefreshTokenError('reused'));

    await expectInvalidRefresh(
      service.refresh('token', 'web', res as unknown as Response),
    );

    expect(res.clearCookie).toHaveBeenCalledOnce();
    expect(res.clearCookie).toHaveBeenCalledWith(
      '__Secure-cobros_rt',
      expect.objectContaining({ path: '/api/v1/auth', httpOnly: true }),
    );
  });

  it('RefreshTokenError en nativo: 401 sin tocar cookies', async () => {
    tokens.refresh.mockRejectedValueOnce(new RefreshTokenError('expired'));

    await expectInvalidRefresh(
      service.refresh('token', 'native', res as unknown as Response),
    );

    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('checkFamily busca al usuario por el segundo argumento del mapper', async () => {
    prisma.user.findUnique.mockResolvedValue(activeUser());

    await service.refresh('token', 'native', res as unknown as Response);

    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'user-id' } }),
    );
  });

  it.each([
    ['usuario inactivo', activeUser({ status: 'inactive' })],
    [
      'organización suspendida',
      activeUser({ organization: { status: 'suspended' } }),
    ],
    ['sv distinto', activeUser({ sessionVersion: 4 })],
    ['usuario inexistente', null],
  ])('%s: el mismo 401 y la cookie borrada en web', async (_name, user) => {
    prisma.user.findUnique.mockResolvedValue(user);

    await expectInvalidRefresh(
      service.refresh('token', 'web', res as unknown as Response),
    );

    expect(res.clearCookie).toHaveBeenCalledOnce();
    expect(mappedClaims).toBeUndefined();
  });

  it('con todo correcto devuelve los claims sin cambios', async () => {
    prisma.user.findUnique.mockResolvedValue(activeUser());
    const current = structuredClone(CLAIMS);

    const result = await service.checkFamily(current, 'user-id');

    expect(result).toBe(current);
    expect(result).toEqual(CLAIMS);
  });

  it('en web pone la cookie nueva y no devuelve el refresh en el cuerpo', async () => {
    prisma.user.findUnique.mockResolvedValue(activeUser());

    const body = await service.refresh(
      'token',
      'web',
      res as unknown as Response,
    );

    expect(mappedClaims).toEqual(CLAIMS);
    expect(body).toEqual({
      accessToken: 'access',
      tokenType: 'Bearer',
      expiresIn: 900,
    });
    expect(res.cookie).toHaveBeenCalledWith(
      '__Secure-cobros_rt',
      'next',
      expect.objectContaining({ maxAge: 604_800_000 }),
    );
  });
});
