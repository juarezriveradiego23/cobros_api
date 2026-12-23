import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type {
  ProductDetail,
  ProductSummary,
} from '../src/modules/catalog/catalog.types.js';
import { createTestApp } from './support/app.js';
import {
  bearer,
  createProduct,
  tinyJpeg,
  tokenFor,
  unitId,
} from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
} from './support/fixtures.js';

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

// AC 4, y AC 14/15 entre organizaciones: el administrador de
// B no ve ni toca nada de A; el mismo SKU y código se aceptan en B.
describe('Catálogo: aislamiento entre organizaciones (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let orgA: TestOrganization;
  let orgB: TestOrganization;
  let tokenA: string;
  let tokenB: string;
  let unitA: string;
  let unitB: string;
  let categoryA: string;
  let brandA: string;
  let productA: ProductDetail;
  let imageA: string;
  const sku = `TEN-${uniqueSuffix()}`;
  const code = `TEN-${uniqueSuffix()}`;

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
    unitA = await unitId(prisma, orgA.id, 'pza');
    unitB = await unitId(prisma, orgB.id, 'pza');
    categoryA = (
      await request(server)
        .post('/api/v1/categories')
        .set(bearer(tokenA))
        .send({ name: 'Solo de A' })
        .expect(201)
    ).body.id;
    brandA = (
      await request(server)
        .post('/api/v1/brands')
        .set(bearer(tokenA))
        .send({ name: 'Marca de A' })
        .expect(201)
    ).body.id;
    productA = await createProduct(server, tokenA, {
      unitId: unitA,
      name: 'Producto de A',
      categoryId: categoryA,
      brandId: brandA,
      variants: [{ sku, price: '10.00', barcodes: [code] }],
    });
    imageA = (
      await request(server)
        .post(`/api/v1/products/${productA.id}/images`)
        .set(bearer(tokenA))
        .attach('file', tinyJpeg(), {
          filename: 'a.jpg',
          contentType: 'image/jpeg',
        })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const asB = (method: Method, path: string) =>
    request(server)[method](`/api/v1${path}`).set(bearer(tokenB));

  it('404 product_not_found en detalle (con sus imágenes), edición, estado y alta de variante', async () => {
    const id = productA.id;
    const cases: [Method, string, object][] = [
      ['get', `/products/${id}`, {}],
      ['patch', `/products/${id}`, { name: 'Intruso' }],
      ['post', `/products/${id}/deactivate`, {}],
      ['post', `/products/${id}/reactivate`, {}],
      ['post', `/products/${id}/variants`, {}],
    ];
    for (const [method, path, body] of cases) {
      const res = await asB(method, path).send(body);
      expect([path, res.status, res.body.errorCode]).toEqual([
        path,
        404,
        'product_not_found',
      ]);
    }
  });

  it('404 variant_not_found en variante, precio, historial y códigos', async () => {
    const id = productA.variants[0].id;
    const barcodeId = productA.variants[0].barcodes[0].id;
    const cases: [Method, string, object][] = [
      ['patch', `/variants/${id}`, { name: 'Intruso' }],
      ['post', `/variants/${id}/deactivate`, {}],
      ['post', `/variants/${id}/reactivate`, {}],
      ['put', `/variants/${id}/price`, { price: '1.00' }],
      ['get', `/variants/${id}/prices`, {}],
      ['post', `/variants/${id}/barcodes`, { code: `INT-${uniqueSuffix()}` }],
      ['post', `/variants/${id}/barcodes/generate`, {}],
      ['post', `/variants/${id}/barcodes/${barcodeId}/primary`, {}],
      ['delete', `/variants/${id}/barcodes/${barcodeId}`, {}],
    ];
    for (const [method, path, body] of cases) {
      const res = await asB(method, path).send(body);
      expect([path, res.status, res.body.errorCode]).toEqual([
        path,
        404,
        'variant_not_found',
      ]);
    }
    // Nada cambió en A.
    const detail = await request(server)
      .get(`/api/v1/products/${productA.id}`)
      .set(bearer(tokenA))
      .expect(200);
    expect(detail.body.variants[0]).toMatchObject({
      isActive: true,
      price: { price: '10.00' },
      barcodes: [{ code, isPrimary: true }],
    });
  });

  it('404 al subir, ver, ordenar, marcar y quitar imágenes de A', async () => {
    const id = productA.id;
    const upload = await asB('post', `/products/${id}/images`)
      .attach('file', tinyJpeg(), {
        filename: 'b.jpg',
        contentType: 'image/jpeg',
      })
      .expect(404);
    expect(upload.body.errorCode).toBe('product_not_found');
    const cases: [Method, string, object, string][] = [
      [
        'get',
        `/products/${id}/images/${imageA}/content`,
        {},
        'image_not_found',
      ],
      [
        'put',
        `/products/${id}/images/order`,
        { imageIds: [imageA] },
        'product_not_found',
      ],
      [
        'post',
        `/products/${id}/images/${imageA}/primary`,
        {},
        'product_not_found',
      ],
      ['delete', `/products/${id}/images/${imageA}`, {}, 'product_not_found'],
    ];
    for (const [method, path, body, errorCode] of cases) {
      const res = await asB(method, path).send(body);
      expect([path, res.status, res.body.errorCode]).toEqual([
        path,
        404,
        errorCode,
      ]);
    }
    // Con un producto propio y la imagen de A tampoco.
    const productB = await createProduct(server, tokenB, { unitId: unitB });
    const own = await asB(
      'get',
      `/products/${productB.id}/images/${imageA}/content`,
    ).expect(404);
    expect(own.body.errorCode).toBe('image_not_found');
    const remove = await asB(
      'delete',
      `/products/${productB.id}/images/${imageA}`,
    ).expect(404);
    expect(remove.body.errorCode).toBe('image_not_found');
    // La imagen de A sigue igual y A la ve.
    const detail = await request(server)
      .get(`/api/v1/products/${id}`)
      .set(bearer(tokenA))
      .expect(200);
    expect(detail.body.images).toMatchObject([
      { id: imageA, isPrimary: true, position: 0 },
    ]);
    await request(server)
      .get(`/api/v1/products/${id}/images/${imageA}/content`)
      .set(bearer(tokenA))
      .expect(200);
  });

  it('404 en categoría, marca y unidad de A', async () => {
    const cases: [string, string][] = [
      [`/categories/${categoryA}`, 'category_not_found'],
      [`/brands/${brandA}`, 'brand_not_found'],
      [`/units/${unitA}`, 'unit_not_found'],
    ];
    for (const [path, errorCode] of cases) {
      const res = await asB('patch', path).send({ name: 'Intruso' });
      expect([path, res.status, res.body.errorCode]).toEqual([
        path,
        404,
        errorCode,
      ]);
      const off = await asB('post', `${path}/deactivate`).send();
      expect(off.status).toBe(404);
    }
  });

  it('by-barcode con un código de A → 404 barcode_not_found', async () => {
    const res = await asB('get', `/products/by-barcode/${code}`).expect(404);
    expect(res.body.errorCode).toBe('barcode_not_found');
  });

  it('el listado y la taxonomía de B no contienen nada de A', async () => {
    const all = await asB('get', '/products?status=all&pageSize=100').expect(
      200,
    );
    expect(all.body.items.map((i: ProductSummary) => i.id)).not.toContain(
      productA.id,
    );
    for (const term of [sku, code, 'Producto de A']) {
      const res = await asB(
        'get',
        `/products?status=all&search=${encodeURIComponent(term)}`,
      ).expect(200);
      expect(res.body.items.map((i: ProductSummary) => i.id)).not.toContain(
        productA.id,
      );
    }
    const byCategory = await asB(
      'get',
      `/products?status=all&categoryId=${categoryA}`,
    ).expect(200);
    expect(byCategory.body.total).toBe(0);
    for (const path of [
      '/categories?status=all',
      '/brands?status=all',
      '/units?status=all',
    ]) {
      const res = await asB('get', path).expect(200);
      const ids = res.body.map((row: { id: string }) => row.id);
      expect(ids).not.toContain(categoryA);
      expect(ids).not.toContain(brandA);
      expect(ids).not.toContain(unitA);
    }
  });

  it('categoría, marca o unidad de A en un cuerpo de B → 400 invalid_*', async () => {
    const cases: [Record<string, string>, string][] = [
      [{ unitId: unitA }, 'invalid_unit'],
      [{ unitId: unitB, categoryId: categoryA }, 'invalid_category'],
      [{ unitId: unitB, brandId: brandA }, 'invalid_brand'],
    ];
    for (const [body, errorCode] of cases) {
      const res = await asB('post', '/products')
        .send({ name: 'Cruzado', ...body })
        .expect(400);
      expect(res.body.errorCode).toBe(errorCode);
    }
    const productB = await createProduct(server, tokenB, { unitId: unitB });
    for (const [body, errorCode] of cases) {
      const { unitId: _unit, ...rest } = body;
      const patchBody = body.unitId === unitB ? rest : body;
      const res = await asB('patch', `/products/${productB.id}`)
        .send(patchBody)
        .expect(400);
      expect(res.body.errorCode).toBe(errorCode);
    }
    const parent = await asB('post', '/categories')
      .send({ name: 'Hija cruzada', parentId: categoryA })
      .expect(400);
    expect(parent.body.errorCode).toBe('invalid_category_parent');
  });

  it('el mismo SKU y código de A se aceptan en B', async () => {
    const productB = await createProduct(server, tokenB, {
      unitId: unitB,
      variants: [{ sku, barcodes: [code] }],
    });
    expect(productB.variants[0]).toMatchObject({
      sku,
      barcodes: [{ code, isPrimary: true }],
    });
    const lookupB = await asB('get', `/products/by-barcode/${code}`).expect(
      200,
    );
    expect(lookupB.body.product.id).toBe(productB.id);
  });
});
