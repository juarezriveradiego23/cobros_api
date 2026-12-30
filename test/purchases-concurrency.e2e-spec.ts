import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import { expectReconciled, newKey } from './support/inventory.js';
import {
  createAuthorizedOrder,
  createDraft,
  createSupplier,
  orderBody,
  principalWarehouse,
  purchaseCounts,
  reasonCommand,
  receiveDirect,
  receiveOrder,
} from './support/purchases.js';
import { createSellable } from './support/sales.js';

const REPETITIONS = 10;

// Criterios 22, 23, 25 (carrera de facturas), 21 (misma clave en paralelo) y 27 (altas simultáneas); design §8.
describe('Compras: concurrencia (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let token: string;
  let principal: string;
  let pza: string;
  let supplierId: string;

  const statuses = (responses: { status: number }[]) =>
    responses.map((r) => r.status).sort((a, b) => a - b);
  /** `Idempotent-Replayed` de cada respuesta (`'no'` sin cabecera), ordenadas. */
  const replayHeaders = (responses: { headers: Record<string, string> }[]) =>
    responses
      .map((r) => r.headers['idempotent-replayed'] ?? 'no')
      .sort((a, b) => a.localeCompare(b));

  async function authorizedOrder(quantity = '10', supplier = supplierId) {
    const v = await createSellable(server, adminToken, pza);
    return createAuthorizedOrder(
      server,
      token,
      orderBody(supplier, principal, [
        { variantId: v.id, quantity, unitCost: '2.0000' },
      ]),
    );
  }

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const [admin, manager] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['manager'] }),
    ]);
    adminToken = await tokenFor(server, org, admin);
    token = await tokenFor(server, org, manager);
    principal = await principalWarehouse(prisma, org.id);
    pza = await unitId(prisma, org.id, 'pza');
    supplierId = (await createSupplier(server, token)).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it(`criterio 22: dos recepciones simultáneas de 6 sobre 10 → una 200 y otra 409 (${REPETITIONS} veces)`, async () => {
    for (let i = 0; i < REPETITIONS; i++) {
      const order = await authorizedOrder();
      const [item] = order.items;
      const responses = await Promise.all([
        receiveOrder(server, token, order.id, [[item.id, '6']]),
        receiveOrder(server, token, order.id, [[item.id, '6']]),
      ]);
      expect(statuses(responses), JSON.stringify(responses.map((r) => r.body))).toEqual([200, 409]);
      expect(responses.find((r) => r.status === 409)!.body.errorCode).toBe(
        'receipt_exceeds_pending',
      );
      const stored = await prisma.purchaseItem.findUniqueOrThrow({
        where: { id: item.id },
      });
      expect(stored.receivedQuantity.toFixed(3)).toBe('6.000');
    }
    await expectReconciled(prisma, org.id);
  });

  it(`criterio 23: recepción contra cancelación → exactamente una gana (${REPETITIONS} veces)`, async () => {
    for (let i = 0; i < REPETITIONS; i++) {
      const order = await authorizedOrder();
      const [item] = order.items;
      const [received, cancelled] = await Promise.all([
        receiveOrder(server, token, order.id, [[item.id, '3']]),
        reasonCommand(server, token, order.id, 'cancel', 'Carrera'),
      ]);
      expect(statuses([received, cancelled])).toEqual([200, 409]);
      const loser = received.status === 409 ? received : cancelled;
      expect(loser.body.errorCode).toBe('invalid_document_state');
      const movements = await prisma.inventoryMovement.count({
        where: { organizationId: org.id, goodsReceipt: { purchaseOrderId: order.id } },
      });
      const final = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: order.id } });
      if (cancelled.status === 200) {
        expect([final.status, movements]).toEqual(['cancelled', 0]);
      } else {
        expect([final.status, movements]).toEqual(['partially_received', 1]);
      }
    }
  });

  it('dos recepciones simultáneas con la misma factura del mismo proveedor → una 409', async () => {
    for (let i = 0; i < 5; i++) {
      const [o1, o2] = [await authorizedOrder('1'), await authorizedOrder('1')];
      const invoiceFolio = `FC-${Date.now()}-${i}`;
      const responses = await Promise.all([
        receiveOrder(server, token, o1.id, [[o1.items[0].id, '1']], { invoiceFolio }),
        receiveOrder(server, token, o2.id, [[o2.items[0].id, '1']], { invoiceFolio }),
      ]);
      expect(statuses(responses)).toEqual([200, 409]);
      expect(responses.find((r) => r.status === 409)!.body.errorCode).toBe(
        'duplicate_supplier_invoice',
      );
    }
  });

  it('la misma clave en paralelo: recibir → una repetición; directa → una repetición y una sola orden', async () => {
    const order = await authorizedOrder();
    const key = newKey();
    const items: [string, string][] = [[order.items[0].id, '2']];
    const received = await Promise.all([
      receiveOrder(server, token, order.id, items, {}, key),
      receiveOrder(server, token, order.id, items, {}, key),
    ]);
    expect(statuses(received)).toEqual([200, 200]);
    expect(replayHeaders(received)).toEqual(['no', 'true']);
    expect(received[0].body.receiptId).toBe(received[1].body.receiptId);

    const before = await purchaseCounts(prisma, org.id);
    const v = await createSellable(server, adminToken, pza);
    const directBody = orderBody(supplierId, principal, [
      { variantId: v.id, quantity: '2', unitCost: '3.0000' },
    ]);
    const directKey = newKey();
    const direct = await Promise.all([
      receiveDirect(server, token, directBody, directKey),
      receiveDirect(server, token, directBody, directKey),
    ]);
    expect(statuses(direct), JSON.stringify(direct.map((r) => r.body))).toEqual([201, 201]);
    expect(replayHeaders(direct)).toEqual(['no', 'true']);
    expect(direct[0].body.document.id).toBe(direct[1].body.document.id);
    const after = await purchaseCounts(prisma, org.id);
    expect(after.purchaseOrders - before.purchaseOrders).toBe(1);
    expect(after.goodsReceipts - before.goodsReceipts).toBe(1);
  });

  it('criterio 27: dos altas simultáneas en la misma sucursal reciben folios consecutivos', async () => {
    const v = await createSellable(server, adminToken, pza);
    const body = orderBody(supplierId, principal, [
      { variantId: v.id, quantity: '1', unitCost: '1.0000' },
    ]);
    const orders = await Promise.all([
      createDraft(server, token, body),
      createDraft(server, token, body),
    ]);
    const numbers = orders
      .map((o) => Number(o.folio.slice(o.folio.lastIndexOf('-') + 1)))
      .sort((a, b) => a - b);
    expect(numbers[1] - numbers[0]).toBe(1);
  });
});
