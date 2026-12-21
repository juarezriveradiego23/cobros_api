import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { ALL_PERMISSIONS } from '../src/modules/authz/permissions.js';
import { createTestApp } from './support/app.js';
import { loginNative, postLogin } from './support/auth.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';

// AC 7 y 11 de design.md, CRUD de usuarios, R1 (409 por nombre de
// restricción) y R4 (UuidParamPipe).
describe('Usuarios (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let admin: TestUser;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    admin = await createUser(prisma, { organization: org, roles: ['admin'] });
    adminToken = await tokenFor(org, admin);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function tokenFor(
    organization: TestOrganization,
    user: TestUser,
  ): Promise<string> {
    const session = await loginNative(server, {
      organizationCode: organization.code,
      username: user.username,
      pin: user.pin,
    });
    return session.accessToken;
  }

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  function newUserBody(overrides: Record<string, unknown> = {}) {
    const suffix = uniqueSuffix();
    return {
      username: `nuevo-${suffix}`,
      temporaryPin: '258046',
      firstName: 'Ana',
      lastName: 'López',
      employeeNumber: `N-${suffix}`,
      branchId: org.branchId,
      roleIds: [org.roleIds.cashier],
      ...overrides,
    };
  }

  function createViaApi(token: string, body: Record<string, unknown>) {
    return request(server).post('/api/v1/users').set(auth(token)).send(body);
  }

  describe('AC 7: un Cajero no administra usuarios', () => {
    it('403 permission_denied en GET/POST /users, reset-pin, GET /roles y GET /branches', async () => {
      const cashier = await createUser(prisma, {
        organization: org,
        roles: ['cashier'],
      });
      const other = await createUser(prisma, {
        organization: org,
        roles: ['cashier'],
      });
      const token = await tokenFor(org, cashier);

      const responses = await Promise.all([
        request(server).get('/api/v1/users').set(auth(token)),
        createViaApi(token, newUserBody()),
        request(server)
          .post(`/api/v1/users/${other.id}/reset-pin`)
          .set(auth(token))
          .send({ temporaryPin: '258046' }),
        request(server).get('/api/v1/roles').set(auth(token)),
        request(server).get('/api/v1/branches').set(auth(token)),
      ]);

      for (const res of responses) {
        expect(res.status).toBe(403);
        expect(res.body.errorCode).toBe('permission_denied');
      }
    });

    it('sin token: 401', async () => {
      await request(server).get('/api/v1/users').expect(401);
      await request(server).get('/api/v1/roles').expect(401);
      await request(server).get('/api/v1/branches').expect(401);
    });
  });

  describe('roles y sucursales', () => {
    it('GET /roles devuelve los roles de sistema con sus permisos', async () => {
      const res = await request(server)
        .get('/api/v1/roles')
        .set(auth(adminToken))
        .expect(200);

      expect(res.body.map((r: { code: string }) => r.code)).toEqual([
        'admin',
        'cashier',
        'manager',
        'warehouse_keeper',
      ]);
      const adminRole = res.body.find(
        (r: { code: string }) => r.code === 'admin',
      );
      expect(adminRole).toMatchObject({
        id: org.roleIds.admin,
        name: 'Administrador',
        isSystem: true,
        permissions: [...ALL_PERMISSIONS].sort(),
      });
      expect(typeof adminRole.description).toBe('string');
    });

    it('GET /branches devuelve solo las activas', async () => {
      const inactive = await prisma.branch.create({
        data: {
          organizationId: org.id,
          code: `cerrada-${uniqueSuffix()}`,
          name: 'Cerrada',
          isActive: false,
        },
      });

      const res = await request(server)
        .get('/api/v1/branches')
        .set(auth(adminToken))
        .expect(200);

      expect(res.body).toEqual([
        { id: org.branchId, code: 'matriz', name: 'Matriz' },
      ]);
      expect(res.body.map((b: { id: string }) => b.id)).not.toContain(
        inactive.id,
      );
    });
  });

  describe('alta', () => {
    it('201 con mustChangePin, empleado y roles; sin pinHash; se audita', async () => {
      const body = newUserBody({ username: ` Nuevo-${uniqueSuffix()} ` });

      const res = await createViaApi(adminToken, body).expect(201);

      expect(res.body).toMatchObject({
        username: body.username.trim().toLowerCase(),
        status: 'active',
        mustChangePin: true,
        firstName: 'Ana',
        lastName: 'López',
        employeeNumber: body.employeeNumber,
        branch: { id: org.branchId, name: 'Matriz' },
        roles: [{ id: org.roleIds.cashier, code: 'cashier', name: 'Cajero' }],
        lockedUntil: null,
        lastLoginAt: null,
        deactivatedAt: null,
      });
      expect(res.body.createdAt).toEqual(expect.any(String));
      expect(res.body.updatedAt).toEqual(expect.any(String));
      expect(JSON.stringify(res.body)).not.toMatch(/pinHash|argon2/);
      expect(await countAudit(prisma, 'users.created', res.body.id)).toBe(1);
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: res.body.id },
        select: {
          createdById: true,
          employee: { select: { createdById: true } },
        },
      });
      expect(row).toEqual({
        createdById: admin.id,
        employee: { createdById: admin.id },
      });

      const login = await postLogin(server, {
        organizationCode: org.code,
        username: res.body.username,
        pin: body.temporaryPin,
      }).expect(200);
      expect(login.body.user.mustChangePin).toBe(true);
    });

    it("R1: 'Ana' y luego 'ana' -> 409 username_taken", async () => {
      await createViaApi(adminToken, newUserBody({ username: 'Ana' })).expect(
        201,
      );

      const res = await createViaApi(
        adminToken,
        newUserBody({ username: 'ana' }),
      ).expect(409);

      expect(res.body.errorCode).toBe('username_taken');
    });

    it('R1: número de empleado repetido -> 409 employee_number_taken', async () => {
      const first = newUserBody();
      await createViaApi(adminToken, first).expect(201);

      const res = await createViaApi(
        adminToken,
        newUserBody({ employeeNumber: first.employeeNumber }),
      ).expect(409);

      expect(res.body.errorCode).toBe('employee_number_taken');
    });

    it('PIN temporal débil: 400 pin_policy_violation', async () => {
      const res = await createViaApi(
        adminToken,
        newUserBody({ temporaryPin: '123456' }),
      ).expect(400);
      expect(res.body.errorCode).toBe('pin_policy_violation');
    });

    it('sucursal o rol inexistentes: 400 invalid_branch / invalid_role', async () => {
      const missing = '00000000-0000-7000-8000-000000000000';
      const branch = await createViaApi(
        adminToken,
        newUserBody({ branchId: missing }),
      ).expect(400);
      const role = await createViaApi(
        adminToken,
        newUserBody({ roleIds: [missing] }),
      ).expect(400);

      expect(branch.body.errorCode).toBe('invalid_branch');
      expect(role.body.errorCode).toBe('invalid_role');
    });

    it('formato inválido o campos extra: 400 validation_failed', async () => {
      for (const body of [
        newUserBody({ roleIds: [] }),
        newUserBody({ username: 'a' }),
        newUserBody({ temporaryPin: '12345' }),
        newUserBody({ organizationId: org.id }),
      ]) {
        const res = await createViaApi(adminToken, body).expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
    });
  });

  describe('consulta', () => {
    it('R4: GET /users/abc -> 400 validation_failed', async () => {
      const res = await request(server)
        .get('/api/v1/users/abc')
        .set(auth(adminToken))
        .expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    });

    it('GET /users/:id inexistente: 404 user_not_found', async () => {
      const res = await request(server)
        .get('/api/v1/users/00000000-0000-7000-8000-000000000000')
        .set(auth(adminToken))
        .expect(404);
      expect(res.body.errorCode).toBe('user_not_found');
    });

    it('lista con búsqueda, filtro de estado y paginación', async () => {
      const tag = uniqueSuffix();
      const created = [];
      for (const n of [1, 2, 3]) {
        const res = await createViaApi(
          adminToken,
          newUserBody({ username: `lista-${tag}-${n}`, lastName: `Ap${tag}` }),
        ).expect(201);
        created.push(res.body);
      }

      const page1 = await request(server)
        .get('/api/v1/users')
        .query({ search: tag, pageSize: 2 })
        .set(auth(adminToken))
        .expect(200);
      const page2 = await request(server)
        .get('/api/v1/users')
        .query({ search: `ap${tag}`, pageSize: 2, page: 2 })
        .set(auth(adminToken))
        .expect(200);
      const inactive = await request(server)
        .get('/api/v1/users')
        .query({ search: tag, status: 'inactive' })
        .set(auth(adminToken))
        .expect(200);

      expect(page1.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect(page1.body.items.map((u: { id: string }) => u.id)).toEqual([
        created[0].id,
        created[1].id,
      ]);
      expect(page2.body.items.map((u: { id: string }) => u.id)).toEqual([
        created[2].id,
      ]);
      expect(inactive.body).toMatchObject({ items: [], total: 0 });
      expect(page1.body.items[0]).not.toHaveProperty('createdAt');
      expect(JSON.stringify(page1.body)).not.toMatch(/pinHash|argon2/);
    });

    it('la búsqueda trata % y _ como texto', async () => {
      const res = await request(server)
        .get('/api/v1/users')
        .query({ search: '%' })
        .set(auth(adminToken))
        .expect(200);
      expect(res.body.total).toBe(0);
    });

    it('query inválida: 400 validation_failed', async () => {
      for (const query of [
        { pageSize: 0 },
        { pageSize: 101 },
        { page: 'abc' },
        { status: 'foo' },
      ]) {
        const res = await request(server)
          .get('/api/v1/users')
          .query(query)
          .set(auth(adminToken))
          .expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
    });
  });

  describe('edición', () => {
    it('datos y roles; se audita cada cosa', async () => {
      const created = await createViaApi(adminToken, newUserBody()).expect(201);
      const id = created.body.id;

      const res = await request(server)
        .patch(`/api/v1/users/${id}`)
        .set(auth(adminToken))
        .send({ firstName: ' Berta ', roleIds: [org.roleIds.warehouse_keeper] })
        .expect(200);

      expect(res.body).toMatchObject({
        firstName: 'Berta',
        roles: [{ code: 'warehouse_keeper' }],
      });
      expect(await countAudit(prisma, 'users.updated', id)).toBe(1);
      expect(await countAudit(prisma, 'users.roles_changed', id)).toBe(1);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'users.roles_changed', entityId: id },
        select: { metadata: true },
      });
      expect(audit.metadata).toEqual({
        before: ['cashier'],
        after: ['warehouse_keeper'],
      });
    });

    it('número de empleado de otro: 409 employee_number_taken', async () => {
      const a = await createViaApi(adminToken, newUserBody()).expect(201);
      const b = await createViaApi(adminToken, newUserBody()).expect(201);

      const res = await request(server)
        .patch(`/api/v1/users/${b.body.id}`)
        .set(auth(adminToken))
        .send({ employeeNumber: a.body.employeeNumber })
        .expect(409);

      expect(res.body.errorCode).toBe('employee_number_taken');
    });

    it('PATCH {} y roleIds [] -> 400 validation_failed', async () => {
      const created = await createViaApi(adminToken, newUserBody()).expect(201);
      for (const body of [{}, { roleIds: [] }]) {
        const res = await request(server)
          .patch(`/api/v1/users/${created.body.id}`)
          .set(auth(adminToken))
          .send(body)
          .expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
    });
  });

  describe('baja, reactivación y restablecimiento', () => {
    it('desactivar revoca sesiones; reactivar limpia deactivated_*; ambas idempotentes', async () => {
      const user = await createUser(prisma, {
        organization: org,
        roles: ['cashier'],
      });
      const session = await loginNative(server, {
        organizationCode: org.code,
        username: user.username,
        pin: user.pin,
      });

      const off = await request(server)
        .post(`/api/v1/users/${user.id}/deactivate`)
        .set(auth(adminToken))
        .expect(200);
      expect(off.body.status).toBe('inactive');
      expect(off.body.deactivatedAt).toEqual(expect.any(String));
      await request(server)
        .get('/api/v1/auth/me')
        .set(auth(session.accessToken))
        .expect(401);
      await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: session.refreshToken })
        .expect(401);
      await request(server)
        .post(`/api/v1/users/${user.id}/deactivate`)
        .set(auth(adminToken))
        .expect(200);
      expect(await countAudit(prisma, 'users.deactivated', user.id)).toBe(1);

      const on = await request(server)
        .post(`/api/v1/users/${user.id}/reactivate`)
        .set(auth(adminToken))
        .expect(200);
      await request(server)
        .post(`/api/v1/users/${user.id}/reactivate`)
        .set(auth(adminToken))
        .expect(200);

      expect(on.body).toMatchObject({ status: 'active', deactivatedAt: null });
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { deactivatedAt: true, deactivatedById: true },
      });
      expect(row).toEqual({ deactivatedAt: null, deactivatedById: null });
      expect(await countAudit(prisma, 'users.reactivated', user.id)).toBe(1);
      await postLogin(server, {
        organizationCode: org.code,
        username: user.username,
        pin: user.pin,
      }).expect(200);
    });

    it('PATCH y reset-pin sobre un inactivo: 200/204 y sigue inactivo', async () => {
      const created = await createViaApi(adminToken, newUserBody()).expect(201);
      const id = created.body.id;
      await request(server)
        .post(`/api/v1/users/${id}/deactivate`)
        .set(auth(adminToken))
        .expect(200);

      const patched = await request(server)
        .patch(`/api/v1/users/${id}`)
        .set(auth(adminToken))
        .send({ lastName: 'Corregido' })
        .expect(200);
      await request(server)
        .post(`/api/v1/users/${id}/reset-pin`)
        .set(auth(adminToken))
        .send({ temporaryPin: '470258' })
        .expect(204);

      expect(patched.body).toMatchObject({
        status: 'inactive',
        lastName: 'Corregido',
      });
      const row = await prisma.user.findUniqueOrThrow({
        where: { id },
        select: { status: true },
      });
      expect(row.status).toBe('inactive');
      expect(await countAudit(prisma, 'users.pin_reset', id)).toBe(1);
    });

    it('reset-pin desbloquea, obliga a cambiar el PIN y se audita', async () => {
      const user = await createUser(prisma, {
        organization: org,
        roles: ['cashier'],
      });
      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedPinAttempts: 5,
          lastFailedPinAt: new Date(),
          lockedUntil: new Date(Date.now() + 15 * 60_000),
        },
      });
      const detail = await request(server)
        .get(`/api/v1/users/${user.id}`)
        .set(auth(adminToken))
        .expect(200);
      expect(detail.body.lockedUntil).toEqual(expect.any(String));

      await request(server)
        .post(`/api/v1/users/${user.id}/reset-pin`)
        .set(auth(adminToken))
        .send({ temporaryPin: '470258' })
        .expect(204);

      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: {
          failedPinAttempts: true,
          lockedUntil: true,
          mustChangePin: true,
        },
      });
      expect(row).toEqual({
        failedPinAttempts: 0,
        lockedUntil: null,
        mustChangePin: true,
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'users.pin_reset', entityId: user.id },
        select: { metadata: true },
      });
      expect(audit.metadata).toEqual({ wasLocked: true });
    });

    it('reset-pin con PIN débil: 400 pin_policy_violation', async () => {
      const user = await createUser(prisma, {
        organization: org,
        roles: ['cashier'],
      });
      const res = await request(server)
        .post(`/api/v1/users/${user.id}/reset-pin`)
        .set(auth(adminToken))
        .send({ temporaryPin: '111111' })
        .expect(400);
      expect(res.body.errorCode).toBe('pin_policy_violation');
    });
  });

  describe('AC 11: anti-escalada, autoservicio y last_admin', () => {
    it('un Gerente no asigna el rol Administrador ni toca a un administrador', async () => {
      const manager = await createUser(prisma, {
        organization: org,
        roles: ['manager'],
      });
      const otherAdmin = await createUser(prisma, {
        organization: org,
        roles: ['admin'],
      });
      const cashier = await createUser(prisma, {
        organization: org,
        roles: ['cashier'],
      });
      const token = await tokenFor(org, manager);

      const asAdmin = await createViaApi(
        token,
        newUserBody({ roleIds: [org.roleIds.admin] }),
      ).expect(403);
      const reset = await request(server)
        .post(`/api/v1/users/${otherAdmin.id}/reset-pin`)
        .set(auth(token))
        .send({ temporaryPin: '470258' })
        .expect(403);
      const promote = await request(server)
        .patch(`/api/v1/users/${cashier.id}`)
        .set(auth(token))
        .send({ roleIds: [org.roleIds.admin] })
        .expect(403);
      const deactivate = await request(server)
        .post(`/api/v1/users/${otherAdmin.id}/deactivate`)
        .set(auth(token))
        .expect(403);

      for (const res of [asAdmin, reset, promote, deactivate]) {
        expect(res.body.errorCode).toBe('insufficient_privilege');
      }
      // Lo que sí puede: un cajero.
      await createViaApi(token, newUserBody()).expect(201);
      await request(server)
        .post(`/api/v1/users/${cashier.id}/reset-pin`)
        .set(auth(token))
        .send({ temporaryPin: '470258' })
        .expect(204);
    });

    it('nadie se desactiva ni se restablece el PIN a sí mismo', async () => {
      const self = await request(server)
        .post(`/api/v1/users/${admin.id}/deactivate`)
        .set(auth(adminToken))
        .expect(409);
      const reset = await request(server)
        .post(`/api/v1/users/${admin.id}/reset-pin`)
        .set(auth(adminToken))
        .send({ temporaryPin: '470258' })
        .expect(400);

      expect(self.body.errorCode).toBe('cannot_deactivate_self');
      expect(reset.body.errorCode).toBe('cannot_reset_own_pin');
    });

    it('409 last_admin al desactivar o quitar el rol al último administrador', async () => {
      // Organización aparte: su admin del seed se desactiva para que quede
      // un solo administrador activo (`lone`).
      const other = await createOrganization(prisma);
      await prisma.user.updateMany({
        where: { organizationId: other.id, username: 'admin' },
        data: { status: 'inactive', deactivatedAt: new Date() },
      });
      const lone = await createUser(prisma, {
        organization: other,
        roles: ['admin'],
      });
      // Un actor con todos los permisos pero sin el rol `admin`.
      const superRole = await prisma.role.create({
        data: { organizationId: other.id, code: 'super', name: 'Super' },
      });
      const permissions = await prisma.permission.findMany({
        select: { id: true },
      });
      await prisma.rolePermission.createMany({
        data: permissions.map((p) => ({
          organizationId: other.id,
          roleId: superRole.id,
          permissionId: p.id,
        })),
      });
      const actor = await createUser(prisma, {
        organization: other,
        roles: [],
      });
      await prisma.userRole.create({
        data: {
          organizationId: other.id,
          userId: actor.id,
          roleId: superRole.id,
        },
      });
      const loneToken = await tokenFor(other, lone);
      const actorToken = await tokenFor(other, actor);

      const demote = await request(server)
        .patch(`/api/v1/users/${lone.id}`)
        .set(auth(loneToken))
        .send({ roleIds: [other.roleIds.manager] })
        .expect(409);
      const deactivate = await request(server)
        .post(`/api/v1/users/${lone.id}/deactivate`)
        .set(auth(actorToken))
        .expect(409);
      expect(demote.body.errorCode).toBe('last_admin');
      expect(deactivate.body.errorCode).toBe('last_admin');

      // Con un segundo administrador activo ya se permite.
      await createUser(prisma, { organization: other, roles: ['admin'] });
      await request(server)
        .post(`/api/v1/users/${lone.id}/deactivate`)
        .set(auth(actorToken))
        .expect(200);
    });
  });
});
