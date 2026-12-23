import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { PriceHistoryEntry } from '../src/modules/catalog/catalog.types.js';
import { createTestApp } from './support/app.js';
import { bearer, createProduct, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
  type TestUser,
} from './support/fixtures.js';

// AC 9 (un caso por tasa), 10, 11, 12 y 30; precio ∥ cambio de perfil (§5.3).
describe('Catálogo: precios (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let admin: TestUser;
  let token: string;
  let pza: string;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    admin = await createUser(prisma, { organization: org, roles: ['admin'] });
    token = await tokenFor(server, org, admin);
    pza = await unitId(prisma, org.id, 'pza');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const putPrice = (variantId: string, price: unknown) =>
    request(server)
      .put(`/api/v1/variants/${variantId}/price`)
      .set(bearer(token))
      .send({ price });
  const history = async (variantId: string): Promise<PriceHistoryEntry[]> =>
    (
      await request(server)
        .get(`/api/v1/variants/${variantId}/prices`)
        .set(bearer(token))
        .expect(200)
    ).body;

  describe('AC 9 y AC 10: desglose por tasa con cadenas de 2 decimales', () => {
    it.each([
      ['IVA_16', '116.00', '100.00', '16.00', '0.16'],
      ['IVA_16', '99.90', '86.12', '13.78', '0.16'],
      ['IVA_8', '99.90', '92.50', '7.40', '0.08'],
      ['IVA_0', '99.90', '99.90', '0.00', '0.00'],
      ['EXENTO', '99.90', '99.90', '0.00', '0.00'],
    ])(
      '%s %s → base %s, IVA %s',
      async (taxProfile, price, base, tax, rate) => {
        const product = await createProduct(server, token, {
          unitId: pza,
          taxProfile,
          variants: [{ price }],
        });
        expect(product.taxProfile).toBe(taxProfile);
        expect(product.variants[0].price).toMatchObject({
          price,
          base,
          tax,
          taxProfile,
          taxRate: rate,
        });
      },
    );

    it('"100" y "99.9" se devuelven como "100.00" y "99.90"', async () => {
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ price: '100' }, { price: '99.9' }],
      });
      expect(product.variants.map((v) => v.price?.price)).toEqual([
        '100.00',
        '99.90',
      ]);
      const res = await putPrice(product.variants[0].id, '8').expect(200);
      expect(res.body.price).toMatchObject({
        price: '8.00',
        base: '6.90',
        tax: '1.10',
      });
    });

    it.each(['0', '-1.00', '10.001', 'abc', '10000000.00', 99.9])(
      'PUT price %j → 400 validation_failed',
      async (price) => {
        const product = await createProduct(server, token, { unitId: pza });
        const res = await putPrice(product.variants[0].id, price).expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      },
    );
  });

  describe('AC 11: historial', () => {
    it('99.90 → 109.90: dos filas, la anterior cerrada, detalle 109.90 y auditoría', async () => {
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ price: '99.90' }],
      });
      const variant = product.variants[0];
      const res = await putPrice(variant.id, '109.90').expect(200);
      expect(res.body.price).toMatchObject({
        price: '109.90',
        base: '94.74',
        tax: '15.16',
      });
      const rows = await history(variant.id);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        price: '109.90',
        base: '94.74',
        tax: '15.16',
        taxProfile: 'IVA_16',
        taxRate: '0.16',
        reason: 'price_changed',
        validTo: null,
        createdBy: { id: admin.id, username: admin.username },
      });
      expect(rows[1]).toMatchObject({
        price: '99.90',
        base: '86.12',
        tax: '13.78',
        reason: 'initial',
        validTo: rows[0].validFrom,
      });
      const detail = await request(server)
        .get(`/api/v1/products/${product.id}`)
        .set(bearer(token))
        .expect(200);
      expect(detail.body.variants[0].price.price).toBe('109.90');

      const audits = await prisma.auditLog.findMany({
        where: { action: 'prices.changed', entityId: variant.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(audits).toHaveLength(2);
      expect(audits[0].metadata).toMatchObject({
        reason: 'initial',
        before: null,
      });
      expect(audits[1]).toMatchObject({
        actorUserId: admin.id,
        entityType: 'product_variant',
        metadata: {
          productId: product.id,
          sku: variant.sku,
          reason: 'price_changed',
          before: { price: '99.90', taxProfile: 'IVA_16', taxRate: '0.16' },
          after: { price: '109.90', taxProfile: 'IVA_16', taxRate: '0.16' },
        },
      });
    });

    it('el mismo precio no crea fila ni auditoría', async () => {
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ price: '50.00' }],
      });
      await putPrice(product.variants[0].id, '50').expect(200);
      expect(await history(product.variants[0].id)).toHaveLength(1);
    });

    it('dos PUT simultáneos dejan exactamente un precio vigente', async () => {
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ price: '10.00' }],
      });
      const id = product.variants[0].id;
      const responses = await Promise.all([
        putPrice(id, '11.00'),
        putPrice(id, '12.00'),
      ]);
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      expect(
        await prisma.productPrice.count({
          where: { variantId: id, validTo: null },
        }),
      ).toBe(1);
      expect(await history(id)).toHaveLength(3);
    });
  });

  describe('AC 12: cambio de perfil de IVA', () => {
    it('IVA_16 → IVA_0 conserva el precio, base = precio, IVA 0.00, historial y auditoría', async () => {
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ price: '99.90' }, {}],
      });
      const res = await request(server)
        .patch(`/api/v1/products/${product.id}`)
        .set(bearer(token))
        .send({ taxProfile: 'IVA_0' })
        .expect(200);
      expect(res.body.taxProfile).toBe('IVA_0');
      expect(res.body.variants[0].price).toMatchObject({
        price: '99.90',
        base: '99.90',
        tax: '0.00',
        taxProfile: 'IVA_0',
        taxRate: '0.00',
      });
      expect(res.body.variants[1].price).toBeNull();
      const rows = await history(product.variants[0].id);
      expect(rows.map((r) => [r.reason, r.taxProfile, r.base])).toEqual([
        ['tax_profile_changed', 'IVA_0', '99.90'],
        ['initial', 'IVA_16', '86.12'],
      ]);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'products.tax_profile_changed', entityId: product.id },
      });
      expect(audit.metadata).toEqual({
        before: 'IVA_16',
        after: 'IVA_0',
        repricedVariants: 1,
      });
    });

    it('un cambio de precio y uno de perfil en paralelo terminan con la tasa del perfil final', async () => {
      for (let round = 0; round < 3; round++) {
        const product = await createProduct(server, token, {
          unitId: pza,
          variants: [{ price: '100.00' }, { price: '200.00' }],
        });
        const [price, profile] = await Promise.all([
          putPrice(product.variants[0].id, '150.00'),
          request(server)
            .patch(`/api/v1/products/${product.id}`)
            .set(bearer(token))
            .send({ taxProfile: 'IVA_8' }),
        ]);
        expect([price.status, profile.status]).toEqual([200, 200]);
        const current = await prisma.productPrice.findMany({
          where: {
            variantId: { in: product.variants.map((v) => v.id) },
            validTo: null,
          },
          orderBy: { price: 'asc' },
        });
        expect(
          current.map((row) => [row.price.toFixed(2), row.taxProfile]),
        ).toEqual([
          ['150.00', 'IVA_8'],
          ['200.00', 'IVA_8'],
        ]);
      }
    });
  });

  describe('AC 30: editar precio y código mueve updated_at', () => {
    it('el precio vigente, el código y la variante avanzan su updated_at', async () => {
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ price: '10.00', barcodes: ['AC30-0001', 'AC30-0002'] }],
      });
      const variantId = product.variants[0].id;
      const maxUpdated = async (table: 'productPrice' | 'barcode') => {
        const result =
          table === 'productPrice'
            ? await prisma.productPrice.aggregate({
                where: { variantId },
                _max: { updatedAt: true },
              })
            : await prisma.barcode.aggregate({
                where: { variantId },
                _max: { updatedAt: true },
              });
        return result._max.updatedAt?.getTime() ?? 0;
      };
      const variantUpdated = async () =>
        (
          await prisma.productVariant.findUniqueOrThrow({
            where: { id: variantId },
          })
        ).updatedAt.getTime();

      const priceBefore = await maxUpdated('productPrice');
      await new Promise((resolve) => setTimeout(resolve, 5));
      await putPrice(variantId, '11.00').expect(200);
      expect(await maxUpdated('productPrice')).toBeGreaterThan(priceBefore);

      const codeBefore = await maxUpdated('barcode');
      const second = product.variants[0].barcodes[1];
      await new Promise((resolve) => setTimeout(resolve, 5));
      await request(server)
        .post(`/api/v1/variants/${variantId}/barcodes/${second.id}/primary`)
        .set(bearer(token))
        .expect(200);
      expect(await maxUpdated('barcode')).toBeGreaterThan(codeBefore);

      const variantBefore = await variantUpdated();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await request(server)
        .delete(`/api/v1/variants/${variantId}/barcodes/${second.id}`)
        .set(bearer(token))
        .expect(200);
      expect(await variantUpdated()).toBeGreaterThan(variantBefore);
    });
  });
});
