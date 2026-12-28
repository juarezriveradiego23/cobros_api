import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type {
  AdjustmentDetail,
  OperationResult,
  TransferDetail,
} from '../src/modules/inventory/inventory.types.js';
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
  createVariantFor,
  createWarehouse,
  expectReconciled,
  newKey,
  onHand,
  stockIn,
} from './support/inventory.js';

type Response = request.Response;

/** Uno 200 y otro 409 con ese `errorCode`, en cualquier orden. */
function expectOneWins(results: Response[], errorCode: string): Response {
  const statuses = results.map((r) => r.status).sort((x, y) => x - y);
  expect(statuses, JSON.stringify(results.map((r) => r.body))).toEqual([
    200, 409,
  ]);
  const loser = results.find((r) => r.status === 409)!;
  expect(loser.body.errorCode).toBe(errorCode);
  return loser;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// AC 6 y AC 7; orden de bloqueos (design §5.7, §7.1, §8).
describe('Inventario: concurrencia e idempotencia (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let token: string;
  let pza: string;
  let kg: string;
  let principal: string;

  const post = (path: string) =>
    request(server).post(`/api/v1${path}`).set(bearer(token));
  const apply = (id: string, key = newKey()) =>
    post(`/inventory/adjustments/${id}/apply`).set('Idempotency-Key', key);
  const send = (id: string, key = newKey()) =>
    post(`/inventory/transfers/${id}/send`).set('Idempotency-Key', key);
  const receive = (
    id: string,
    items: { itemId: string; receivedQuantity: string }[],
    key = newKey(),
  ) =>
    post(`/inventory/transfers/${id}/receive`)
      .set('Idempotency-Key', key)
      .send({ items });
  const destination = () =>
    createWarehouse(server, token, org.branchId, `d-${uniqueSuffix()}`);

  async function adjustmentDraft(
    items: Record<string, unknown>[],
    reason = 'shrinkage',
  ): Promise<AdjustmentDetail> {
    const res = await post('/inventory/adjustments').send({
      warehouseId: principal,
      reason,
      items,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as AdjustmentDetail;
  }

  async function transferDraft(
    destinationWarehouseId: string,
    items: { variantId: string; quantity: string }[],
  ): Promise<TransferDetail> {
    const res = await post('/inventory/transfers').send({
      sourceWarehouseId: principal,
      destinationWarehouseId,
      items,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as TransferDetail;
  }

  const movementCount = (where: Record<string, unknown>) =>
    prisma.inventoryMovement.count({
      where: { organizationId: org.id, ...where },
    });

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    token = await tokenFor(server, org, admin);
    pza = await unitId(prisma, org.id, 'pza');
    kg = await unitId(prisma, org.id, 'kg');
    principal = (
      await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: { organizationId: org.id, code: 'principal' },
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

  describe('AC 6: dos salidas de 4 con existencia 5', () => {
    it('dos ajustes a la vez: un 200, un 409 insufficient_stock; existencia 1 y un solo movimiento', async () => {
      const v = await createVariantFor(server, token, pza);
      await stockIn(server, token, principal, [
        { variantId: v.id, quantity: '5', unitCost: '10.0000' },
      ]);
      const first = await adjustmentDraft([{ variantId: v.id, quantity: '4' }]);
      const second = await adjustmentDraft([
        { variantId: v.id, quantity: '4' },
      ]);
      const results = await Promise.all([apply(first.id), apply(second.id)]);
      const loser = expectOneWins(results, 'insufficient_stock');
      expect(loser.body).toMatchObject({ line: 1, sku: v.sku, available: '1' });
      expect(await onHand(prisma, org.id, v.id, principal)).toBe('1.000');
      expect(
        await movementCount({ variantId: v.id, type: 'adjustment_out' }),
      ).toBe(1);
      const statuses = await prisma.stockAdjustment.findMany({
        where: { id: { in: [first.id, second.id] } },
        select: { status: true },
      });
      expect(statuses.map((s) => s.status).sort()).toEqual([
        'applied',
        'draft',
      ]);
    });

    it('dos envíos a la vez: un 200, un 409 insufficient_stock; existencia 1 y un solo transfer_out', async () => {
      const v = await createVariantFor(server, token, pza);
      const dest = await destination();
      await stockIn(server, token, principal, [
        { variantId: v.id, quantity: '5', unitCost: '10.0000' },
      ]);
      const first = await transferDraft(dest.id, [
        { variantId: v.id, quantity: '4' },
      ]);
      const second = await transferDraft(dest.id, [
        { variantId: v.id, quantity: '4' },
      ]);
      const results = await Promise.all([send(first.id), send(second.id)]);
      const loser = expectOneWins(results, 'insufficient_stock');
      expect(loser.body.available).toBe('1');
      expect(await onHand(prisma, org.id, v.id, principal)).toBe('1.000');
      expect(
        await movementCount({ variantId: v.id, type: 'transfer_out' }),
      ).toBe(1);
    });
  });

  describe('AC 7: idempotencia', () => {
    it('aplicar con la misma clave seguido y en paralelo: un solo juego de movimientos y de auditoría', async () => {
      const v = await createVariantFor(server, token, pza);
      await stockIn(server, token, principal, [
        { variantId: v.id, quantity: '5', unitCost: '10.0000' },
      ]);
      const sequential = await adjustmentDraft([
        { variantId: v.id, quantity: '1' },
      ]);
      const key = newKey();
      const first = await apply(sequential.id, key);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const again = await apply(sequential.id, key);
      expect(again.status).toBe(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.movements).toEqual(first.body.movements);
      expect(again.body.balances).toEqual(first.body.balances);
      expect(Object.keys(again.body)).not.toContain('replayed');
      // Con el id en mayúsculas sigue siendo la misma operación.
      const upper = await apply(sequential.id.toUpperCase(), key);
      expect(upper.status).toBe(200);
      expect(upper.headers['idempotent-replayed']).toBe('true');
      expect(upper.body.movements).toEqual(first.body.movements);

      const parallel = await adjustmentDraft([
        { variantId: v.id, quantity: '1' },
      ]);
      const parallelKey = newKey();
      const both = await Promise.all([
        apply(parallel.id, parallelKey),
        apply(parallel.id, parallelKey),
      ]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect(
        both.filter((r) => r.headers['idempotent-replayed'] === 'true'),
      ).toHaveLength(1);
      expect(both[0].body.movements).toEqual(both[1].body.movements);

      for (const id of [sequential.id, parallel.id]) {
        expect(await movementCount({ adjustmentId: id })).toBe(1);
        expect(await countAudit(prisma, 'stock_adjustments.applied', id)).toBe(
          1,
        );
      }
      expect(await onHand(prisma, org.id, v.id, principal)).toBe('3.000');
    });

    it('recibir con la misma clave seguido y en paralelo; otra cantidad ("1.2504" frente a "1.250") → 409 idempotency_key_reused', async () => {
      const v = await createVariantFor(server, token, kg);
      const dest = await destination();
      await stockIn(server, token, principal, [
        { variantId: v.id, quantity: '10', unitCost: '8.0000' },
      ]);
      const sendAndItem = async () => {
        const transfer = await transferDraft(dest.id, [
          { variantId: v.id, quantity: '2' },
        ]);
        const sent = await send(transfer.id);
        expect(sent.status, JSON.stringify(sent.body)).toBe(200);
        return {
          id: transfer.id,
          itemId: (sent.body as OperationResult<TransferDetail>).document
            .items[0].id,
        };
      };

      const t1 = await sendAndItem();
      const key = newKey();
      const items = [{ itemId: t1.itemId, receivedQuantity: '1.250' }];
      const first = await receive(t1.id, items, key);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const again = await receive(
        t1.id.toUpperCase(),
        [{ itemId: t1.itemId.toUpperCase(), receivedQuantity: '1.25' }],
        key,
      );
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.movements).toEqual(first.body.movements);
      const other = await receive(
        t1.id,
        [{ itemId: t1.itemId, receivedQuantity: '1.2504' }],
        key,
      );
      expect(other.status).toBe(409);
      expect(other.body.errorCode).toBe('idempotency_key_reused');

      const t2 = await sendAndItem();
      const parallelKey = newKey();
      const both = await Promise.all([
        receive(
          t2.id,
          [{ itemId: t2.itemId, receivedQuantity: '2' }],
          parallelKey,
        ),
        receive(
          t2.id,
          [{ itemId: t2.itemId, receivedQuantity: '2' }],
          parallelKey,
        ),
      ]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect(
        both.filter((r) => r.headers['idempotent-replayed'] === 'true'),
      ).toHaveLength(1);
      expect(both[0].body.movements).toEqual(both[1].body.movements);

      for (const id of [t1.id, t2.id]) {
        expect(
          await movementCount({ transferId: id, type: 'transfer_in' }),
        ).toBe(1);
        expect(await countAudit(prisma, 'stock_transfers.received', id)).toBe(
          1,
        );
      }
      expect(await onHand(prisma, org.id, v.id, dest.id)).toBe('3.250');
    });

    it('misma clave en otro documento → 409 idempotency_key_reused; clave nueva en un aplicado → 409 invalid_document_state; sin clave → 400', async () => {
      const v = await createVariantFor(server, token, pza);
      await stockIn(server, token, principal, [
        { variantId: v.id, quantity: '5', unitCost: '10.0000' },
      ]);
      const one = await adjustmentDraft([{ variantId: v.id, quantity: '1' }]);
      const two = await adjustmentDraft([{ variantId: v.id, quantity: '1' }]);
      const key = newKey();
      expect((await apply(one.id, key)).status).toBe(200);
      const reused = await apply(two.id, key);
      expect([reused.status, reused.body.errorCode]).toEqual([
        409,
        'idempotency_key_reused',
      ]);
      const state = await apply(one.id);
      expect([state.status, state.body.errorCode]).toEqual([
        409,
        'invalid_document_state',
      ]);
      const missing = await post(`/inventory/adjustments/${two.id}/apply`);
      expect([missing.status, missing.body.errorCode]).toEqual([
        400,
        'validation_failed',
      ]);
      expect(await movementCount({ adjustmentId: two.id })).toBe(0);
    });
  });

  it('dos aplicaciones con las mismas variantes en orden inverso de partidas: ninguna da concurrent_update', async () => {
    const x = await createVariantFor(server, token, pza);
    const y = await createVariantFor(server, token, pza);
    const line = (variantId: string) => ({
      variantId,
      quantity: '1',
      direction: 'inbound',
      unitCost: '2.0000',
    });
    for (let round = 0; round < 5; round++) {
      const forward = await adjustmentDraft(
        [line(x.id), line(y.id)],
        'correction',
      );
      const backward = await adjustmentDraft(
        [line(y.id), line(x.id)],
        'correction',
      );
      const results = await Promise.all([
        apply(forward.id),
        apply(backward.id),
      ]);
      expect(results.map((r) => [r.status, r.body.errorCode ?? null])).toEqual([
        [200, null],
        [200, null],
      ]);
    }
    expect(await onHand(prisma, org.id, x.id, principal)).toBe('10.000');
    expect(await onHand(prisma, org.id, y.id, principal)).toBe('10.000');
  });

  it('cambio de predeterminado frente a un envío: el PATCH espera a principal y no toma nuevo antes (§5.7, §7.1)', async () => {
    const nuevo = await createWarehouse(
      server,
      token,
      org.branchId,
      `nuevo-${uniqueSuffix().slice(0, 4)}`,
    );
    // Precondición del orden: principal se creó antes (uuidv7).
    expect(principal < nuevo.id).toBe(true);
    const current = await prisma.warehouse.findUniqueOrThrow({
      where: { id: principal },
    });
    expect(current.isDefault).toBe(true);

    let patch: Promise<Response> | undefined;
    await prisma.$transaction(
      async (tx) => {
        // Como el ledger en un envío: el almacén de origen FOR SHARE.
        await tx.$queryRaw`SELECT id FROM warehouses WHERE id = ${principal}::uuid FOR SHARE`;
        patch = request(server)
          .patch(`/api/v1/warehouses/${nuevo.id}`)
          .set(bearer(token))
          .send({ isDefault: true })
          .then((res) => res);
        // Sondeo con el cliente raíz: dentro de `tx` pg_stat_activity no cambia.
        const deadline = Date.now() + 3_000;
        let waiting = 0;
        while (Date.now() < deadline) {
          const [row] = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
              AND wait_event_type = 'Lock'
              AND query LIKE '%FROM warehouses%FOR UPDATE%'`;
          waiting = row.n;
          if (waiting === 1) break;
          await sleep(50);
        }
        if (waiting !== 1) {
          throw new Error('el PATCH no quedó esperando el bloqueo');
        }
        await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
        // Con el orden anterior el PATCH ya tendría `nuevo` y esto fallaría (55P03/40P01).
        await tx.$queryRaw`SELECT id FROM warehouses WHERE id = ${nuevo.id}::uuid FOR SHARE`;
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
    const res = await patch!;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.isDefault).toBe(true);
    const defaults = await prisma.warehouse.findMany({
      where: {
        organizationId: org.id,
        branchId: org.branchId,
        isDefault: true,
      },
      select: { id: true },
    });
    expect(defaults.map((w) => w.id)).toEqual([nuevo.id]);
  });
});
