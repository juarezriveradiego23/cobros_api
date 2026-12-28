import {
  ForbiddenException,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import type { Permission } from '../authz/permissions.js';
import type { AuthUser } from './auth-user.js';
import type { PinAttemptService } from './pin/pin-attempts.service.js';
import type { PinHasher } from './pin/pin-hasher.js';
import {
  SupervisorAuthService,
  type SupervisorVerifyInput,
} from './supervisor-auth.service.js';

const OPERATOR: AuthUser = {
  id: 'cajero-1',
  organizationId: 'org-1',
  username: 'cajero',
  sessionVersion: 1,
  mustChangePin: false,
  branchId: null,
  roleCodes: ['cashier'],
  permissions: new Set<Permission>(['sales.create']),
};

const SUPERVISOR = {
  id: 'gerente-1',
  username: 'gerente',
  status: 'active',
  mustChangePin: false,
  pinHash: '$argon2id$hash',
};

describe('SupervisorAuthService.verify (design §4.1)', () => {
  const prisma = {
    user: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
  };
  const hasher = { verify: vi.fn(), dummyVerify: vi.fn() };
  const attempts = { reserve: vi.fn(), clearAttempts: vi.fn() };
  const audit = { record: vi.fn() };
  let service: SupervisorAuthService;

  const input = (
    overrides: Partial<SupervisorVerifyInput> = {},
  ): SupervisorVerifyInput => ({
    organizationId: 'org-1',
    operator: OPERATOR,
    username: 'gerente',
    pin: '135790',
    permission: 'sales.authorize_discount',
    context: { ip: '127.0.0.1', userAgent: 'vitest' },
    ...overrides,
  });

  const audited = () =>
    audit.record.mock.calls.map(([entry]) => entry as AuditEntry);

  async function expectGeneric(promise: Promise<unknown>) {
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error).not.toBeInstanceOf(UnauthorizedException);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({
      statusCode: 403,
      errorCode: 'invalid_supervisor_credentials',
      message:
        'Usuario o PIN del supervisor incorrectos. Después de 5 intentos fallidos la cuenta se bloquea 15 minutos.',
    });
  }

  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue(SUPERVISOR);
    prisma.$queryRaw.mockResolvedValue([{ allowed: true }]);
    hasher.verify.mockResolvedValue(true);
    hasher.dummyVerify.mockResolvedValue(false);
    attempts.reserve.mockResolvedValue({
      failedPinAttempts: 1,
      lockedUntil: null,
    });
    attempts.clearAttempts.mockResolvedValue(undefined);
    audit.record.mockResolvedValue(undefined);
    service = new SupervisorAuthService(
      prisma as unknown as PrismaService,
      hasher as unknown as PinHasher,
      attempts as unknown as PinAttemptService,
      audit as unknown as AuditService,
    );
  });

  it('correcto: limpia el contador y devuelve { id, username }, sin auditoría', async () => {
    await expect(service.verify(input())).resolves.toEqual({
      id: 'gerente-1',
      username: 'gerente',
    });
    expect(attempts.reserve).toHaveBeenCalledWith('gerente-1');
    expect(hasher.verify).toHaveBeenCalledWith('135790', '$argon2id$hash');
    expect(attempts.clearAttempts).toHaveBeenCalledWith('gerente-1');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('consulta el permiso pedido en los roles del supervisor', async () => {
    await service.verify(input({ permission: 'sales.cancel' }));
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(strings.join('?')).toContain('role_permissions');
    expect(values).toEqual(['org-1', 'gerente-1', 'sales.cancel']);
  });

  it.each([
    ['unknown_user', () => prisma.user.findUnique.mockResolvedValue(null)],
    [
      'inactive',
      () =>
        prisma.user.findUnique.mockResolvedValue({
          ...SUPERVISOR,
          status: 'inactive',
        }),
    ],
    [
      'pin_change_pending',
      () =>
        prisma.user.findUnique.mockResolvedValue({
          ...SUPERVISOR,
          mustChangePin: true,
        }),
    ],
    [
      'not_allowed',
      () => prisma.$queryRaw.mockResolvedValue([{ allowed: false }]),
    ],
    [
      'not_allowed',
      () =>
        prisma.user.findUnique.mockResolvedValue({
          ...SUPERVISOR,
          id: OPERATOR.id,
        }),
    ],
  ] as const)(
    '%s: no cuenta intento, mismo tiempo (dummyVerify), audita y 403 genérico',
    async (reason, arrange) => {
      arrange();
      await expectGeneric(service.verify(input()));
      expect(attempts.reserve).not.toHaveBeenCalled();
      expect(hasher.verify).not.toHaveBeenCalled();
      expect(hasher.dummyVerify).toHaveBeenCalledWith('135790');
      expect(attempts.clearAttempts).not.toHaveBeenCalled();
      expect(audited()).toEqual([
        expect.objectContaining({
          organizationId: 'org-1',
          actorUserId: OPERATOR.id,
          action: 'sales.supervisor_auth_failed',
          entityType: 'user',
          metadata: expect.objectContaining({
            reason,
            supervisorUsername: 'gerente',
          }),
        }),
      ]);
    },
  );

  it('cuenta bloqueada: reserve null → dummyVerify, auditoría locked, 403', async () => {
    attempts.reserve.mockResolvedValue(null);
    await expectGeneric(service.verify(input()));
    expect(hasher.verify).not.toHaveBeenCalled();
    expect(hasher.dummyVerify).toHaveBeenCalled();
    expect(audited()).toEqual([
      expect.objectContaining({
        action: 'sales.supervisor_auth_failed',
        entityId: 'gerente-1',
        metadata: expect.objectContaining({ reason: 'locked' }),
      }),
    ]);
  });

  it('PIN incorrecto: cuenta el intento y audita invalid_pin con attempts', async () => {
    hasher.verify.mockResolvedValue(false);
    attempts.reserve.mockResolvedValue({
      failedPinAttempts: 3,
      lockedUntil: null,
    });
    await expectGeneric(service.verify(input()));
    expect(attempts.reserve).toHaveBeenCalledWith('gerente-1');
    expect(attempts.clearAttempts).not.toHaveBeenCalled();
    expect(audited()).toEqual([
      expect.objectContaining({
        action: 'sales.supervisor_auth_failed',
        actorUserId: OPERATOR.id,
        entityId: 'gerente-1',
        metadata: expect.objectContaining({
          reason: 'invalid_pin',
          attempts: 3,
        }),
      }),
    ]);
  });

  it('el intento que bloquea además audita auth.account_locked via supervisor', async () => {
    const lockedUntil = new Date('2026-12-28T12:15:00.000Z');
    hasher.verify.mockResolvedValue(false);
    attempts.reserve.mockResolvedValue({ failedPinAttempts: 5, lockedUntil });
    await expectGeneric(service.verify(input()));
    expect(audited().map((entry) => entry.action)).toEqual([
      'sales.supervisor_auth_failed',
      'auth.account_locked',
    ]);
    expect(audited()[1]).toMatchObject({
      entityId: 'gerente-1',
      metadata: { lockedUntil, via: 'supervisor' },
    });
  });

  it('el PIN no aparece en la auditoría', async () => {
    hasher.verify.mockResolvedValue(false);
    await expectGeneric(service.verify(input()));
    expect(JSON.stringify(audited())).not.toContain('135790');
  });

  it('si la auditoría falla, la respuesta sigue siendo el 403 genérico', async () => {
    hasher.verify.mockResolvedValue(false);
    audit.record.mockRejectedValue(new Error('bd caída'));
    await expectGeneric(service.verify(input()));
  });
});
