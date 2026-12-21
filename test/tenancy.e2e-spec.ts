import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { loginNative } from './support/auth.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';

// AC 8 (AC-014) y R6: el administrador de B no ve ni toca nada de A.
describe('Aislamiento entre organizaciones (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let orgA: TestOrganization;
  let orgB: TestOrganization;
  let userA: TestUser;
  let tokenB: string;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    orgA = await createOrganization(prisma);
    orgB = await createOrganization(prisma);
    userA = await createUser(prisma, {
      organization: orgA,
      roles: ['cashier'],
    });
    const adminB = await createUser(prisma, {
      organization: orgB,
      roles: ['admin'],
    });
    tokenB = (
      await loginNative(server, {
        organizationCode: orgB.code,
        username: adminB.username,
        pin: adminB.pin,
      })
    ).accessToken;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const asB = () => ({ Authorization: `Bearer ${tokenB}` });

  function newUserBody(overrides: Record<string, unknown>) {
    const suffix = uniqueSuffix();
    return {
      username: `cruzado-${suffix}`,
      temporaryPin: '258046',
      firstName: 'Cruzado',
      lastName: 'Prueba',
      employeeNumber: `X-${suffix}`,
      branchId: orgB.branchId,
      roleIds: [orgB.roleIds.cashier],
      ...overrides,
    };
  }

  it('404 user_not_found en GET, PATCH, deactivate, reactivate y reset-pin sobre un usuario de A', async () => {
    const id = userA.id;
    const responses = await Promise.all([
      request(server).get(`/api/v1/users/${id}`).set(asB()),
      request(server)
        .patch(`/api/v1/users/${id}`)
        .set(asB())
        .send({ firstName: 'Intruso' }),
      request(server).post(`/api/v1/users/${id}/deactivate`).set(asB()),
      request(server).post(`/api/v1/users/${id}/reactivate`).set(asB()),
      request(server)
        .post(`/api/v1/users/${id}/reset-pin`)
        .set(asB())
        .send({ temporaryPin: '470258' }),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.body.errorCode).toBe('user_not_found');
    }
    const row = await prisma.user.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        mustChangePin: true,
        sessionVersion: true,
        employee: { select: { firstName: true } },
      },
    });
    expect(row).toEqual({
      status: 'active',
      mustChangePin: false,
      sessionVersion: 1,
      employee: { firstName: 'Prueba' },
    });
  });

  it('GET /users de B no incluye usuarios de A', async () => {
    const all = await request(server)
      .get('/api/v1/users')
      .query({ pageSize: 100 })
      .set(asB())
      .expect(200);
    const search = await request(server)
      .get('/api/v1/users')
      .query({ search: userA.username })
      .set(asB())
      .expect(200);

    const ids = all.body.items.map((u: { id: string }) => u.id);
    expect(ids.length).toBe(all.body.total);
    expect(ids).not.toContain(userA.id);
    expect(search.body).toMatchObject({ items: [], total: 0 });
  });

  it('crear en B con un rol o una sucursal de A: 400 invalid_role / invalid_branch', async () => {
    const role = await request(server)
      .post('/api/v1/users')
      .set(asB())
      .send(newUserBody({ roleIds: [orgA.roleIds.cashier] }))
      .expect(400);
    const branch = await request(server)
      .post('/api/v1/users')
      .set(asB())
      .send(newUserBody({ branchId: orgA.branchId }))
      .expect(400);

    expect(role.body.errorCode).toBe('invalid_role');
    expect(branch.body.errorCode).toBe('invalid_branch');
  });

  it('PATCH en B con un rol o una sucursal de A: 400 invalid_role / invalid_branch', async () => {
    const created = await request(server)
      .post('/api/v1/users')
      .set(asB())
      .send(newUserBody({}))
      .expect(201);
    const id = created.body.id;

    const role = await request(server)
      .patch(`/api/v1/users/${id}`)
      .set(asB())
      .send({ roleIds: [orgA.roleIds.cashier] })
      .expect(400);
    const branch = await request(server)
      .patch(`/api/v1/users/${id}`)
      .set(asB())
      .send({ branchId: orgA.branchId })
      .expect(400);

    expect(role.body.errorCode).toBe('invalid_role');
    expect(branch.body.errorCode).toBe('invalid_branch');
  });

  it('R6: los ids de GET /roles y GET /branches de B no contienen ids de A', async () => {
    const roles = await request(server)
      .get('/api/v1/roles')
      .set(asB())
      .expect(200);
    const branches = await request(server)
      .get('/api/v1/branches')
      .set(asB())
      .expect(200);

    const roleIds: string[] = roles.body.map((r: { id: string }) => r.id);
    const branchIds: string[] = branches.body.map((b: { id: string }) => b.id);
    for (const id of Object.values(orgA.roleIds)) {
      expect(roleIds).not.toContain(id);
    }
    expect(branchIds).not.toContain(orgA.branchId);
    expect(roleIds.sort()).toEqual(Object.values(orgB.roleIds).sort());
    expect(branchIds).toEqual([orgB.branchId]);
  });
});
