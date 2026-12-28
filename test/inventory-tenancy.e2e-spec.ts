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
import {
  createVariantFor,
  createWarehouse,
  expectReconciled,
  newKey,
  stockIn,
} from './support/inventory.js';

type Method = 'get' | 'post' | 'patch' | 'put';

/** Ids de la organización A que el admin de B no debe ver ni tocar. */
interface OrgData {
  principal: string;
  second: string;
  variantId: string;
  productId: string;
  adjustmentDraft: string;
  adjustmentApplied: string;
  transferDraft: string;
  transferSent: string;
  transferItem: string;
}

// AC 4: aislamiento entre organizaciones (design §9.2, §9.6).
describe('Inventario: aislamiento entre organizaciones (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let orgA: TestOrganization;
  let orgB: TestOrganization;
  let tokenA: string;
  let tokenB: string;
  let a: OrgData;
  let b: OrgData;

  const call = (method: Method, path: string, token: string) =>
    request(server)[method](`/api/v1${path}`).set(bearer(token));

  /** Almacenes, existencias y documentos en todos los estados útiles. */
  async function setup(org: TestOrganization, token: string): Promise<OrgData> {
    const pza = await unitId(prisma, org.id, 'pza');
    const principal = (
      await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: { organizationId: org.id, code: 'principal' },
        },
        select: { id: true },
      })
    ).id;
    const second = (
      await createWarehouse(server, token, org.branchId, 'segundo')
    ).id;
    const v = await createVariantFor(server, token, pza);
    const applied = await stockIn(server, token, principal, [
      { variantId: v.id, quantity: '10', unitCost: '5.0000' },
    ]);
    const draft = await call('post', '/inventory/adjustments', token)
      .send({
        warehouseId: principal,
        reason: 'damage',
        items: [{ variantId: v.id, quantity: '1' }],
      })
      .expect(201);
    const transferBody = {
      sourceWarehouseId: principal,
      destinationWarehouseId: second,
      items: [{ variantId: v.id, quantity: '2' }],
    };
    const transferDraft = await call('post', '/inventory/transfers', token)
      .send(transferBody)
      .expect(201);
    const toSend = await call('post', '/inventory/transfers', token)
      .send(transferBody)
      .expect(201);
    const sent = await call(
      'post',
      `/inventory/transfers/${toSend.body.id}/send`,
      token,
    )
      .set('Idempotency-Key', newKey())
      .expect(200);
    return {
      principal,
      second,
      variantId: v.id,
      productId: v.productId,
      adjustmentDraft: draft.body.id,
      adjustmentApplied: applied.document.id,
      transferDraft: transferDraft.body.id,
      transferSent: toSend.body.id,
      transferItem: sent.body.document.items[0].id,
    };
  }

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    orgA = await createOrganization(prisma);
    orgB = await createOrganization(prisma);
    const [adminA, adminB] = await Promise.all([
      createUser(prisma, { organization: orgA, roles: ['admin'] }),
      createUser(prisma, { organization: orgB, roles: ['admin'] }),
    ]);
    tokenA = await tokenFor(server, orgA, adminA);
    tokenB = await tokenFor(server, orgB, adminB);
    a = await setup(orgA, tokenA);
    b = await setup(orgB, tokenB);
  });

  afterAll(async () => {
    await expectReconciled(prisma, orgA.id);
    await expectReconciled(prisma, orgB.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('404 en detalle, edición y comandos de documentos de A', async () => {
    const adjustmentBody = {
      warehouseId: b.principal,
      reason: 'damage',
      items: [{ variantId: b.variantId, quantity: '1' }],
    };
    const transferBody = {
      sourceWarehouseId: b.principal,
      destinationWarehouseId: b.second,
      items: [{ variantId: b.variantId, quantity: '1' }],
    };
    const cases: [Method, string, object, string][] = [
      [
        'get',
        `/inventory/adjustments/${a.adjustmentDraft}`,
        {},
        'adjustment_not_found',
      ],
      [
        'put',
        `/inventory/adjustments/${a.adjustmentDraft}`,
        adjustmentBody,
        'adjustment_not_found',
      ],
      [
        'post',
        `/inventory/adjustments/${a.adjustmentDraft}/apply`,
        {},
        'adjustment_not_found',
      ],
      [
        'post',
        `/inventory/adjustments/${a.adjustmentApplied}/apply`,
        {},
        'adjustment_not_found',
      ],
      [
        'post',
        `/inventory/adjustments/${a.adjustmentDraft}/cancel`,
        {},
        'adjustment_not_found',
      ],
      [
        'get',
        `/inventory/transfers/${a.transferDraft}`,
        {},
        'transfer_not_found',
      ],
      [
        'put',
        `/inventory/transfers/${a.transferDraft}`,
        transferBody,
        'transfer_not_found',
      ],
      [
        'post',
        `/inventory/transfers/${a.transferDraft}/send`,
        {},
        'transfer_not_found',
      ],
      [
        'post',
        `/inventory/transfers/${a.transferSent}/receive`,
        { items: [{ itemId: a.transferItem, receivedQuantity: '2' }] },
        'transfer_not_found',
      ],
      [
        'post',
        `/inventory/transfers/${a.transferDraft}/cancel`,
        {},
        'transfer_not_found',
      ],
      [
        'get',
        `/inventory/variants/${a.variantId}/stock`,
        {},
        'variant_not_found',
      ],
      [
        'get',
        `/inventory/products/${a.productId}/stock`,
        {},
        'product_not_found',
      ],
      [
        'get',
        `/inventory/variants/${a.variantId}/warehouses/${a.principal}/kardex`,
        {},
        'variant_not_found',
      ],
      [
        'get',
        `/inventory/variants/${b.variantId}/warehouses/${a.principal}/kardex`,
        {},
        'warehouse_not_found',
      ],
      [
        'get',
        `/inventory/warehouses/${a.principal}/variants`,
        {},
        'warehouse_not_found',
      ],
      ['get', `/warehouses/${a.principal}`, {}, 'warehouse_not_found'],
      [
        'patch',
        `/warehouses/${a.second}`,
        { name: 'Ajeno' },
        'warehouse_not_found',
      ],
      ['post', `/warehouses/${a.second}/deactivate`, {}, 'warehouse_not_found'],
      ['post', `/warehouses/${a.second}/reactivate`, {}, 'warehouse_not_found'],
    ];
    for (const [method, path, body, errorCode] of cases) {
      const res = await call(method, path, tokenB)
        .set('Idempotency-Key', newKey())
        .send(body);
      expect([method, path, res.status, res.body.errorCode]).toEqual([
        method,
        path,
        404,
        errorCode,
      ]);
    }
    // Nada de A cambió.
    const [adjustment, sent, draft] = await Promise.all([
      prisma.stockAdjustment.findUniqueOrThrow({
        where: { id: a.adjustmentDraft },
      }),
      prisma.stockTransfer.findUniqueOrThrow({ where: { id: a.transferSent } }),
      prisma.stockTransfer.findUniqueOrThrow({
        where: { id: a.transferDraft },
      }),
    ]);
    expect([adjustment.status, sent.status, draft.status]).toEqual([
      'draft',
      'sent',
      'draft',
    ]);
    const second = await prisma.warehouse.findUniqueOrThrow({
      where: { id: a.second },
    });
    expect([second.name, second.isActive]).toEqual(['Almacén segundo', true]);
  });

  it('PUT …/minimum con la variante o el almacén de A → 404 y sin fila nueva', async () => {
    const before = await prisma.inventory.count({
      where: { organizationId: { in: [orgA.id, orgB.id] } },
    });
    const variantOfA = await call(
      'put',
      `/inventory/variants/${a.variantId}/warehouses/${b.second}/minimum`,
      tokenB,
    ).send({ minimumQuantity: '1' });
    expect([variantOfA.status, variantOfA.body.errorCode]).toEqual([
      404,
      'variant_not_found',
    ]);
    const warehouseOfA = await call(
      'put',
      `/inventory/variants/${b.variantId}/warehouses/${a.second}/minimum`,
      tokenB,
    ).send({ minimumQuantity: '1' });
    expect([warehouseOfA.status, warehouseOfA.body.errorCode]).toEqual([
      404,
      'warehouse_not_found',
    ]);
    expect(
      await prisma.inventory.count({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      }),
    ).toBe(before);
  });

  it('400 con almacén, variante o sucursal de A en los cuerpos', async () => {
    const cases: [string, object, string][] = [
      [
        '/inventory/adjustments',
        {
          warehouseId: a.principal,
          reason: 'damage',
          items: [{ variantId: b.variantId, quantity: '1' }],
        },
        'invalid_warehouse',
      ],
      [
        '/inventory/adjustments',
        {
          warehouseId: b.principal,
          reason: 'damage',
          items: [{ variantId: a.variantId, quantity: '1' }],
        },
        'invalid_variant',
      ],
      [
        '/inventory/transfers',
        {
          sourceWarehouseId: a.principal,
          destinationWarehouseId: b.second,
          items: [{ variantId: b.variantId, quantity: '1' }],
        },
        'invalid_warehouse',
      ],
      [
        '/inventory/transfers',
        {
          sourceWarehouseId: b.principal,
          destinationWarehouseId: a.second,
          items: [{ variantId: b.variantId, quantity: '1' }],
        },
        'invalid_warehouse',
      ],
      [
        '/inventory/transfers',
        {
          sourceWarehouseId: b.principal,
          destinationWarehouseId: b.second,
          items: [{ variantId: a.variantId, quantity: '1' }],
        },
        'invalid_variant',
      ],
      [
        '/warehouses',
        { code: 'ajeno', name: 'Ajeno', branchId: orgA.branchId },
        'invalid_branch',
      ],
    ];
    for (const [path, body, errorCode] of cases) {
      const res = await call('post', path, tokenB).send(body);
      expect([path, res.status, res.body.errorCode]).toEqual([
        path,
        400,
        errorCode,
      ]);
    }
    // Editar un borrador de B con datos de A también da 400.
    const edit = await call(
      'put',
      `/inventory/adjustments/${b.adjustmentDraft}`,
      tokenB,
    ).send({
      warehouseId: b.principal,
      reason: 'damage',
      items: [{ variantId: a.variantId, quantity: '1' }],
    });
    expect([edit.status, edit.body.errorCode, edit.body.line]).toEqual([
      400,
      'invalid_variant',
      1,
    ]);
  });

  it('los listados de B no traen ids de A', async () => {
    const idsOfA = Object.values(a).concat(orgA.id, orgA.branchId);
    const paths = [
      '/warehouses?status=all',
      '/inventory/stock?pageSize=100',
      `/inventory/stock?warehouseId=${a.principal}`,
      '/inventory/adjustments?pageSize=100',
      '/inventory/transfers?pageSize=100',
      `/inventory/transfers?warehouseId=${a.principal}`,
      `/inventory/warehouses/${b.principal}/variants?includeInactive=true&pageSize=100`,
      `/inventory/variants/${b.variantId}/stock`,
    ];
    for (const path of paths) {
      const res = await call('get', path, tokenB);
      expect([path, res.status]).toEqual([path, 200]);
      const text = JSON.stringify(res.body);
      expect([path, idsOfA.filter((id) => text.includes(id))]).toEqual([
        path,
        [],
      ]);
    }
    const stockA = await call(
      'get',
      `/inventory/stock?warehouseId=${a.principal}`,
      tokenB,
    );
    expect(stockA.body).toMatchObject({ items: [], total: 0 });
  });
});
