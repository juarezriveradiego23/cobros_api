import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { ProductDetail } from '../src/modules/catalog/catalog.types.js';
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

const ID = '0190d0c0-0000-7000-8000-000000000001';
const OTHER_ID = '0190d0c0-0000-7000-8000-000000000002';

/** Todas las rutas del catálogo de design §6.2. */
const CATALOG_ROUTES: [Method, string][] = [
  ['get', '/products'],
  ['get', '/products/by-barcode/7501055363063'],
  ['get', `/products/${ID}`],
  ['post', '/products'],
  ['patch', `/products/${ID}`],
  ['post', `/products/${ID}/deactivate`],
  ['post', `/products/${ID}/reactivate`],
  ['post', `/products/${ID}/variants`],
  ['patch', `/variants/${ID}`],
  ['post', `/variants/${ID}/deactivate`],
  ['post', `/variants/${ID}/reactivate`],
  ['put', `/variants/${ID}/price`],
  ['get', `/variants/${ID}/prices`],
  ['post', `/variants/${ID}/barcodes`],
  ['post', `/variants/${ID}/barcodes/generate`],
  ['post', `/variants/${ID}/barcodes/${OTHER_ID}/primary`],
  ['delete', `/variants/${ID}/barcodes/${OTHER_ID}`],
  ['post', `/products/${ID}/images`],
  ['get', `/products/${ID}/images/${OTHER_ID}/content`],
  ['put', `/products/${ID}/images/order`],
  ['post', `/products/${ID}/images/${OTHER_ID}/primary`],
  ['delete', `/products/${ID}/images/${OTHER_ID}`],
  ['get', '/categories'],
  ['post', '/categories'],
  ['patch', `/categories/${ID}`],
  ['post', `/categories/${ID}/deactivate`],
  ['post', `/categories/${ID}/reactivate`],
  ['get', '/brands'],
  ['post', '/brands'],
  ['patch', `/brands/${ID}`],
  ['post', `/brands/${ID}/deactivate`],
  ['post', `/brands/${ID}/reactivate`],
  ['get', '/units'],
  ['post', '/units'],
  ['patch', `/units/${ID}`],
  ['post', `/units/${ID}/deactivate`],
  ['post', `/units/${ID}/reactivate`],
];

// AC 1, 2, 3 y 6.
describe('Catálogo: permisos (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let cashierToken: string;
  let warehouseToken: string;
  let pza: string;
  let product: ProductDetail;
  let code: string;
  let imageId: string;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const [admin, cashier, warehouse] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['admin'] }),
      createUser(prisma, { organization: org, roles: ['cashier'] }),
      createUser(prisma, { organization: org, roles: ['warehouse_keeper'] }),
    ]);
    adminToken = await tokenFor(server, org, admin);
    cashierToken = await tokenFor(server, org, cashier);
    warehouseToken = await tokenFor(server, org, warehouse);
    pza = await unitId(prisma, org.id, 'pza');
    code = `PERM-${uniqueSuffix()}`;
    product = await createProduct(server, adminToken, {
      unitId: pza,
      variants: [{ price: '10.00', barcodes: [code] }, {}],
    });
    imageId = (
      await request(server)
        .post(`/api/v1/products/${product.id}/images`)
        .set(bearer(adminToken))
        .attach('file', tinyJpeg(), {
          filename: 'foto.jpg',
          contentType: 'image/jpeg',
        })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const call = (method: Method, path: string, token?: string) => {
    const req = request(server)[method](`/api/v1${path}`);
    return token ? req.set(bearer(token)) : req;
  };

  it('AC 1: sin Authorization toda ruta del catálogo responde 401', async () => {
    const responses = await Promise.all(
      CATALOG_ROUTES.map(([method, path]) => call(method, path).send({})),
    );
    responses.forEach((res, i) => {
      expect([CATALOG_ROUTES[i], res.status]).toEqual([CATALOG_ROUTES[i], 401]);
    });
  });

  describe('AC 2: Cajero', () => {
    it('200 en listado, detalle, búsqueda por código, historial, imagen y taxonomía', async () => {
      const variantId = product.variants[0].id;
      for (const path of [
        '/products',
        `/products/${product.id}`,
        `/products/by-barcode/${code}`,
        `/variants/${variantId}/prices`,
        `/products/${product.id}/images/${imageId}/content`,
        '/categories',
        '/brands',
        '/units',
      ]) {
        const res = await call('get', path, cashierToken);
        expect([path, res.status]).toEqual([path, 200]);
      }
    });

    it('403 permission_denied en todas las escrituras', async () => {
      const variantId = product.variants[0].id;
      const barcodeId = product.variants[0].barcodes[0].id;
      const writes: [Method, string, object][] = [
        ['post', '/products', { name: 'X', unitId: pza }],
        ['patch', `/products/${product.id}`, { name: 'X' }],
        ['post', `/products/${product.id}/variants`, {}],
        ['post', `/products/${product.id}/deactivate`, {}],
        ['post', `/products/${product.id}/reactivate`, {}],
        ['patch', `/variants/${variantId}`, { name: 'X' }],
        ['post', `/variants/${variantId}/deactivate`, {}],
        ['post', `/variants/${variantId}/reactivate`, {}],
        ['put', `/variants/${variantId}/price`, { price: '1.00' }],
        ['post', `/variants/${variantId}/barcodes`, { code: 'CAJ-0001' }],
        ['post', `/variants/${variantId}/barcodes/generate`, {}],
        ['post', `/variants/${variantId}/barcodes/${barcodeId}/primary`, {}],
        ['delete', `/variants/${variantId}/barcodes/${barcodeId}`, {}],
        ['post', `/products/${product.id}/images`, {}],
        [
          'put',
          `/products/${product.id}/images/order`,
          { imageIds: [imageId] },
        ],
        ['post', `/products/${product.id}/images/${imageId}/primary`, {}],
        ['delete', `/products/${product.id}/images/${imageId}`, {}],
        ['post', '/categories', { name: 'X' }],
        ['post', '/brands', { name: 'X' }],
        [
          'post',
          '/units',
          {
            code: 'x',
            name: 'X',
            symbol: 'x',
            allowsFraction: false,
            precision: 0,
          },
        ],
      ];
      for (const [method, path, body] of writes) {
        const res = await call(method, path, cashierToken).send(body);
        expect([method, path, res.status, res.body.errorCode]).toEqual([
          method,
          path,
          403,
          'permission_denied',
        ]);
      }
      // La subida multipart también se rechaza antes de leer el archivo.
      const upload = await call(
        'post',
        `/products/${product.id}/images`,
        cashierToken,
      )
        .attach('file', tinyJpeg(), {
          filename: 'foto.jpg',
          contentType: 'image/jpeg',
        })
        .expect(403);
      expect(upload.body.errorCode).toBe('permission_denied');
      expect(
        await prisma.productImage.count({ where: { productId: product.id } }),
      ).toBe(1);
    });
  });

  describe('AC 3: Almacenista', () => {
    it('crea y edita productos, variantes y códigos sin precio (2xx)', async () => {
      const created = await call('post', '/products', warehouseToken)
        .send({ name: `Almacén ${uniqueSuffix()}`, unitId: pza })
        .expect(201);
      expect(created.body.variants[0].price).toBeNull();
      expect(created.body.taxProfile).toBe('IVA_16');
      await call('patch', `/products/${created.body.id}`, warehouseToken)
        .send({ name: 'Editado por almacén' })
        .expect(200);
      const variant = await call(
        'post',
        `/products/${created.body.id}/variants`,
        warehouseToken,
      )
        .send({ sku: `ALM-${uniqueSuffix()}` })
        .expect(201);
      expect(variant.body.price).toBeNull();
      await call('patch', `/variants/${variant.body.id}`, warehouseToken)
        .send({ name: 'Grande' })
        .expect(200);
      await call(
        'post',
        `/variants/${variant.body.id}/barcodes`,
        warehouseToken,
      )
        .send({ code: `ALM-${uniqueSuffix()}` })
        .expect(201);
      await call(
        'post',
        `/variants/${variant.body.id}/barcodes/generate`,
        warehouseToken,
      ).expect(201);
    });

    it('precio, perfil de IVA y desactivar → 403 sin cambios', async () => {
      const before = await prisma.product.count({
        where: { organizationId: org.id },
      });
      const variantId = product.variants[0].id;
      const forbidden: [Method, string, object][] = [
        [
          'post',
          '/products',
          { name: 'Con precio', unitId: pza, variants: [{ price: '9.90' }] },
        ],
        [
          'post',
          '/products',
          { name: 'Con IVA', unitId: pza, taxProfile: 'IVA_0' },
        ],
        ['patch', `/products/${product.id}`, { taxProfile: 'IVA_16' }],
        ['post', `/products/${product.id}/variants`, { price: '5.00' }],
        ['put', `/variants/${variantId}/price`, { price: '11.00' }],
        ['post', `/products/${product.id}/deactivate`, {}],
        ['post', `/variants/${variantId}/deactivate`, {}],
      ];
      for (const [method, path, body] of forbidden) {
        const res = await call(method, path, warehouseToken).send(body);
        expect([method, path, res.status, res.body.errorCode]).toEqual([
          method,
          path,
          403,
          'permission_denied',
        ]);
      }
      expect(
        await prisma.product.count({ where: { organizationId: org.id } }),
      ).toBe(before);
      expect(
        await prisma.productVariant.count({ where: { productId: product.id } }),
      ).toBe(2);
    });
  });

  it('AC 6: un Gerente edita a un Almacenista (PATCH /users/:id 200)', async () => {
    const manager = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    const warehouse = await createUser(prisma, {
      organization: org,
      roles: ['warehouse_keeper'],
    });
    const token = await tokenFor(server, org, manager);
    const res = await request(server)
      .patch(`/api/v1/users/${warehouse.id}`)
      .set(bearer(token))
      .send({ firstName: 'Editado' })
      .expect(200);
    expect(res.body.firstName).toBe('Editado');
  });
});
