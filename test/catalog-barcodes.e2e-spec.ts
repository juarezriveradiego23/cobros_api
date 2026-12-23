import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { Variant } from '../src/modules/catalog/catalog.types.js';
import { ean13CheckDigit } from '../src/modules/catalog/domain/ean13.js';
import { createTestApp } from './support/app.js';
import { bearer, createProduct, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
} from './support/fixtures.js';

// AC 14, 15, 16 y 17: SKU y códigos únicos, principal, generación en
// paralelo y búsqueda del POS.
describe('Catálogo: SKU y códigos de barras (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let token: string;
  let pza: string;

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
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const post = (path: string) =>
    request(server).post(`/api/v1${path}`).set(bearer(token));
  const codesOf = (variant: Variant) =>
    variant.barcodes.map((b) => [b.code, b.isPrimary]);

  describe('AC 14: sku_taken', () => {
    it('con otra capitalización, en variante inactiva, al agregar y al editar', async () => {
      const s = uniqueSuffix();
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ sku: `Taken-${s}` }, { sku: `Inact-${s}` }],
      });
      await post(`/variants/${product.variants[1].id}/deactivate`).expect(200);
      for (const sku of [`TAKEN-${s}`, `inact-${s}`]) {
        const res = await post('/products')
          .send({ name: 'Choca', unitId: pza, variants: [{ sku }] })
          .expect(409);
        expect(res.body.errorCode).toBe('sku_taken');
      }
      const added = await post(`/products/${product.id}/variants`)
        .send({ sku: `taken-${s}` })
        .expect(409);
      expect(added.body.errorCode).toBe('sku_taken');
      const other = await createProduct(server, token, { unitId: pza });
      const edited = await request(server)
        .patch(`/api/v1/variants/${other.variants[0].id}`)
        .set(bearer(token))
        .send({ sku: `taken-${s}` })
        .expect(409);
      expect(edited.body.errorCode).toBe('sku_taken');
    });
  });

  describe('AC 15: barcode_taken y principal', () => {
    it('un código de otra variante → 409 barcode_taken (alta, agregar)', async () => {
      const code = `BT-${uniqueSuffix()}`;
      const owner = await createProduct(server, token, {
        unitId: pza,
        variants: [{ barcodes: [code] }],
      });
      const res = await post('/products')
        .send({ name: 'Choca', unitId: pza, variants: [{ barcodes: [code] }] })
        .expect(409);
      expect(res.body.errorCode).toBe('barcode_taken');
      const other = await createProduct(server, token, { unitId: pza });
      const add = await post(`/variants/${other.variants[0].id}/barcodes`)
        .send({ code })
        .expect(409);
      expect(add.body.errorCode).toBe('barcode_taken');
      expect(owner.variants[0].barcodes[0]).toMatchObject({
        code,
        isPrimary: true,
        source: 'captured',
      });
    });

    it('ABC-1 y abc-1 conviven y by-barcode/abc-1 devuelve solo el suyo', async () => {
      const s = uniqueSuffix().toUpperCase();
      const upper = await createProduct(server, token, {
        unitId: pza,
        variants: [{ barcodes: [`ABC-${s}`] }],
      });
      const lower = await createProduct(server, token, {
        unitId: pza,
        variants: [{ barcodes: [`abc-${s.toLowerCase()}`] }],
      });
      const res = await request(server)
        .get(`/api/v1/products/by-barcode/abc-${s.toLowerCase()}`)
        .set(bearer(token))
        .expect(200);
      expect(res.body.variant.id).toBe(lower.variants[0].id);
      expect(res.body.variant.id).not.toBe(upper.variants[0].id);
    });

    it('el primero queda principal; marcar y quitar dejan exactamente uno', async () => {
      const product = await createProduct(server, token, { unitId: pza });
      const id = product.variants[0].id;
      const s = uniqueSuffix();
      const first = await post(`/variants/${id}/barcodes`)
        .send({ code: `P1-${s}` })
        .expect(201);
      expect(codesOf(first.body)).toEqual([[`P1-${s}`, true]]);
      await post(`/variants/${id}/barcodes`)
        .send({ code: `P2-${s}` })
        .expect(201);
      const third = await post(`/variants/${id}/barcodes`)
        .send({ code: `P3-${s}`, isPrimary: true })
        .expect(201);
      // Principal primero, luego por created_at.
      expect(codesOf(third.body)).toEqual([
        [`P3-${s}`, true],
        [`P1-${s}`, false],
        [`P2-${s}`, false],
      ]);
      const p2 = (third.body as Variant).barcodes.find(
        (b) => b.code === `P2-${s}`,
      )!;
      const marked = await post(`/variants/${id}/barcodes/${p2.id}/primary`)
        .send()
        .expect(200);
      expect(codesOf(marked.body).filter(([, primary]) => primary)).toEqual([
        [`P2-${s}`, true],
      ]);
      const removed = await request(server)
        .delete(`/api/v1/variants/${id}/barcodes/${p2.id}`)
        .set(bearer(token))
        .expect(200);
      // Pasa a principal el restante más antiguo (P1).
      expect(codesOf(removed.body)).toEqual([
        [`P1-${s}`, true],
        [`P3-${s}`, false],
      ]);
      expect(await countAudit(prisma, 'barcodes.added')).toBeGreaterThanOrEqual(
        3,
      );
      expect(await countAudit(prisma, 'barcodes.removed', p2.id)).toBe(1);
      expect(await countAudit(prisma, 'barcodes.primary_changed', p2.id)).toBe(
        1,
      );
      const missing = await request(server)
        .delete(`/api/v1/variants/${id}/barcodes/${p2.id}`)
        .set(bearer(token))
        .expect(404);
      expect(missing.body.errorCode).toBe('barcode_not_found');
    });
  });

  describe('AC 16: generación', () => {
    it('diez generaciones en paralelo dan diez EAN-13 distintos y válidos; la 11.ª → 409', async () => {
      const product = await createProduct(server, token, { unitId: pza });
      const id = product.variants[0].id;
      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          post(`/variants/${id}/barcodes/generate`).send(),
        ),
      );
      expect(responses.map((r) => r.status)).toEqual(
        Array.from({ length: 10 }, () => 201),
      );
      const variant = await request(server)
        .get(`/api/v1/products/${product.id}`)
        .set(bearer(token))
        .expect(200);
      const barcodes = (variant.body.variants[0] as Variant).barcodes;
      const codes = barcodes.map((b) => b.code);
      expect(new Set(codes).size).toBe(10);
      expect(barcodes.filter((b) => b.isPrimary)).toHaveLength(1);
      for (const code of codes) {
        expect(code).toMatch(/^2\d{12}$/);
        expect(Number(code[12])).toBe(ean13CheckDigit(code.slice(0, 12)));
      }
      expect(barcodes.every((b) => b.source === 'generated')).toBe(true);
      const eleventh = await post(`/variants/${id}/barcodes/generate`)
        .send()
        .expect(409);
      expect(eleventh.body.errorCode).toBe('too_many_barcodes');
      const added = await post(`/variants/${id}/barcodes`)
        .send({ code: `X-${uniqueSuffix()}` })
        .expect(409);
      expect(added.body.errorCode).toBe('too_many_barcodes');
    });
  });

  describe('AC 17: búsqueda por código', () => {
    it('devuelve la variante y su precio con desglose', async () => {
      const code = `750${Date.now()}`;
      const product = await createProduct(server, token, {
        unitId: pza,
        taxProfile: 'IVA_8',
        variants: [
          {
            sku: `LK-${uniqueSuffix()}`,
            attributes: [{ name: 'talla', value: 'M' }],
            price: '99.90',
            barcodes: [code],
          },
        ],
      });
      const res = await request(server)
        .get(`/api/v1/products/by-barcode/${code}`)
        .set(bearer(token))
        .expect(200);
      expect(res.body).toEqual({
        product: {
          id: product.id,
          name: product.name,
          taxProfile: 'IVA_8',
          unit: expect.objectContaining({ id: pza, code: 'pza' }),
        },
        variant: {
          id: product.variants[0].id,
          name: 'M',
          sku: product.variants[0].sku,
          attributes: [{ name: 'talla', value: 'M' }],
        },
        barcode: { code, isPrimary: true },
        price: {
          price: '99.90',
          base: '92.50',
          tax: '7.40',
          taxProfile: 'IVA_8',
          taxRate: '0.08',
          validFrom: expect.any(String),
        },
      });
    });

    it('sin precio → price null; producto o variante inactivos → 404', async () => {
      const s = uniqueSuffix();
      const product = await createProduct(server, token, {
        unitId: pza,
        variants: [{ barcodes: [`NP-${s}`] }, { barcodes: [`IV-${s}`] }],
      });
      const lookup = (code: string) =>
        request(server)
          .get(`/api/v1/products/by-barcode/${code}`)
          .set(bearer(token));
      expect((await lookup(`NP-${s}`).expect(200)).body.price).toBeNull();
      await post(`/variants/${product.variants[1].id}/deactivate`).expect(200);
      const variantOff = await lookup(`IV-${s}`).expect(404);
      expect(variantOff.body.errorCode).toBe('barcode_not_found');
      await post(`/products/${product.id}/deactivate`).expect(200);
      const productOff = await lookup(`NP-${s}`).expect(404);
      expect(productOff.body.errorCode).toBe('barcode_not_found');
    });

    it('código inexistente o con formato imposible → 404 barcode_not_found', async () => {
      for (const code of ['NO-EXISTE-1', 'con%20espacio', 'x'.repeat(33)]) {
        const res = await request(server)
          .get(`/api/v1/products/by-barcode/${code}`)
          .set(bearer(token))
          .expect(404);
        expect(res.body.errorCode).toBe('barcode_not_found');
      }
    });
  });
});
