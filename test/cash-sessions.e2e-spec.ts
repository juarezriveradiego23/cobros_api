import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
} from './support/fixtures.js';
import {
  createWarehouse,
  expectReconciled,
  newKey,
  stockIn,
} from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Cajas, sesiones, movimientos de efectivo, cierre y corte (design §8, §18.2;
// criterios 17, 20, 22 y 23).
describe('Caja: cajas y sesiones (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let adminToken: string;
  let managerToken: string;
  let otherToken: string;
  let defaultWarehouseId: string;

  const code = (prefix = 'c') => `${prefix}-${uniqueSuffix()}`;
  const post = (path: string, t: string) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const patch = (path: string, t: string) =>
    request(server).patch(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t: string) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const open = (
    t: string,
    cashRegisterId: string,
    key = newKey(),
    openingFloat = '0.00',
  ) =>
    post('/cash-sessions', t)
      .set('Idempotency-Key', key)
      .send({ cashRegisterId, openingFloat });
  const movement = (
    t: string,
    sessionId: string,
    body: Record<string, unknown>,
    key = newKey(),
  ) =>
    post(`/cash-sessions/${sessionId}/movements`, t)
      .set('Idempotency-Key', key)
      .send(body);
  const close = (
    t: string,
    sessionId: string,
    body: Record<string, unknown>,
    key = newKey(),
  ) =>
    post(`/cash-sessions/${sessionId}/close`, t)
      .set('Idempotency-Key', key)
      .send(body);

  /** Cajero nuevo con su token. */
  async function cashier(
    roles: ('cashier' | 'manager' | 'admin')[] = ['cashier'],
  ) {
    const user = await createUser(prisma, { organization: org, roles });
    return { user, token: await tokenFor(server, org, user) };
  }
  const register = (warehouseId?: string) =>
    createCashRegister(prisma, org, warehouseId ? { warehouseId } : {});

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const manager = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
    defaultWarehouseId = (
      await prisma.warehouse.findFirstOrThrow({
        where: {
          organizationId: org.id,
          branchId: org.branchId,
          isDefault: true,
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  describe('cajas (CRUD, §8.1)', () => {
    it('crea con el almacén predeterminado, audita y lista', async () => {
      const c = code('caja');
      const res = await post('/cash-registers', adminToken)
        .send({
          code: ` ${c.toUpperCase()} `,
          name: ' Caja nueva ',
          branchId: org.branchId,
        })
        .expect(201);
      expect(res.body).toMatchObject({
        code: c,
        name: 'Caja nueva',
        isActive: true,
        deactivatedAt: null,
        branch: { id: org.branchId, code: 'matriz' },
        warehouse: { id: defaultWarehouseId },
        openSession: null,
      });
      expect(
        await countAudit(prisma, 'cash_registers.created', res.body.id),
      ).toBe(1);
      const list = await get('/cash-registers', adminToken).expect(200);
      expect(list.body.map((r: { id: string }) => r.id)).toContain(res.body.id);
      const one = await get(
        `/cash-registers/${res.body.id}`,
        adminToken,
      ).expect(200);
      expect(one.body.id).toBe(res.body.id);
    });

    it('código repetido → 409; sucursal ajena → 400 invalid_branch; almacén de otra sucursal → 400 invalid_warehouse', async () => {
      const c = code('caja');
      await post('/cash-registers', adminToken)
        .send({ code: c, name: 'A', branchId: org.branchId })
        .expect(201);
      const dup = await post('/cash-registers', adminToken)
        .send({ code: c, name: 'B', branchId: org.branchId })
        .expect(409);
      expect(dup.body.errorCode).toBe('cash_register_code_taken');
      const foreign = await post('/cash-registers', adminToken)
        .send({ code: code(), name: 'B', branchId: otherOrg.branchId })
        .expect(400);
      expect(foreign.body.errorCode).toBe('invalid_branch');
      const branch = await prisma.branch.create({
        data: { organizationId: org.id, code: code('suc'), name: 'Sucursal 2' },
        select: { id: true },
      });
      const elsewhere = await createWarehouse(
        server,
        adminToken,
        branch.id,
        code('alm'),
      );
      const wrong = await post('/cash-registers', adminToken)
        .send({
          code: code(),
          name: 'B',
          branchId: org.branchId,
          warehouseId: elsewhere.id,
        })
        .expect(400);
      expect(wrong.body.errorCode).toBe('invalid_warehouse');
      const badCode = await post('/cash-registers', adminToken)
        .send({ code: 'caja 1', name: 'B', branchId: org.branchId })
        .expect(400);
      expect(badCode.body.errorCode).toBe('validation_failed');
    });

    it('editar nombre y almacén; code no se edita; ajena → 404', async () => {
      const r = await register();
      const w = await createWarehouse(
        server,
        adminToken,
        org.branchId,
        code('alm'),
      );
      const res = await patch(`/cash-registers/${r.id}`, adminToken)
        .send({ name: 'Renombrada', warehouseId: w.id })
        .expect(200);
      expect(res.body).toMatchObject({
        name: 'Renombrada',
        warehouse: { id: w.id },
      });
      expect(await countAudit(prisma, 'cash_registers.updated', r.id)).toBe(1);
      await patch(`/cash-registers/${r.id}`, adminToken)
        .send({ code: 'otra' })
        .expect(400);
      const foreign = await createCashRegister(prisma, otherOrg);
      const missing = await patch(`/cash-registers/${foreign.id}`, adminToken)
        .send({ name: 'X' })
        .expect(404);
      expect(missing.body.errorCode).toBe('cash_register_not_found');
      await get(`/cash-registers/${foreign.id}`, adminToken).expect(404);
    });

    it('con sesión abierta: cambiar almacén o desactivar → 409 cash_register_in_use (criterio 23)', async () => {
      const r = await register();
      const { token } = await cashier();
      await openSession(server, token, r.id);
      const w = await createWarehouse(
        server,
        adminToken,
        org.branchId,
        code('alm'),
      );
      const edit = await patch(`/cash-registers/${r.id}`, adminToken)
        .send({ warehouseId: w.id })
        .expect(409);
      expect(edit.body.errorCode).toBe('cash_register_in_use');
      const off = await post(
        `/cash-registers/${r.id}/deactivate`,
        adminToken,
      ).expect(409);
      expect(off.body.errorCode).toBe('cash_register_in_use');
      // Renombrar sí se puede.
      await patch(`/cash-registers/${r.id}`, adminToken)
        .send({ name: 'Sigue' })
        .expect(200);
      const one = await get(`/cash-registers/${r.id}`, adminToken).expect(200);
      expect(one.body.openSession).toMatchObject({
        cashier: { displayName: expect.any(String) },
      });
    });

    it('desactivar y reactivar son idempotentes por estado; includeInactive exige cash_registers.manage', async () => {
      const r = await register();
      const off = await post(
        `/cash-registers/${r.id}/deactivate`,
        adminToken,
      ).expect(200);
      expect(off.body).toMatchObject({
        isActive: false,
        deactivatedAt: expect.any(String),
      });
      await post(`/cash-registers/${r.id}/deactivate`, adminToken).expect(200);
      expect(await countAudit(prisma, 'cash_registers.deactivated', r.id)).toBe(
        1,
      );
      const active = await get('/cash-registers', managerToken).expect(200);
      expect(active.body.map((x: { id: string }) => x.id)).not.toContain(r.id);
      const denied = await get(
        '/cash-registers?includeInactive=true',
        managerToken,
      ).expect(403);
      expect(denied.body.errorCode).toBe('permission_denied');
      const all = await get(
        '/cash-registers?includeInactive=true',
        adminToken,
      ).expect(200);
      expect(all.body.map((x: { id: string }) => x.id)).toContain(r.id);
      await get('/cash-registers?includeInactive=x', adminToken).expect(400);
      const on = await post(
        `/cash-registers/${r.id}/reactivate`,
        adminToken,
      ).expect(200);
      expect(on.body).toMatchObject({ isActive: true, deactivatedAt: null });
      await post(`/cash-registers/${r.id}/reactivate`, adminToken).expect(200);
      expect(await countAudit(prisma, 'cash_registers.reactivated', r.id)).toBe(
        1,
      );
    });

    it('R5: reactivar una caja con el almacén inactivo → 409 invalid_warehouse', async () => {
      const w = await createWarehouse(
        server,
        adminToken,
        org.branchId,
        code('alm'),
      );
      const r = await register(w.id);
      await post(`/cash-registers/${r.id}/deactivate`, adminToken).expect(200);
      await post(`/warehouses/${w.id}/deactivate`, adminToken).expect(200);
      const res = await post(
        `/cash-registers/${r.id}/reactivate`,
        adminToken,
      ).expect(409);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_warehouse',
        message:
          'El almacén de la caja está inactivo; cámbialo antes de reactivarla',
      });
      expect(await countAudit(prisma, 'cash_registers.reactivated', r.id)).toBe(
        0,
      );
    });

    it('desactivar un almacén con una caja activa → 409 warehouse_in_use', async () => {
      const w = await createWarehouse(
        server,
        adminToken,
        org.branchId,
        code('alm'),
      );
      await register(w.id);
      const res = await post(
        `/warehouses/${w.id}/deactivate`,
        adminToken,
      ).expect(409);
      expect(res.body.errorCode).toBe('warehouse_in_use');
    });

    it('el gerente no administra cajas (403)', async () => {
      const r = await register();
      await post('/cash-registers', managerToken)
        .send({ code: code(), name: 'X', branchId: org.branchId })
        .expect(403);
      await patch(`/cash-registers/${r.id}`, managerToken)
        .send({ name: 'X' })
        .expect(403);
      await post(`/cash-registers/${r.id}/deactivate`, managerToken).expect(
        403,
      );
    });
  });

  describe('abrir sesión (§8.2, criterio 20)', () => {
    it('abre con fondo, copia caja/sucursal/almacén y la repetición responde lo mismo', async () => {
      const r = await register();
      const { user, token } = await cashier();
      const key = newKey();
      const first = await open(token, r.id, key, '500').expect(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      expect(first.body).toMatchObject({
        status: 'open',
        cashRegister: { id: r.id },
        branch: { id: org.branchId },
        warehouse: { id: r.warehouseId },
        cashier: {
          id: user.id,
          username: user.username,
          displayName: `Prueba ${user.username}`,
        },
        openingFloat: '500.00',
        salesCount: 0,
        salesTotal: '0.00',
        expectedCash: '500.00',
        closedAt: null,
        closedBy: null,
        countedCash: null,
        difference: null,
      });
      const again = await open(token, r.id, key, '500.00').expect(201);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      const reused = await open(token, r.id, key, '100.00').expect(409);
      expect(reused.body.errorCode).toBe('idempotency_key_reused');
      expect(
        await prisma.cashSession.count({ where: { cashRegisterId: r.id } }),
      ).toBe(1);
      expect(
        await countAudit(prisma, 'cash_sessions.opened', first.body.id),
      ).toBe(1);
      const current = await get('/cash-sessions/current', token).expect(200);
      expect(current.body.id).toBe(first.body.id);
    });

    it('dos aperturas simultáneas de la misma caja → 201 y 409 cash_register_busy', async () => {
      const r = await register();
      const a = await cashier();
      const b = await cashier();
      const results = await Promise.all([
        open(a.token, r.id),
        open(b.token, r.id),
      ]);
      const statuses = results.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);
      expect(results.find((res) => res.status === 409)!.body.errorCode).toBe(
        'cash_register_busy',
      );
    });

    it('el mismo usuario abre dos cajas (en serie y a la vez) → 409 cash_session_already_open', async () => {
      const { token } = await cashier();
      const r1 = await register();
      const r2 = await register();
      await open(token, r1.id).expect(201);
      const res = await open(token, r2.id).expect(409);
      expect(res.body.errorCode).toBe('cash_session_already_open');

      const other = await cashier();
      const r3 = await register();
      const r4 = await register();
      const parallel = await Promise.all([
        open(other.token, r3.id),
        open(other.token, r4.id),
      ]);
      expect(parallel.map((x) => x.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(parallel.find((x) => x.status === 409)!.body.errorCode).toBe(
        'cash_session_already_open',
      );
    });

    it('caja inactiva → 409; caja de otra organización → 400 invalid_cash_register; sin clave → 400; fondo inválido → 400', async () => {
      const { token } = await cashier();
      const r = await register();
      await post(`/cash-registers/${r.id}/deactivate`, adminToken).expect(200);
      const inactive = await open(token, r.id).expect(409);
      expect(inactive.body.errorCode).toBe('cash_register_inactive');
      const foreign = await createCashRegister(prisma, otherOrg);
      const res = await open(token, foreign.id).expect(400);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_cash_register',
        message: 'La caja no existe',
      });
      const ok = await register();
      await post('/cash-sessions', token)
        .send({ cashRegisterId: ok.id, openingFloat: '0' })
        .expect(400);
      for (const openingFloat of ['-1', '1.234', '00', 10, '10000000']) {
        const bad = await open(
          token,
          ok.id,
          newKey(),
          openingFloat as string,
        ).expect(400);
        expect(bad.body.errorCode).toBe('validation_failed');
      }
    });

    it('sin sesión: current → 404 cash_session_not_found', async () => {
      const { token } = await cashier();
      const res = await get('/cash-sessions/current', token).expect(404);
      expect(res.body.errorCode).toBe('cash_session_not_found');
    });

    it('repetir la apertura después de cerrar la sesión y desactivar la caja → la repetición (no 409)', async () => {
      const r = await register();
      const { token } = await cashier();
      const key = newKey();
      const first = await open(token, r.id, key, '100.00').expect(201);
      await close(token, first.body.id, { countedCash: '100.00' }).expect(200);
      await post(`/cash-registers/${r.id}/deactivate`, adminToken).expect(200);
      const again = await open(token, r.id, key, '100.00').expect(201);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.id).toBe(first.body.id);
      expect(again.body.status).toBe('closed');
    });
  });

  describe('movimientos de efectivo (criterio 23)', () => {
    it('entrada y retiro; retiro mayor que el esperado → 409 insufficient_cash; repetición idempotente', async () => {
      const r = await register();
      const { token, user } = await cashier();
      const session = await openSession(server, token, r.id, '100.00');
      const key = newKey();
      const deposit = await movement(
        token,
        session.id,
        { type: 'in', amount: '50', reason: ' Cambio ' },
        key,
      ).expect(201);
      expect(deposit.body).toMatchObject({
        cashSessionId: session.id,
        type: 'in',
        amount: '50.00',
        reason: 'Cambio',
        createdBy: { id: user.id, username: user.username },
      });
      const replay = await movement(
        token,
        session.id,
        { type: 'in', amount: '50.00', reason: 'Cambio' },
        key,
      ).expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(deposit.body);
      const reused = await movement(
        token,
        session.id,
        { type: 'out', amount: '50.00', reason: 'Cambio' },
        key,
      ).expect(409);
      expect(reused.body.errorCode).toBe('idempotency_key_reused');

      const tooMuch = await movement(token, session.id, {
        type: 'out',
        amount: '150.01',
        reason: 'Depósito',
      }).expect(409);
      expect(tooMuch.body).toMatchObject({
        errorCode: 'insufficient_cash',
        expectedCash: '150.00',
      });
      await movement(token, session.id, {
        type: 'out',
        amount: '150.00',
        reason: 'Depósito',
      }).expect(201);
      const current = await get('/cash-sessions/current', token).expect(200);
      expect(current.body.expectedCash).toBe('0.00');
      expect(
        await prisma.cashMovement.count({
          where: { cashSessionId: session.id },
        }),
      ).toBe(2);
      expect(
        await countAudit(prisma, 'cash_movements.created', session.id),
      ).toBe(2);
    });

    it('validación: tipo, monto y motivo', async () => {
      const r = await register();
      const { token } = await cashier();
      const session = await openSession(server, token, r.id);
      for (const body of [
        { type: 'x', amount: '1.00', reason: 'a' },
        { type: 'in', amount: '0', reason: 'a' },
        { type: 'in', amount: '1.00', reason: '   ' },
        { type: 'in', amount: '1.00' },
      ]) {
        const res = await movement(token, session.id, body).expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
    });

    it('sesión de otro cajero → 403 cash_session_not_owner; de otra organización → 404', async () => {
      const r = await register();
      const a = await cashier();
      const session = await openSession(server, a.token, r.id);
      const res = await movement(managerToken, session.id, {
        type: 'in',
        amount: '1.00',
        reason: 'x',
      }).expect(403);
      expect(res.body.errorCode).toBe('cash_session_not_owner');
      const foreign = await movement(otherToken, session.id, {
        type: 'in',
        amount: '1.00',
        reason: 'x',
      }).expect(404);
      expect(foreign.body.errorCode).toBe('cash_session_not_found');
    });
  });

  describe('cierre (criterios 17 y 23)', () => {
    it('cierre propio con diferencia; repetición; notes vacía → 400; después todo da cash_session_closed', async () => {
      const r = await register();
      const { token, user } = await cashier();
      const session = await openSession(server, token, r.id, '200.00');
      const blank = await close(token, session.id, {
        countedCash: '190.00',
        notes: '  ',
      }).expect(400);
      expect(blank.body.errorCode).toBe('validation_failed');
      const key = newKey();
      const res = await close(
        token,
        session.id,
        { countedCash: '190', notes: ' Faltó ' },
        key,
      ).expect(200);
      expect(res.body).toMatchObject({
        status: 'closed',
        expectedCash: '200.00',
        countedCash: '190.00',
        difference: '-10.00',
        closeNotes: 'Faltó',
        closeReason: null,
        closedBy: { id: user.id },
        closedAt: expect.any(String),
      });
      const replay = await close(
        token,
        session.id,
        { countedCash: '190.00', notes: 'Faltó' },
        key,
      ).expect(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(res.body);
      const reused = await close(
        token,
        session.id,
        { countedCash: '200.00' },
        key,
      ).expect(409);
      expect(reused.body.errorCode).toBe('idempotency_key_reused');
      const again = await close(token, session.id, {
        countedCash: '190.00',
      }).expect(409);
      expect(again.body.errorCode).toBe('cash_session_closed');
      const move = await movement(token, session.id, {
        type: 'in',
        amount: '1.00',
        reason: 'x',
      }).expect(409);
      expect(move.body.errorCode).toBe('cash_session_closed');
      expect(await countAudit(prisma, 'cash_sessions.closed', session.id)).toBe(
        1,
      );
      await get('/cash-sessions/current', token).expect(404);
      // Con la caja libre, otro cajero la abre.
      const other = await cashier();
      await open(other.token, r.id).expect(201);
    });

    it('el gerente cierra la sesión de un cajero: sin motivo → 400, con motivo → 200; el cajero no cierra ajenas (403)', async () => {
      const r = await register();
      const a = await cashier();
      const b = await cashier();
      const session = await openSession(server, a.token, r.id, '50.00');
      const denied = await close(b.token, session.id, {
        countedCash: '50.00',
        reason: 'x',
      }).expect(403);
      expect(denied.body.errorCode).toBe('permission_denied');
      const noReason = await close(managerToken, session.id, {
        countedCash: '50.00',
      }).expect(400);
      expect(noReason.body).toMatchObject({
        errorCode: 'validation_failed',
        message: ['Indica el motivo para cerrar la caja de otro cajero'],
      });
      const ok = await close(managerToken, session.id, {
        countedCash: '50.00',
        reason: ' Fin de turno ',
      }).expect(200);
      expect(ok.body).toMatchObject({
        status: 'closed',
        closeReason: 'Fin de turno',
        difference: '0.00',
      });
      const audits = await prisma.auditLog.findMany({
        where: { action: 'cash_sessions.closed', entityId: session.id },
      });
      expect(audits[0].metadata).toMatchObject({
        closedByOther: true,
        reason: 'Fin de turno',
      });
      // Ya cerrada: quien no tiene cash.close_any recibe 403 antes que el 409.
      const closedDenied = await close(b.token, session.id, {
        countedCash: '50.00',
        reason: 'x',
      }).expect(403);
      expect(closedDenied.body.errorCode).toBe('permission_denied');
      const closed = await close(managerToken, session.id, {
        countedCash: '50.00',
        reason: 'x',
      }).expect(409);
      expect(closed.body.errorCode).toBe('cash_session_closed');
    });
  });

  describe('consulta, listado y corte sin ventas', () => {
    it('detalle y corte: propia sí; ajena sin reports.cash → 403; de otra organización → 404', async () => {
      const r = await register();
      const a = await cashier();
      const b = await cashier();
      const session = await openSession(server, a.token, r.id, '10.00');
      await get(`/cash-sessions/${session.id}`, a.token).expect(200);
      await get(`/cash-sessions/${session.id}/report`, a.token).expect(200);
      const denied = await get(`/cash-sessions/${session.id}`, b.token).expect(
        403,
      );
      expect(denied.body.errorCode).toBe('permission_denied');
      await get(`/cash-sessions/${session.id}/report`, b.token).expect(403);
      await get(`/cash-sessions/${session.id}`, managerToken).expect(200);
      const foreign = await get(
        `/cash-sessions/${session.id}`,
        otherToken,
      ).expect(404);
      expect(foreign.body.errorCode).toBe('cash_session_not_found');
      await get(`/cash-sessions/${session.id}/report`, otherToken).expect(404);
    });

    it('corte preliminar y definitivo con movimientos', async () => {
      const r = await register();
      const { token } = await cashier();
      const session = await openSession(server, token, r.id, '100.00');
      await movement(token, session.id, {
        type: 'in',
        amount: '30.00',
        reason: 'Entrada',
      }).expect(201);
      await movement(token, session.id, {
        type: 'out',
        amount: '20.00',
        reason: 'Retiro',
      }).expect(201);
      const preliminary = await get(
        `/cash-sessions/${session.id}/report`,
        token,
      ).expect(200);
      expect(preliminary.body).toMatchObject({
        preliminary: true,
        sales: {
          completedCount: 0,
          completedTotal: '0.00',
          cancelledCount: 0,
          cancelledTotal: '0.00',
          discountTotal: '0.00',
        },
        payments: [
          { method: 'cash', name: 'Efectivo', count: 0, amount: '0.00' },
          { method: 'card', name: 'Tarjeta', count: 0, amount: '0.00' },
          {
            method: 'transfer',
            name: 'Transferencia',
            count: 0,
            amount: '0.00',
          },
        ],
        cash: {
          openingFloat: '100.00',
          cashReceived: '0.00',
          changeGiven: '0.00',
          cashSales: '0.00',
          cashRefunds: '0.00',
          deposits: '30.00',
          withdrawals: '20.00',
          expectedCash: '110.00',
        },
        countedCash: null,
        difference: null,
        ticket: { branchName: expect.any(String) },
      });
      expect(
        preliminary.body.movements.map(
          (m: { type: string; amount: string }) => [m.type, m.amount],
        ),
      ).toEqual([
        ['in', '30.00'],
        ['out', '20.00'],
      ]);
      await close(token, session.id, { countedCash: '115.00' }).expect(200);
      const final = await get(
        `/cash-sessions/${session.id}/report`,
        token,
      ).expect(200);
      expect(final.body).toMatchObject({
        preliminary: false,
        cash: { expectedCash: '110.00' },
        countedCash: '115.00',
        difference: '5.00',
      });
      const stored = await prisma.cashSession.findUniqueOrThrow({
        where: { id: session.id },
      });
      expect(stored.expectedCash!.toFixed(2)).toBe('110.00');
    });

    it('listado: el cajero solo ve las propias; el gerente filtra por cajero y estado', async () => {
      const a = await cashier();
      const b = await cashier();
      const sa = await openSession(server, a.token, (await register()).id);
      const sb = await openSession(server, b.token, (await register()).id);
      const own = await get(
        `/cash-sessions?cashierId=${b.user.id}`,
        a.token,
      ).expect(200);
      expect(own.body.items.map((s: { id: string }) => s.id)).toEqual([sa.id]);
      expect(own.body).toMatchObject({ page: 1, pageSize: 20, total: 1 });
      const filtered = await get(
        `/cash-sessions?cashierId=${b.user.id}&status=open`,
        managerToken,
      ).expect(200);
      expect(filtered.body.items.map((s: { id: string }) => s.id)).toEqual([
        sb.id,
      ]);
      await get('/cash-sessions?status=x', managerToken).expect(400);
      await get(
        '/cash-sessions?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z',
        managerToken,
      ).expect(400);
      const foreign = await get('/cash-sessions', otherToken).expect(200);
      expect(foreign.body.items.map((s: { id: string }) => s.id)).not.toContain(
        sa.id,
      );
    });
  });
  describe('AC-008 (criterio 22): el ejemplo de RF-11', () => {
    it('fondo 500.00 → esperado 600.00; contado 590.00 → diferencia −10.00; el corte cuadra; después todo da 409', async () => {
      const pza = await unitId(prisma, org.id, 'pza');
      const productA = await createSellable(server, adminToken, pza, {
        price: '252.40',
      });
      const productB = await createSellable(server, adminToken, pza, {
        price: '150.00',
      });
      await stockIn(server, adminToken, defaultWarehouseId, [
        { variantId: productA.id, quantity: '10', unitCost: '100.0000' },
        { variantId: productB.id, quantity: '10', unitCost: '50.0000' },
      ]);
      const r = await register();
      const { token } = await cashier();
      const session = await openSession(server, token, r.id, '500.00');
      // Venta A: efectivo 300.00 sobre 252.40 → cambio 47.60, sale +252.40.
      const saleA = await confirmSale(
        server,
        token,
        saleBody(
          [{ variantId: productA.id, quantity: '1' }],
          [{ method: 'cash', amount: '300.00' }],
          '252.40',
        ),
      ).expect(201);
      expect(saleA.body.changeAmount).toBe('47.60');
      // Venta B: tarjeta 100.00 + efectivo 50.00 → sale +50.00.
      await confirmSale(
        server,
        token,
        saleBody(
          [{ variantId: productB.id, quantity: '1' }],
          [
            { method: 'card', amount: '100.00', reference: 'AUT-11' },
            { method: 'cash', amount: '50.00' },
          ],
          '150.00',
        ),
      ).expect(201);
      await movement(token, session.id, {
        type: 'in',
        amount: '200.00',
        reason: 'Cambio',
      }).expect(201);
      await movement(token, session.id, {
        type: 'out',
        amount: '150.00',
        reason: 'Retiro parcial',
      }).expect(201);
      // Cancelación de A (gerente): sale_cancellation −252.40.
      await post(`/sales/${saleA.body.id}/cancel`, managerToken)
        .set('Idempotency-Key', newKey())
        .send({ reason: 'Devolución' })
        .expect(200);
      const live = await get('/cash-sessions/current', token).expect(200);
      expect(live.body).toMatchObject({
        expectedCash: '600.00',
        salesCount: 1,
        salesTotal: '150.00',
      });

      const closed = await close(token, session.id, {
        countedCash: '590.00',
      }).expect(200);
      expect(closed.body).toMatchObject({
        status: 'closed',
        expectedCash: '600.00',
        countedCash: '590.00',
        difference: '-10.00',
      });
      const stored = await prisma.cashSession.findUniqueOrThrow({
        where: { id: session.id },
      });
      const recomputed = await prisma.$queryRaw<{ expected: string }[]>`
        SELECT (s.opening_float + COALESCE((SELECT sum(m.amount) FROM cash_movements m
                WHERE m.cash_session_id = s.id), 0))::text AS expected
        FROM cash_sessions s WHERE s.id = ${session.id}::uuid`;
      expect(stored.expectedCash!.toFixed(2)).toBe('600.00');
      expect(recomputed[0].expected).toBe('600.00');

      const report = await get(
        `/cash-sessions/${session.id}/report`,
        token,
      ).expect(200);
      expect(report.body).toMatchObject({
        preliminary: false,
        session: { id: session.id, status: 'closed' },
        sales: {
          completedCount: 1,
          completedTotal: '150.00',
          cancelledCount: 1,
          cancelledTotal: '252.40',
          discountTotal: '0.00',
        },
        payments: [
          { method: 'cash', count: 1, amount: '50.00' },
          { method: 'card', count: 1, amount: '100.00' },
          { method: 'transfer', count: 0, amount: '0.00' },
        ],
        transfers: {
          pending: { count: 0, amount: '0.00' },
          verified: { count: 0, amount: '0.00' },
          rejected: { count: 0, amount: '0.00' },
        },
        voided: {
          cards: { count: 0, amount: '0.00' },
          transfers: { count: 0, amount: '0.00' },
        },
        taxDetails: [
          {
            taxProfile: 'IVA_16',
            taxRate: '0.16',
            baseAmount: '129.31',
            taxAmount: '20.69',
          },
        ],
        cash: {
          openingFloat: '500.00',
          cashReceived: '350.00',
          changeGiven: '47.60',
          cashSales: '302.40',
          cashRefunds: '252.40',
          deposits: '200.00',
          withdrawals: '150.00',
          expectedCash: '600.00',
        },
        countedCash: '590.00',
        difference: '-10.00',
      });
      expect(
        report.body.movements.map(
          (m: { type: string; amount: string; reason: string }) => [
            m.type,
            m.amount,
            m.reason,
          ],
        ),
      ).toEqual([
        ['in', '200.00', 'Cambio'],
        ['out', '150.00', 'Retiro parcial'],
      ]);

      // Después del cierre: vender → 409 cash_session_required; efectivo o cerrar de nuevo → 409 cash_session_closed.
      const sell = await confirmSale(
        server,
        token,
        saleBody(
          [{ variantId: productB.id, quantity: '1' }],
          [{ method: 'cash', amount: '150.00' }],
          '150.00',
        ),
      ).expect(409);
      expect(sell.body.errorCode).toBe('cash_session_required');
      const cash = await movement(token, session.id, {
        type: 'in',
        amount: '1.00',
        reason: 'x',
      }).expect(409);
      expect(cash.body.errorCode).toBe('cash_session_closed');
      const again = await close(token, session.id, {
        countedCash: '590.00',
      }).expect(409);
      expect(again.body.errorCode).toBe('cash_session_closed');
    });
  });
});
