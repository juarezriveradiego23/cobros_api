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
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
} from './support/fixtures.js';
import {
  createVariantFor,
  createWarehouse,
  expectReconciled,
  newKey,
  stockIn,
} from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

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

  // AC 26: aplicar un ajuste y recibir una transferencia tampoco filtran
  // token, PIN ni cookie.
  it('aplicar un ajuste y recibir una transferencia sin token, PIN ni cookie en los logs', async () => {
    const server = app.getHttpServer();
    const org = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const credentials = {
      organizationCode: org.code,
      username: admin.username,
      pin: admin.pin,
    };
    const native = await postLogin(server, credentials).expect(200);
    const web = await postLogin(server, credentials, { web: true }).expect(200);
    const cookie = refreshCookieFrom(web)!;
    const token = native.body.accessToken as string;
    const webToken = web.body.accessToken as string;
    const secrets = [
      admin.pin,
      token,
      native.body.refreshToken as string,
      webToken,
      cookie,
    ];
    const start = lines.length;

    const pza = await unitId(prisma, org.id, 'pza');
    const principal = (
      await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: { organizationId: org.id, code: 'principal' },
        },
        select: { id: true },
      })
    ).id;
    const dest = await createWarehouse(server, token, org.branchId, 'destino');
    const v = await createVariantFor(server, token, pza);
    const adjustment = await request(server)
      .post('/api/v1/inventory/adjustments')
      .set(bearer(token))
      .send({
        warehouseId: principal,
        reason: 'initial_stock',
        items: [{ variantId: v.id, quantity: '5', unitCost: '10.0000' }],
      })
      .expect(201);
    // Desde el navegador: token web, cookie y Origin en la petición.
    await request(server)
      .post(`/api/v1/inventory/adjustments/${adjustment.body.id}/apply`)
      .set(bearer(webToken))
      .set('Origin', WEB_ORIGIN)
      .set('X-Cobros-Client', 'web')
      .set('Cookie', `${REFRESH_COOKIE}=${cookie}`)
      .set('Idempotency-Key', newKey())
      .expect(200);
    const transfer = await request(server)
      .post('/api/v1/inventory/transfers')
      .set(bearer(token))
      .send({
        sourceWarehouseId: principal,
        destinationWarehouseId: dest.id,
        items: [{ variantId: v.id, quantity: '2' }],
      })
      .expect(201);
    const sent = await request(server)
      .post(`/api/v1/inventory/transfers/${transfer.body.id}/send`)
      .set(bearer(token))
      .set('Idempotency-Key', newKey())
      .expect(200);
    await request(server)
      .post(`/api/v1/inventory/transfers/${transfer.body.id}/receive`)
      .set(bearer(token))
      .set('Idempotency-Key', newKey())
      .send({
        items: [
          { itemId: sent.body.document.items[0].id, receivedQuantity: '1' },
        ],
      })
      .expect(200);

    const captured = lines.slice(start).join('');
    expect(captured).toContain(
      `"url":"/api/v1/inventory/adjustments/${adjustment.body.id}/apply"`,
    );
    expect(captured).toContain(
      `"url":"/api/v1/inventory/transfers/${transfer.body.id}/receive"`,
    );
    const scrubbed = captured.replace(
      /"(time|pid|responseTime|retryAfter)":\d+/g,
      '',
    );
    for (const secret of secrets) {
      expect(secret).toBeTruthy();
      expect(scrubbed).not.toContain(secret);
    }
    await expectReconciled(prisma, org.id);
  });

  // Criterio 28 (design §15.4): una venta con supervisor y referencias de
  // tarjeta y transferencia, una cancelación con supervisor y un PIN de
  // supervisor incorrecto no dejan PIN, tokens, cookie ni referencias
  // completas en los logs.
  it('venta y cancelación con supervisor y referencias de pago sin secretos en los logs', async () => {
    const server = app.getHttpServer();
    const org = await createOrganization(prisma);
    const [admin, manager, cashier] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, {
        organization: org,
        roles: ['manager'],
        pin: '318270',
      }),
      createUser(prisma, {
        organization: org,
        roles: ['cashier'],
        pin: '920463',
      }),
    ]);
    const adminToken = await tokenFor(server, org, admin);
    const credentials = {
      organizationCode: org.code,
      username: cashier.username,
      pin: cashier.pin,
    };
    const native = await postLogin(server, credentials).expect(200);
    const web = await postLogin(server, credentials, { web: true }).expect(200);
    const cookie = refreshCookieFrom(web)!;
    const token = native.body.accessToken as string;
    const webToken = web.body.accessToken as string;
    const wrongPin = '647381';
    const cardReference = 'AUT-LOG-918273';
    const transferReference = 'SPEI-LOG-55501234';
    const secrets = [
      cashier.pin,
      manager.pin,
      wrongPin,
      token,
      native.body.refreshToken as string,
      webToken,
      cookie,
      cardReference,
      transferReference,
    ];

    const pza = await unitId(prisma, org.id, 'pza');
    const register = await createCashRegister(prisma, org);
    const variant = await createSellable(server, adminToken, pza, {
      price: '100.00',
    });
    await stockIn(server, adminToken, register.warehouseId, [
      { variantId: variant.id, quantity: '10', unitCost: '40.0000' },
    ]);
    await openSession(server, token, register.id, '100.00');
    const start = lines.length;

    // 15 % de descuento sobre 100.00: el cajero necesita supervisor.
    const body = (pin: string) =>
      saleBody(
        [{ variantId: variant.id, quantity: '1' }],
        [
          { method: 'card', amount: '50.00', reference: cardReference },
          { method: 'transfer', amount: '35.00', reference: transferReference },
        ],
        '85.00',
        {
          globalDiscount: { type: 'percent', value: '15' },
          supervisor: { username: manager.username, pin },
        },
      );
    const wrong = await confirmSale(server, token, body(wrongPin)).expect(403);
    expect(wrong.body.errorCode).toBe('invalid_supervisor_credentials');
    const sale = await confirmSale(server, token, body(manager.pin)).expect(
      201,
    );
    expect(sale.body.discountAuthorization.authorizedBy.username).toBe(
      manager.username,
    );

    // Cancelación desde el navegador: token web, cookie y Origin.
    await request(server)
      .post(`/api/v1/sales/${sale.body.id}/cancel`)
      .set(bearer(webToken))
      .set('Origin', WEB_ORIGIN)
      .set('X-Cobros-Client', 'web')
      .set('Cookie', `${REFRESH_COOKIE}=${cookie}`)
      .set('Idempotency-Key', newKey())
      .send({
        reason: 'Cliente se arrepintió',
        supervisor: { username: manager.username, pin: manager.pin },
      })
      .expect(200);

    const captured = lines.slice(start).join('');
    expect(captured).toContain('"url":"/api/v1/sales"');
    expect(captured).toContain(`"url":"/api/v1/sales/${sale.body.id}/cancel"`);
    const scrubbed = captured.replace(
      /"(time|pid|responseTime|retryAfter)":\d+/g,
      '',
    );
    for (const secret of secrets) {
      expect(secret).toBeTruthy();
      expect(scrubbed).not.toContain(secret);
    }
    await expectReconciled(prisma, org.id);
  });
});
