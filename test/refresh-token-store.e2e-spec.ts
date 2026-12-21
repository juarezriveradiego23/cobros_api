import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import {
  RefreshTokenError,
  TokenService,
  type RefreshTokenRecord,
} from '@nestjs/authentication';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaRefreshTokenStore } from '../src/modules/auth/prisma-refresh-token.store.js';
import { createTestApp } from './support/app.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';

// C.11: los casos del contrato de RefreshTokenStore que importan, contra
// PostgreSQL (la suite del paquete genera userId que la FK uuid rechaza).
describe('PrismaRefreshTokenStore (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let store: PrismaRefreshTokenStore;
  let tokens: TokenService;
  let org: TestOrganization;
  let user: TestUser;

  const HOUR = 3_600_000;
  const randomId = () => randomBytes(32).toString('base64url');

  function record(
    familyId: string,
    overrides: Partial<RefreshTokenRecord> = {},
  ): RefreshTokenRecord {
    const now = Date.now();
    return {
      id: randomId(),
      familyId,
      userId: user.id,
      createdAt: new Date(now),
      expiresAt: new Date(now + HOUR),
      familyExpiresAt: new Date(now + 24 * HOUR),
      claims: { org: org.id, sv: 1, amr: ['pin'] },
      ...overrides,
    };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    store = app.get(PrismaRefreshTokenStore);
    tokens = app.get(TokenService);
    org = await createOrganization(prisma);
  });

  beforeEach(async () => {
    user = await createUser(prisma, { organization: org, roles: ['cashier'] });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('guarda y lee sin null en los opcionales', async () => {
    const saved = record(randomId());
    await store.saveRefreshToken(saved);

    const read = await store.getRefreshToken(saved.id);

    expect(read).toEqual(saved);
    expect(read).not.toHaveProperty('usedAt');
    expect(await store.getRefreshToken(randomId())).toBeUndefined();
  });

  it('sin claims.org no guarda', async () => {
    await expect(
      store.saveRefreshToken(record(randomId(), { claims: { sv: 1 } })),
    ).rejects.toThrow('claims.org');
  });

  it('markRefreshTokenUsed gana una sola vez con 5 llamadas en paralelo', async () => {
    const saved = record(randomId());
    await store.saveRefreshToken(saved);
    const at = new Date();

    const results = await Promise.all(
      Array.from({ length: 5 }, () => store.markRefreshTokenUsed(saved.id, at)),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await store.getRefreshToken(saved.id))?.usedAt).toEqual(at);
  });

  it('una familia revocada sigue revocada para tokens guardados después', async () => {
    const familyId = randomId();
    await store.saveRefreshToken(record(familyId));
    expect(await store.isRefreshTokenFamilyRevoked(familyId)).toBe(false);

    await store.revokeRefreshTokenFamily(familyId);
    await store.saveRefreshToken(record(familyId));

    expect(await store.isRefreshTokenFamilyRevoked(familyId)).toBe(true);
  });

  it('revokeUserRefreshTokens cubre todas las familias actuales del usuario', async () => {
    const families = [randomId(), randomId()];
    for (const familyId of families) {
      await store.saveRefreshToken(record(familyId));
    }

    await store.revokeUserRefreshTokens(user.id);
    const later = randomId();
    await store.saveRefreshToken(record(later));

    for (const familyId of families) {
      expect(await store.isRefreshTokenFamilyRevoked(familyId)).toBe(true);
    }
    expect(await store.isRefreshTokenFamilyRevoked(later)).toBe(false);
  });

  it('al guardar borra las familias vencidas', async () => {
    const expired = record(randomId(), {
      createdAt: new Date(Date.now() - 48 * HOUR),
      expiresAt: new Date(Date.now() - 47 * HOUR),
      familyExpiresAt: new Date(Date.now() - HOUR),
    });
    await store.saveRefreshToken(expired);

    await store.saveRefreshToken(record(randomId()));

    expect(await store.getRefreshToken(expired.id)).toBeUndefined();
  });

  it('5 refresh en paralelo del mismo token: uno aceptado y la familia revocada', async () => {
    const issued = await tokens.issue(user.id, {
      claims: { org: org.id, sv: 1, amr: ['pin'] },
    });

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => tokens.refresh(issued.refreshToken)),
    );

    const accepted = results.filter((r) => r.status === 'fulfilled');
    expect(accepted).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(r.reason).toBeInstanceOf(RefreshTokenError);
      }
    }
    const successor = (
      accepted[0] as PromiseFulfilledResult<{ refreshToken: string }>
    ).value.refreshToken;
    await expect(tokens.refresh(successor)).rejects.toBeInstanceOf(
      RefreshTokenError,
    );
  });
});
