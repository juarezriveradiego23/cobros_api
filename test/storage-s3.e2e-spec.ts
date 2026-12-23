import { Writable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { S3Disk } from '@nestjs/storage';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { ProductDetail } from '../src/modules/catalog/catalog.types.js';
import { IMAGES_DISK } from '../src/storage/storage.config.js';
import { createTestApp, storageDisk } from './support/app.js';
import {
  bearer,
  createProduct,
  tinyPng,
  tokenFor,
  unitId,
} from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';

const binary = (
  res: NodeJS.ReadableStream,
  callback: (err: Error | null, body: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};

// MinIO real con el bucket de pruebas (resolveTestBucket, vitest.config.e2e.ts):
// ida y vuelta, bucket privado (AC 5), almacenamiento caído (AC 23) y logs
// sin secretos (AC 29).
describe('Almacenamiento S3/MinIO (e2e)', () => {
  const env = {
    endpoint: process.env.S3_ENDPOINT!,
    bucket: process.env.S3_BUCKET!,
    accessKey: process.env.S3_ACCESS_KEY!,
    secretKey: process.env.S3_SECRET_KEY!,
  };
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const logSink = { stream, level: 'trace' as const };

  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let token: string;
  let product: ProductDetail;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    expect(env.bucket.endsWith('-test')).toBe(true);
    app = await createTestApp({ storage: 's3', logSink });
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    token = await tokenFor(server, org, admin);
    product = await createProduct(server, token, {
      unitId: await unitId(prisma, org.id, 'pza'),
      variants: [{ price: '10.00' }],
    });
  });

  afterAll(async () => {
    if (createdKeys.length > 0) {
      await storageDisk(app).delete(createdKeys);
    }
    await app.close();
    await prisma.$disconnect();
  });

  const objectKeyOf = async (imageId: string) =>
    (
      await prisma.productImage.findUniqueOrThrow({
        where: { id: imageId },
        select: { objectKey: true },
      })
    ).objectKey;

  it('sube y lee una imagen de ida y vuelta; el bucket no se lee sin firma (AC 5)', async () => {
    const file = tinyPng();
    const uploaded = await request(server)
      .post(`/api/v1/products/${product.id}/images`)
      .set(bearer(token))
      .attach('file', file, { filename: 'x.png', contentType: 'image/png' })
      .expect(201);
    const key = await objectKeyOf(uploaded.body.id);
    createdKeys.push(key);
    expect(key.startsWith(`${org.id}/products/${product.id}/`)).toBe(true);

    const res = await request(server)
      .get(`/api/v1/products/${product.id}/images/${uploaded.body.id}/content`)
      .set(bearer(token))
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(Buffer.compare(res.body as Buffer, file)).toBe(0);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe(
      'private, max-age=86400, immutable',
    );
    expect(res.headers.etag).toBeTruthy();

    // GET anónimo directo a MinIO: el bucket es privado.
    const anonymous = await fetch(`${env.endpoint}/${env.bucket}/${key}`);
    expect(anonymous.status).toBe(403);
    await anonymous.arrayBuffer();

    // AC 29: un cambio de precio también entra en los logs revisados.
    await request(server)
      .put(`/api/v1/variants/${product.variants[0].id}/price`)
      .set(bearer(token))
      .send({ price: '12.50' })
      .expect(200);

    const output = lines.join('');
    expect(output.length).toBeGreaterThan(0);
    for (const secret of [
      env.accessKey,
      env.secretKey,
      'X-Amz-Signature',
      'Authorization: AWS4',
      'AWS4-HMAC-SHA256',
      token,
    ]) {
      expect([secret, output.includes(secret)]).toEqual([secret, false]);
    }
  });

  describe('con el almacenamiento caído (AC 23)', () => {
    let down: INestApplication<App>;
    let downServer: App;
    let downToken: string;

    beforeAll(async () => {
      down = await createTestApp({
        logSink,
        storage: {
          default: IMAGES_DISK,
          disks: {
            [IMAGES_DISK]: new S3Disk({
              bucket: env.bucket,
              region: 'us-east-1',
              endpoint: 'http://127.0.0.1:1',
              forcePathStyle: true,
              credentials: {
                accessKeyId: env.accessKey,
                secretAccessKey: env.secretKey,
              },
              timeout: '2s',
              retry: false,
            }),
          },
        },
      });
      downServer = down.getHttpServer();
      const admin = await createUser(prisma, {
        organization: org,
        roles: ['admin'],
      });
      downToken = await tokenFor(downServer, org, admin);
    });

    afterAll(async () => {
      await down.close();
    });

    it('la subida responde 503 storage_unavailable sin fila y el catálogo sigue respondiendo', async () => {
      const rows = await prisma.productImage.count({
        where: { productId: product.id },
      });
      const res = await request(downServer)
        .post(`/api/v1/products/${product.id}/images`)
        .set(bearer(downToken))
        .attach('file', tinyPng(), {
          filename: 'x.png',
          contentType: 'image/png',
        })
        .expect(503);
      expect(res.body).toMatchObject({
        errorCode: 'storage_unavailable',
        message:
          'El almacenamiento de imágenes no está disponible; intenta más tarde',
      });
      expect(
        await prisma.productImage.count({ where: { productId: product.id } }),
      ).toBe(rows);

      // Leer una imagen existente también da 503.
      const image = await prisma.productImage.findFirstOrThrow({
        where: { productId: product.id },
      });
      const read = await request(downServer)
        .get(`/api/v1/products/${product.id}/images/${image.id}/content`)
        .set(bearer(downToken))
        .expect(503);
      expect(read.body.errorCode).toBe('storage_unavailable');

      await request(downServer)
        .get('/api/v1/products')
        .set(bearer(downToken))
        .expect(200);
      await request(downServer)
        .get(`/api/v1/products/${product.id}`)
        .set(bearer(downToken))
        .expect(200);

      const output = lines.join('');
      expect(output).toContain('almacenamiento de imágenes no disponible');
      for (const secret of [
        env.accessKey,
        env.secretKey,
        'X-Amz-Signature',
        'Authorization: AWS4',
        'AWS4-HMAC-SHA256',
        downToken,
      ]) {
        expect([secret, output.includes(secret)]).toEqual([secret, false]);
      }
    });
  });
});
