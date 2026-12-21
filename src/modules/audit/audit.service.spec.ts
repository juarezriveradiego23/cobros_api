import type { PrismaService } from '../../database/prisma.service.js';
import { AuditService, USER_AGENT_MAX_LENGTH } from './audit.service.js';

describe('AuditService', () => {
  const prisma = { auditLog: { create: vi.fn() } };
  const service = new AuditService(prisma as unknown as PrismaService);
  const entry = {
    organizationId: 'org-1',
    action: 'auth.login_failed',
    entityType: 'user',
    entityId: 'user-1',
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('trunca el user agent a 200 caracteres', async () => {
    await service.record({ ...entry, userAgent: 'x'.repeat(500) });

    const data = prisma.auditLog.create.mock.calls[0][0].data;
    expect(data.userAgent).toHaveLength(USER_AGENT_MAX_LENGTH);
  });

  it('usa la transacción cuando se pasa', async () => {
    const tx = { auditLog: { create: vi.fn() } };

    await service.record(entry, tx as never);

    expect(tx.auditLog.create).toHaveBeenCalledOnce();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('no guarda claves de secretos en metadata', async () => {
    await service.record({
      ...entry,
      metadata: {
        reason: 'invalid_pin',
        attempts: 2,
        pin: '135790',
        newPin: '135790',
        pinHash: '$argon2id$...',
        refreshToken: 'abc',
      },
    });

    const data = prisma.auditLog.create.mock.calls[0][0].data;
    expect(data.metadata).toEqual({ reason: 'invalid_pin', attempts: 2 });
    expect(data.ip).toBeNull();
    expect(data.actorUserId).toBeNull();
  });
});
