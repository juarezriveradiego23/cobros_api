import type { INestApplication } from '@nestjs/common';
import type { InMemoryDisk } from '@nestjs/storage';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type {
  ProductDetail,
  ProductImageView,
} from '../src/modules/catalog/catalog.types.js';
import { createTestApp, memoryDisk } from './support/app.js';
import {
  bearer,
  bigFile,
  createProduct,
  tinyJpeg,
  tinyPng,
  tinyWebp,
  tokenFor,
  unitId,
} from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';

const MAX_BYTES = 5 * 1024 * 1024;

/** superagent no junta el cuerpo de todos los tipos binarios por igual. */
const binary = (
  res: NodeJS.ReadableStream,
  callback: (err: Error | null, body: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};

// AC 22 e imágenes de producto con el disco en memoria (design §6.7).
describe('Catálogo: imágenes de producto (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let disk: InMemoryDisk;
  let org: TestOrganization;
  let token: string;
  let pza: string;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    disk = memoryDisk(app);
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

  const newProduct = (): Promise<ProductDetail> =>
    createProduct(server, token, { unitId: pza });

  const upload = (
    productId: string,
    file: Buffer,
    filename = 'foto.jpg',
    contentType = 'image/jpeg',
  ) =>
    request(server)
      .post(`/api/v1/products/${productId}/images`)
      .set(bearer(token))
      .attach('file', file, { filename, contentType });

  const imageRows = (productId: string) =>
    prisma.productImage.count({ where: { productId } });

  /** Ni fila ni objeto nuevos tras un rechazo. */
  const expectNothingStored = async (
    productId: string,
    rows: number,
    keys: string[],
  ) => {
    expect(await imageRows(productId)).toBe(rows);
    expect(disk.keys()).toEqual(keys);
  };

  it('AC 22: JPEG, PNG y WebP → 201 con la clave bajo la organización', async () => {
    const product = await newProduct();
    const cases: [Buffer, string, string, string][] = [
      [tinyJpeg(), 'a.jpg', 'image/jpeg', 'jpg'],
      [tinyPng(), 'b.png', 'image/png', 'png'],
      [tinyWebp(), 'c.webp', 'image/webp', 'webp'],
    ];
    const views: ProductImageView[] = [];
    for (const [file, filename, type, ext] of cases) {
      const before = disk.keys();
      const res = await upload(product.id, file, filename, type).expect(201);
      views.push(res.body);
      expect(res.body).toMatchObject({
        contentType: type,
        sizeBytes: file.length,
      });
      expect(res.body).not.toHaveProperty('objectKey');
      const added = disk.keys().filter((key) => !before.includes(key));
      expect(added).toHaveLength(1);
      expect(added[0].startsWith(`${org.id}/`)).toBe(true);
      expect(added[0]).toMatch(
        new RegExp(`^${org.id}/products/${product.id}/[0-9a-f-]{36}\\.${ext}$`),
      );
    }
    expect(views.map((v) => [v.position, v.isPrimary])).toEqual([
      [0, true],
      [1, false],
      [2, false],
    ]);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'product_images.uploaded', entityId: views[0].id },
    });
    expect(audit?.metadata).toEqual({
      productId: product.id,
      contentType: 'image/jpeg',
      sizeBytes: tinyJpeg().length,
    });
  });

  it('AC 22: texto renombrado .jpg, GIF y archivo vacío → 415 sin fila ni objeto', async () => {
    const product = await newProduct();
    const keys = disk.keys();
    const files: [Buffer, string][] = [
      [Buffer.from('esto no es una imagen, solo texto'), 'falsa.jpg'],
      [
        Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(32)]),
        'anim.gif',
      ],
      [Buffer.alloc(0), 'vacia.jpg'],
    ];
    for (const [file, filename] of files) {
      const res = await upload(product.id, file, filename).expect(415);
      expect(res.body).toMatchObject({
        statusCode: 415,
        errorCode: 'unsupported_image_type',
        message: 'Solo se aceptan imágenes JPEG, PNG o WebP',
      });
      await expectNothingStored(product.id, 0, keys);
    }
  });

  it('AC 22: 5 MB + 1 byte → 413 image_too_large sin fila ni objeto', async () => {
    const product = await newProduct();
    const keys = disk.keys();
    const res = await upload(product.id, bigFile(MAX_BYTES + 1)).expect(413);
    expect(res.body).toMatchObject({
      errorCode: 'image_too_large',
      message: 'La imagen supera el máximo de 5 MB',
    });
    await expectNothingStored(product.id, 0, keys);
    // Exactamente el máximo sí entra.
    await upload(product.id, bigFile(MAX_BYTES)).expect(201);
    expect(await imageRows(product.id)).toBe(1);
  });

  it('AC 22: la 11.ª imagen → 409 too_many_images sin fila ni objeto', async () => {
    const product = await newProduct();
    for (let i = 0; i < 10; i++) {
      await upload(product.id, tinyPng(), `p${i}.png`, 'image/png').expect(201);
    }
    const keys = disk.keys();
    const res = await upload(product.id, tinyJpeg()).expect(409);
    expect(res.body.errorCode).toBe('too_many_images');
    await expectNothingStored(product.id, 10, keys);
  });

  it('multipart mal formado → 400 validation_failed sin fila ni objeto', async () => {
    const product = await newProduct();
    const keys = disk.keys();
    const url = `/api/v1/products/${product.id}/images`;
    const attempts = [
      // Sin archivo (JSON).
      request(server).post(url).set(bearer(token)).send({ file: 'x' }),
      // Dos archivos.
      request(server)
        .post(url)
        .set(bearer(token))
        .attach('file', tinyJpeg(), 'a.jpg')
        .attach('file', tinyJpeg(), 'b.jpg'),
      // Otro nombre de campo.
      request(server)
        .post(url)
        .set(bearer(token))
        .attach('foto', tinyJpeg(), 'a.jpg'),
      // Un campo de texto además del archivo.
      request(server)
        .post(url)
        .set(bearer(token))
        .field('name', 'x')
        .attach('file', tinyJpeg(), 'a.jpg'),
    ];
    for (const attempt of attempts) {
      const res = await attempt;
      expect([res.status, res.body.errorCode]).toEqual([
        400,
        'validation_failed',
      ]);
    }
    await expectNothingStored(product.id, 0, keys);
  });

  it('producto inexistente → 404 product_not_found sin objeto', async () => {
    const keys = disk.keys();
    const res = await upload(
      '0190d0c0-0000-7000-8000-0000000000ff',
      tinyJpeg(),
    ).expect(404);
    expect(res.body.errorCode).toBe('product_not_found');
    expect(disk.keys()).toEqual(keys);
  });

  it('ver contenido: bytes, Content-Type, ETag, caché y 304 con If-None-Match', async () => {
    const product = await newProduct();
    const file = tinyPng();
    const image = (
      await upload(product.id, file, 'x.png', 'image/png').expect(201)
    ).body as ProductImageView;
    const url = `/api/v1/products/${product.id}/images/${image.id}/content`;
    const res = await request(server)
      .get(url)
      .set(bearer(token))
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(Buffer.compare(res.body as Buffer, file)).toBe(0);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe(
      'private, max-age=86400, immutable',
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toContain('inline');
    expect(res.headers['content-disposition']).toContain(`${image.id}.png`);
    const etag = res.headers.etag;
    expect(etag).toBeTruthy();
    const cached = await request(server)
      .get(url)
      .set(bearer(token))
      .set('If-None-Match', etag)
      .expect(304);
    expect(cached.headers.etag).toBe(etag);

    const missing = await request(server)
      .get(
        `/api/v1/products/${product.id}/images/0190d0c0-0000-7000-8000-0000000000fe/content`,
      )
      .set(bearer(token))
      .expect(404);
    expect(missing.body.errorCode).toBe('image_not_found');
  });

  it('fila sin objeto en el almacenamiento → 404 image_not_found', async () => {
    const product = await newProduct();
    const image = (await upload(product.id, tinyJpeg()).expect(201))
      .body as ProductImageView;
    const row = await prisma.productImage.findUniqueOrThrow({
      where: { id: image.id },
    });
    await disk.delete(row.objectKey);
    const res = await request(server)
      .get(`/api/v1/products/${product.id}/images/${image.id}/content`)
      .set(bearer(token))
      .expect(404);
    expect(res.body.errorCode).toBe('image_not_found');
  });

  it('reordenar: exactamente las imágenes actuales, en el orden pedido', async () => {
    const product = await newProduct();
    const ids: string[] = [];
    for (const file of [tinyJpeg(), tinyPng(), tinyWebp()]) {
      ids.push((await upload(product.id, file).expect(201)).body.id);
    }
    const reversed = [...ids].reverse();
    const res = await request(server)
      .put(`/api/v1/products/${product.id}/images/order`)
      .set(bearer(token))
      .send({ imageIds: reversed })
      .expect(200);
    expect(res.body.map((i: ProductImageView) => [i.id, i.position])).toEqual(
      reversed.map((id, index) => [id, index]),
    );
    // La principal no cambia al reordenar.
    expect(res.body.find((i: ProductImageView) => i.isPrimary)?.id).toBe(
      ids[0],
    );
    const detail = await request(server)
      .get(`/api/v1/products/${product.id}`)
      .set(bearer(token))
      .expect(200);
    expect(detail.body.images.map((i: ProductImageView) => i.id)).toEqual(
      reversed,
    );
    expect(
      await prisma.auditLog.count({
        where: { action: 'product_images.reordered', entityId: product.id },
      }),
    ).toBe(1);

    for (const imageIds of [
      ids.slice(0, 2),
      [...ids, '0190d0c0-0000-7000-8000-0000000000fd'],
      [ids[0], ids[0], ids[1]],
      ['no-es-uuid'],
    ]) {
      const bad = await request(server)
        .put(`/api/v1/products/${product.id}/images/order`)
        .set(bearer(token))
        .send({ imageIds })
        .expect(400);
      expect(bad.body.errorCode).toBe('validation_failed');
    }
  });

  it('principal: desmarca la anterior, marca una y toca el producto', async () => {
    const product = await newProduct();
    const first = (await upload(product.id, tinyJpeg()).expect(201)).body.id;
    const second = (await upload(product.id, tinyPng()).expect(201)).body.id;
    const before = await prisma.product.findUniqueOrThrow({
      where: { id: product.id },
    });
    const res = await request(server)
      .post(`/api/v1/products/${product.id}/images/${second}/primary`)
      .set(bearer(token))
      .expect(200);
    expect(res.body.map((i: ProductImageView) => [i.id, i.isPrimary])).toEqual([
      [first, false],
      [second, true],
    ]);
    const after = await prisma.product.findUniqueOrThrow({
      where: { id: product.id },
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(
      before.updatedAt.getTime(),
    );
    // Idempotente: marcarla otra vez no audita.
    await request(server)
      .post(`/api/v1/products/${product.id}/images/${second}/primary`)
      .set(bearer(token))
      .expect(200);
    expect(
      await prisma.auditLog.count({
        where: { action: 'product_images.primary_changed', entityId: second },
      }),
    ).toBe(1);
    const list = await request(server)
      .get(`/api/v1/products?search=${encodeURIComponent(product.name)}`)
      .set(bearer(token))
      .expect(200);
    expect(list.body.items[0].primaryImageId).toBe(second);
  });

  it('quitar la principal reasigna la principal, renumera y borra el objeto', async () => {
    const product = await newProduct();
    const ids: string[] = [];
    for (const file of [tinyJpeg(), tinyPng(), tinyWebp()]) {
      ids.push((await upload(product.id, file).expect(201)).body.id);
    }
    const removed = await prisma.productImage.findUniqueOrThrow({
      where: { id: ids[0] },
    });
    expect(disk.keys()).toContain(removed.objectKey);
    const res = await request(server)
      .delete(`/api/v1/products/${product.id}/images/${ids[0]}`)
      .set(bearer(token))
      .expect(200);
    expect(
      res.body.map((i: ProductImageView) => [i.id, i.position, i.isPrimary]),
    ).toEqual([
      [ids[1], 0, true],
      [ids[2], 1, false],
    ]);
    expect(disk.keys()).not.toContain(removed.objectKey);
    expect(
      await prisma.auditLog.findFirst({
        where: { action: 'product_images.removed', entityId: ids[0] },
        select: { metadata: true },
      }),
    ).toEqual({
      metadata: {
        productId: product.id,
        contentType: 'image/jpeg',
        sizeBytes: tinyJpeg().length,
      },
    });
    // Quitar una que no es la principal deja la principal.
    const again = await request(server)
      .delete(`/api/v1/products/${product.id}/images/${ids[2]}`)
      .set(bearer(token))
      .expect(200);
    expect(
      again.body.map((i: ProductImageView) => [i.id, i.position, i.isPrimary]),
    ).toEqual([[ids[1], 0, true]]);
    const gone = await request(server)
      .delete(`/api/v1/products/${product.id}/images/${ids[2]}`)
      .set(bearer(token))
      .expect(404);
    expect(gone.body.errorCode).toBe('image_not_found');
  });
});
