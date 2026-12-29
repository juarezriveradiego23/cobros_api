import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { postLogin } from './support/auth.js';
import { tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';
import { expectReconciled, stockIn } from './support/inventory.js';
import {
  commerceCounts,
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

const WRONG_PIN = '999999';

// Descuentos y autorización de supervisor (design §3.4, §4; criterios 7, 8,
// 9 y caso K). Los supervisores son usuarios de cobros_test (createUser).
describe('Ventas: descuentos y supervisor (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let cashierToken: string;
  let managerToken: string;
  let cashierUser: TestUser;
  let managerUser: TestUser;
  let supervisor: TestUser;
  let p9990: { id: string };
  let p100: { id: string };
  let p004: { id: string };

  const one = (
    variantId: string,
    expectedTotal: string,
    extra: {
      discount?: { type: 'percent' | 'amount'; value: string };
      globalDiscount?: { type: 'percent' | 'amount'; value: string };
      supervisor?: { username: string; pin: string };
    } = {},
  ) =>
    saleBody(
      [
        {
          variantId,
          quantity: '1',
          ...(extra.discount ? { discount: extra.discount } : {}),
        },
      ],
      [{ method: 'card', amount: expectedTotal, reference: 'AUT-1' }],
      expectedTotal,
      {
        ...(extra.globalDiscount
          ? { globalDiscount: extra.globalDiscount }
          : {}),
        ...(extra.supervisor ? { supervisor: extra.supervisor } : {}),
      },
    );
  const attempts = async (userId: string) =>
    (
      await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { failedPinAttempts: true },
      })
    ).failedPinAttempts;
  const withSession = async (user: TestUser) => {
    const token = await tokenFor(server, org, user);
    await openSession(
      server,
      token,
      (await createCashRegister(prisma, org)).id,
    );
    return token;
  };

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    adminToken = await tokenFor(server, org, admin);
    cashierUser = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    managerUser = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    supervisor = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
      pin: '258036',
    });
    cashierToken = await withSession(cashierUser);
    managerToken = await withSession(managerUser);
    const pza = await unitId(prisma, org.id, 'pza');
    p9990 = await createSellable(server, adminToken, pza, { price: '99.90' });
    p100 = await createSellable(server, adminToken, pza, { price: '100.00' });
    p004 = await createSellable(server, adminToken, pza, { price: '0.04' });
    const warehouseId = (await createCashRegister(prisma, org)).warehouseId;
    await stockIn(server, adminToken, warehouseId, [
      { variantId: p9990.id, quantity: '100', unitCost: '50.0000' },
      { variantId: p100.id, quantity: '100', unitCost: '50.0000' },
      { variantId: p004.id, quantity: '100', unitCost: '0.0100' },
    ]);
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  describe('criterio 7', () => {
    it('cajero con 10 % global sobre 99.90 (caso B) → 201 sin autorización', async () => {
      const res = await confirmSale(
        server,
        cashierToken,
        one(p9990.id, '89.91', {
          globalDiscount: { type: 'percent', value: '10' },
        }),
      ).expect(201);
      expect(res.body).toMatchObject({
        total: '89.91',
        discountTotal: '9.99',
        discountAuthorization: null,
      });
      expect(
        await countAudit(prisma, 'sales.discount_authorized', res.body.id),
      ).toBe(0);
    });

    it('cajero con 15 % sin supervisor → 403 discount_authorization_required; caso D también', async () => {
      const before = await commerceCounts(prisma, org.id);
      const res = await confirmSale(
        server,
        cashierToken,
        one(p100.id, '85.00', {
          globalDiscount: { type: 'percent', value: '15' },
        }),
      ).expect(403);
      expect(res.body).toMatchObject({
        errorCode: 'discount_authorization_required',
        maxDiscountPercent: '15.00',
        limitPercent: '10.00',
      });
      const caseD = await confirmSale(
        server,
        cashierToken,
        one(p100.id, '89.10', {
          discount: { type: 'percent', value: '10' },
          globalDiscount: { type: 'percent', value: '1' },
        }),
      ).expect(403);
      expect(caseD.body).toMatchObject({
        errorCode: 'discount_authorization_required',
        maxDiscountPercent: '10.90',
      });
      expect(await commerceCounts(prisma, org.id)).toEqual(before);
    });

    it('con un gerente como supervisor y PIN correcto → 201, guarda el autorizador y audita', async () => {
      const res = await confirmSale(
        server,
        cashierToken,
        one(p100.id, '85.00', {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: {
            username: ` ${managerUser.username.toUpperCase()} `,
            pin: managerUser.pin,
          },
        }),
      ).expect(201);
      expect(res.body.discountAuthorization).toEqual({
        authorizedBy: { id: managerUser.id, username: managerUser.username },
        maxDiscountPercent: '15.00',
        limitPercent: '10.00',
      });
      const sale = await prisma.sale.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(sale.discountAuthorizedById).toBe(managerUser.id);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'sales.discount_authorized', entityId: res.body.id },
      });
      expect(audit.actorUserId).toBe(cashierUser.id);
      expect(audit.metadata).toMatchObject({
        operatorId: cashierUser.id,
        authorizedById: managerUser.id,
        viaSupervisor: true,
        maxDiscountPercent: '15.00',
        limitPercent: '10.00',
        discountTotal: '15.00',
        globalDiscount: { type: 'percent', value: '15.00', amount: '15.00' },
      });
      expect(JSON.stringify(audit.metadata)).not.toContain(managerUser.pin);
    });
  });

  describe('criterio 8: PIN de supervisor incorrecto y bloqueo', () => {
    it('PIN incorrecto → 403 genérico (nunca 401), cuenta un intento y no guarda la venta', async () => {
      const before = await commerceCounts(prisma, org.id);
      const start = await attempts(managerUser.id);
      const res = await confirmSale(
        server,
        cashierToken,
        one(p100.id, '85.00', {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: { username: managerUser.username, pin: WRONG_PIN },
        }),
      ).expect(403);
      expect(res.body.errorCode).toBe('invalid_supervisor_credentials');
      expect(await attempts(managerUser.id)).toBe(start + 1);
      expect(await commerceCounts(prisma, org.id)).toEqual(before);
      // Acertar limpia el contador.
      await confirmSale(
        server,
        cashierToken,
        one(p100.id, '85.00', {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: { username: managerUser.username, pin: managerUser.pin },
        }),
      ).expect(201);
      expect(await attempts(managerUser.id)).toBe(0);
    });

    it('cinco fallos bloquean al supervisor: el sexto con el PIN correcto da 403 y su login 401', async () => {
      const body = (pin: string) =>
        one(p100.id, '85.00', {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: { username: supervisor.username, pin },
        });
      for (let i = 1; i <= 5; i++) {
        const res = await confirmSale(
          server,
          cashierToken,
          body(WRONG_PIN),
        ).expect(403);
        expect(res.body.errorCode).toBe('invalid_supervisor_credentials');
      }
      const locked = await prisma.user.findUniqueOrThrow({
        where: { id: supervisor.id },
      });
      expect(locked.lockedUntil).not.toBeNull();
      expect(locked.lockedUntil!.getTime() - Date.now()).toBeGreaterThan(
        14 * 60 * 1000,
      );
      const sixth = await confirmSale(
        server,
        cashierToken,
        body(supervisor.pin),
      ).expect(403);
      expect(sixth.body.errorCode).toBe('invalid_supervisor_credentials');
      const login = await postLogin(server, {
        organizationCode: org.code,
        username: supervisor.username,
        pin: supervisor.pin,
      }).expect(401);
      expect(login.body.errorCode).toBe('invalid_credentials');
      expect(
        await countAudit(prisma, 'auth.account_locked', supervisor.id),
      ).toBeGreaterThanOrEqual(1);
    });

    it('un cajero como supervisor → el mismo 403 sin contar intento', async () => {
      const other = await createUser(prisma, {
        organization: org,
        roles: ['cashier'],
      });
      const res = await confirmSale(
        server,
        cashierToken,
        one(p100.id, '85.00', {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: { username: other.username, pin: other.pin },
        }),
      ).expect(403);
      expect(res.body.errorCode).toBe('invalid_supervisor_credentials');
      expect(await attempts(other.id)).toBe(0);
      const unknown = await confirmSale(
        server,
        cashierToken,
        one(p100.id, '85.00', {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: { username: 'no-existe', pin: '123456' },
        }),
      ).expect(403);
      expect(unknown.body.errorCode).toBe('invalid_supervisor_credentials');
    });
  });

  it('criterio 9: un gerente vende con 30 % sin supervisor', async () => {
    const res = await confirmSale(
      server,
      managerToken,
      one(p100.id, '70.00', { discount: { type: 'percent', value: '30' } }),
    ).expect(201);
    expect(res.body.discountAuthorization).toMatchObject({
      authorizedBy: { id: managerUser.id },
      maxDiscountPercent: '30.00',
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'sales.discount_authorized', entityId: res.body.id },
    });
    expect(audit.metadata).toMatchObject({
      viaSupervisor: false,
      authorizedById: managerUser.id,
    });
    // Con supervisor en el cuerpo, el gerente lo ignora sin verificarlo.
    const start = await attempts(supervisor.id);
    await confirmSale(
      server,
      managerToken,
      one(p100.id, '70.00', {
        discount: { type: 'percent', value: '30' },
        supervisor: { username: supervisor.username, pin: WRONG_PIN },
      }),
    ).expect(201);
    expect(await attempts(supervisor.id)).toBe(start);
  });

  describe('caso K: pedido sobre el límite que se guarda en 0.00', () => {
    it('gerente → 201 sin autorizador, discount_total 0.00 y sin auditoría de autorización', async () => {
      const res = await confirmSale(
        server,
        managerToken,
        one(p004.id, '0.04', { discount: { type: 'percent', value: '11' } }),
      ).expect(201);
      expect(res.body).toMatchObject({
        total: '0.04',
        discountTotal: '0.00',
        discountAuthorization: null,
      });
      const sale = await prisma.sale.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(sale.discountAuthorizedById).toBeNull();
      expect(sale.discountTotal.toFixed(2)).toBe('0.00');
      expect(
        await countAudit(prisma, 'sales.discount_authorized', res.body.id),
      ).toBe(0);
    });

    it('cajero sin supervisor → 201 (no 403)', async () => {
      const res = await confirmSale(
        server,
        cashierToken,
        one(p004.id, '0.04', { discount: { type: 'percent', value: '11' } }),
      ).expect(201);
      expect(res.body.discountAuthorization).toBeNull();
    });
  });
});
