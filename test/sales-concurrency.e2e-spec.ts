import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import { expectReconciled, newKey, stockIn } from './support/inventory.js';
import {
  commerceCounts,
  confirmSale,
  createCashRegister,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

const REPETITIONS = 20;

// Concurrencia de ventas (design §11, §10; criterios 18 y 19).
describe('Ventas: concurrencia (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let product: { id: string };

  /** Venta de una pieza de 10.00 pagada en efectivo exacto. */
  const sellOne = (token: string, expectedTotal = '10.00') =>
    confirmSale(
      server,
      token,
      saleBody(
        [{ variantId: product.id, quantity: '1' }],
        [{ method: 'cash', amount: '10.00' }],
        expectedTotal,
      ),
    );

  /** Cajero con su token y una caja nueva en la matriz. */
  async function cashier() {
    const user = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const token = await tokenFor(server, org, user);
    const register = await createCashRegister(prisma, org);
    return { user, token, registerId: register.id };
  }

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    adminToken = await tokenFor(server, org, admin);
    const pza = await unitId(prisma, org.id, 'pza');
    product = await createSellable(server, adminToken, pza, { price: '10.00' });
    const warehouseId = (
      await prisma.warehouse.findFirstOrThrow({
        where: {
          organizationId: org.id,
          branchId: org.branchId,
          isDefault: true,
        },
        select: { id: true },
      })
    ).id;
    await stockIn(server, adminToken, warehouseId, [
      { variantId: product.id, quantity: '500', unitCost: '4.0000' },
    ]);
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it(`criterio 18: ${REPETITIONS} repeticiones de dos ventas contra el cierre; cada venta está en el esperado guardado o recibió 409 sin guardar nada`, async () => {
    const c = await cashier();
    // Una venta previa crea la secuencia de folios de la sucursal: desde ahí,
    // cada folio emitido suma 1 a Σ next_value.
    const warmUp = await openSession(server, c.token, c.registerId);
    await sellOne(c.token).expect(201);
    await request(server)
      .post(`/api/v1/cash-sessions/${warmUp.id}/close`)
      .set(bearer(c.token))
      .set('Idempotency-Key', newKey())
      .send({ countedCash: '10.00' })
      .expect(200);

    const outcomes = { included: 0, rejected: 0 };
    for (let i = 0; i < REPETITIONS; i += 1) {
      const session = await openSession(
        server,
        c.token,
        c.registerId,
        '100.00',
      );
      const before = await commerceCounts(prisma, org.id);
      const [first, second, closed] = await Promise.all([
        sellOne(c.token),
        sellOne(c.token),
        request(server)
          .post(`/api/v1/cash-sessions/${session.id}/close`)
          .set(bearer(c.token))
          .set('Idempotency-Key', newKey())
          .send({ countedCash: '100.00' }),
      ]);
      expect([i, closed.status]).toEqual([i, 200]);

      let sold = 0;
      for (const res of [first, second]) {
        if (res.status === 201) {
          sold += 1;
          expect([i, res.body.cashSession.id]).toEqual([i, session.id]);
        } else {
          expect([i, res.status]).toEqual([i, 409]);
          expect(['cash_session_closed', 'cash_session_required']).toContain(
            res.body.errorCode,
          );
        }
      }
      outcomes.included += sold;
      outcomes.rejected += 2 - sold;

      // Lo guardado en la sesión es exactamente lo de las ventas 201.
      const stored = await prisma.cashSession.findUniqueOrThrow({
        where: { id: session.id },
      });
      const sales = await prisma.sale.findMany({
        where: { cashSessionId: session.id },
        select: { id: true, total: true },
      });
      expect([i, sales.length]).toEqual([i, sold]);
      // Toda venta guardada en la sesión cerrada está en su esperado.
      const salesTotal = sales.reduce((sum, s) => sum + Number(s.total), 0);
      expect([i, stored.status, stored.expectedCash?.toFixed(2)]).toEqual([
        i,
        'closed',
        (100 + salesTotal).toFixed(2),
      ]);
      expect(salesTotal).toBe(10 * sold);
      expect([i, closed.body.expectedCash, closed.body.salesCount]).toEqual([
        i,
        (100 + 10 * sold).toFixed(2),
        sold,
      ]);
      // Una venta rechazada no deja venta, pago, movimiento ni folio.
      const after = await commerceCounts(prisma, org.id);
      expect([
        i,
        after.sales - before.sales,
        after.payments - before.payments,
        after.inventoryMovements - before.inventoryMovements,
        after.saleSequences - before.saleSequences,
      ]).toEqual([i, sold, sold, sold, sold]);
    }
    expect(outcomes.included + outcomes.rejected).toBe(REPETITIONS * 2);
  });

  it('criterio 19: dos cajas de la misma sucursal venden a la vez con folios consecutivos y una venta fallida no deja hueco', async () => {
    const [x, y] = await Promise.all([cashier(), cashier()]);
    await openSession(server, x.token, x.registerId);
    await openSession(server, y.token, y.registerId);
    const branch = await prisma.branch.findUniqueOrThrow({
      where: { id: org.branchId },
    });
    const prefix = `${branch.code.toUpperCase()}-`;
    const folioNumber = (folio: string) => {
      expect(folio.startsWith(prefix)).toBe(true);
      return Number(folio.slice(prefix.length));
    };

    const pairs: number[][] = [];
    for (let i = 0; i < 5; i += 1) {
      const [first, second] = await Promise.all([
        sellOne(x.token),
        sellOne(y.token),
      ]);
      expect([i, first.status, second.status]).toEqual([i, 201, 201]);
      pairs.push(
        [first.body.folio, second.body.folio]
          .map(folioNumber)
          .sort((m, n) => m - n),
      );
    }
    for (const [m, n] of pairs) {
      expect(n).toBe(m + 1);
    }
    // Las parejas siguen una tras otra.
    for (let i = 1; i < pairs.length; i += 1) {
      expect(pairs[i][0]).toBe(pairs[i - 1][1] + 1);
    }

    // Exitosa, fallida (total_mismatch) y exitosa: sin hueco.
    const ok1 = await sellOne(x.token).expect(201);
    const failed = await sellOne(y.token, '9.99').expect(409);
    expect(failed.body).toMatchObject({
      errorCode: 'total_mismatch',
      total: '10.00',
    });
    const ok2 = await sellOne(y.token).expect(201);
    expect(folioNumber(ok2.body.folio)).toBe(folioNumber(ok1.body.folio) + 1);
    expect(folioNumber(ok1.body.folio)).toBe(pairs[pairs.length - 1][1] + 1);

    // Mezcladas: dos exitosas y una fallida a la vez.
    const mixed = await Promise.all([
      sellOne(x.token),
      sellOne(y.token, '11.00'),
      sellOne(y.token),
    ]);
    expect(mixed.map((res) => res.status)).toEqual([201, 409, 201]);
    const mixedNumbers = [mixed[0].body.folio, mixed[2].body.folio]
      .map(folioNumber)
      .sort((m, n) => m - n);
    expect(mixedNumbers).toEqual([
      folioNumber(ok2.body.folio) + 1,
      folioNumber(ok2.body.folio) + 2,
    ]);

    // Todos los folios de la sucursal son 1..n sin hueco ni repetidos.
    const all = await prisma.sale.findMany({
      where: { organizationId: org.id, branchId: org.branchId },
      select: { folioNumber: true },
      orderBy: { folioNumber: 'asc' },
    });
    expect(all.map((s) => Number(s.folioNumber))).toEqual(
      all.map((_, index) => index + 1),
    );
  });
});
