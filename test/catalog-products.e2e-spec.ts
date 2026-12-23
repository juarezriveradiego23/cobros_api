import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type {
  ProductDetail,
  ProductSummary,
} from '../src/modules/catalog/catalog.types.js';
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

// AC 7, 8, 10 (validación), 13 y 18; orden de variantes, nombres por
// defecto y secuencias de SKU y códigos internos (design §5.5–§5.7, §5.10).
describe('Catálogo: productos (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let warehouseToken: string;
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
    const warehouse = await createUser(prisma, {
      organization: org,
      roles: ['warehouse_keeper'],
    });
    adminToken = await tokenFor(server, org, admin);
    warehouseToken = await tokenFor(server, org, warehouse);
    pza = await unitId(prisma, org.id, 'pza');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const post = (path: string, token = adminToken) =>
    request(server).post(`/api/v1${path}`).set(bearer(token));
  const patch = (path: string, token = adminToken) =>
    request(server).patch(`/api/v1${path}`).set(bearer(token));
  const get = (path: string, token = adminToken) =>
    request(server).get(`/api/v1${path}`).set(bearer(token));

  describe('AC 7: variantes del alta', () => {
    it('sin variantes crea una "Única" con SKU autogenerado y sin precio', async () => {
      const product = await createProduct(server, adminToken, { unitId: pza });
      expect(product.variants).toHaveLength(1);
      expect(product.variants[0]).toMatchObject({
        name: 'Única',
        attributes: [],
        isActive: true,
        price: null,
        barcodes: [],
      });
      expect(product.variants[0].sku).toMatch(/^SKU-\d{6,}$/);
      const detail = await get(`/products/${product.id}`).expect(200);
      expect(detail.body.variants).toHaveLength(1);
    });

    it('con dos variantes crea exactamente dos', async () => {
      const product = await createProduct(server, adminToken, {
        unitId: pza,
        variants: [{ name: 'Chica' }, { name: 'Grande' }],
      });
      expect(product.variants.map((v) => v.name)).toEqual(['Chica', 'Grande']);
      expect(
        await prisma.productVariant.count({ where: { productId: product.id } }),
      ).toBe(2);
    });

    it('tres variantes con SKU A, B, C conservan el orden y primarySku = A', async () => {
      const s = uniqueSuffix();
      const name = `Orden ${s}`;
      const product = await createProduct(server, adminToken, {
        unitId: pza,
        name,
        variants: [{ sku: `A-${s}` }, { sku: `B-${s}` }, { sku: `C-${s}` }],
      });
      const detail = await get(`/products/${product.id}`).expect(200);
      expect(detail.body.variants.map((v: { sku: string }) => v.sku)).toEqual([
        `A-${s}`,
        `B-${s}`,
        `C-${s}`,
      ]);
      const list = await get(
        `/products?search=${encodeURIComponent(name)}`,
      ).expect(200);
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0]).toMatchObject({
        id: product.id,
        primarySku: `A-${s}`,
        variantCount: 3,
      });
    });

    it('dos variantes sin nombre ni atributos → Variante 1 y Variante 2; con atributos se unen', async () => {
      const product = await createProduct(server, adminToken, {
        unitId: pza,
        variants: [
          {},
          {},
          {
            attributes: [
              { name: 'color', value: 'Rojo' },
              { name: 'talla', value: 'M' },
            ],
          },
        ],
      });
      expect(product.variants.map((v) => v.name)).toEqual([
        'Variante 1',
        'Variante 2',
        'Rojo / M',
      ]);
      expect(product.variants[2].attributes).toEqual([
        { name: 'color', value: 'Rojo' },
        { name: 'talla', value: 'M' },
      ]);
    });

    it('10 códigos + generateBarcode → 400 validation_failed', async () => {
      const barcodes = Array.from(
        { length: 10 },
        (_, i) => `G${i}-${uniqueSuffix()}`,
      );
      const res = await post('/products')
        .send({
          name: 'Demasiados códigos',
          unitId: pza,
          variants: [{ barcodes, generateBarcode: true }],
        })
        .expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
      expect(res.body.message).toContain(
        'variants.0.Una variante admite hasta 10 códigos de barras',
      );
    });

    it('un SKU que ya existe en la BD → 409 sku_taken y no queda producto', async () => {
      const sku = `DUP-${uniqueSuffix()}`;
      await createProduct(server, adminToken, {
        unitId: pza,
        variants: [{ sku }],
      });
      const before = await prisma.product.count({
        where: { organizationId: org.id },
      });
      const res = await post('/products')
        .send({
          name: 'Choca',
          unitId: pza,
          variants: [{ sku: `OK-${uniqueSuffix()}` }, { sku }],
        })
        .expect(409);
      expect(res.body.errorCode).toBe('sku_taken');
      expect(
        await prisma.product.count({ where: { organizationId: org.id } }),
      ).toBe(before);
    });

    it('abc y ABC en dos variantes → 400', async () => {
      const s = uniqueSuffix();
      const res = await post('/products')
        .send({
          name: 'Mayúsculas',
          unitId: pza,
          variants: [{ sku: `abc${s}` }, { sku: `ABC${s}` }],
        })
        .expect(400);
      expect(res.body.message).toContain('Hay SKU repetidos en las variantes');
    });
  });

  describe('edición', () => {
    it('PATCH { categoryId: null } quita la categoría', async () => {
      const category = await post('/categories')
        .send({ name: `Cat ${uniqueSuffix()}` })
        .expect(201);
      const product = await createProduct(server, adminToken, {
        unitId: pza,
        categoryId: category.body.id,
      });
      expect(product.category).toMatchObject({ id: category.body.id });
      const res = await patch(`/products/${product.id}`)
        .send({ categoryId: null })
        .expect(200);
      expect(res.body.category).toBeNull();
      expect(await countAudit(prisma, 'products.updated', product.id)).toBe(1);
    });

    it('el Almacenista edita el nombre (200) y la búsqueda usa el nombre nuevo', async () => {
      const product = await createProduct(server, warehouseToken, {
        unitId: pza,
      });
      const name = `Renombrado ${uniqueSuffix()}`;
      const res = await patch(`/products/${product.id}`, warehouseToken)
        .send({ name })
        .expect(200);
      expect(res.body.name).toBe(name);
      const list = await get(`/products?search=${encodeURIComponent(name)}`);
      expect(list.body.total).toBe(1);
    });

    it('PATCH sin cambios reales → 200 sin auditoría; {} → 400', async () => {
      const product = await createProduct(server, adminToken, { unitId: pza });
      await patch(`/products/${product.id}`)
        .send({ name: product.name })
        .expect(200);
      expect(await countAudit(prisma, 'products.updated', product.id)).toBe(0);
      const res = await patch(`/products/${product.id}`).send({}).expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    });
  });

  describe('AC 8: variantes y estado', () => {
    it('agregar variante, última activa 409, desactivar/reactivar idempotentes', async () => {
      const product = await createProduct(server, adminToken, { unitId: pza });
      const first = product.variants[0];
      const added = await post(`/products/${product.id}/variants`)
        .send({})
        .expect(201);
      expect(added.body).toMatchObject({
        productId: product.id,
        name: 'Variante 2',
        price: null,
      });
      expect(
        await countAudit(prisma, 'product_variants.created', added.body.id),
      ).toBe(1);

      await post(`/variants/${added.body.id}/deactivate`).expect(200);
      const last = await post(`/variants/${first.id}/deactivate`).expect(409);
      expect(last.body.errorCode).toBe('last_active_variant');
      await post(`/variants/${added.body.id}/deactivate`).expect(200);
      expect(
        await countAudit(prisma, 'product_variants.deactivated', added.body.id),
      ).toBe(1);
      const back = await post(`/variants/${added.body.id}/reactivate`).expect(
        200,
      );
      expect(back.body.isActive).toBe(true);
      await post(`/variants/${added.body.id}/reactivate`).expect(200);
      expect(
        await countAudit(prisma, 'product_variants.reactivated', added.body.id),
      ).toBe(1);
    });

    it('desactivar y reactivar el producto: una fila de auditoría por cambio real', async () => {
      const product = await createProduct(server, adminToken, { unitId: pza });
      const off = await post(`/products/${product.id}/deactivate`).expect(200);
      expect(off.body.isActive).toBe(false);
      // Desactivar el producto no toca sus variantes.
      expect(off.body.variants[0].isActive).toBe(true);
      await post(`/products/${product.id}/deactivate`).expect(200);
      expect(await countAudit(prisma, 'products.deactivated', product.id)).toBe(
        1,
      );
      await post(`/products/${product.id}/reactivate`).expect(200);
      const on = await post(`/products/${product.id}/reactivate`).expect(200);
      expect(on.body.isActive).toBe(true);
      expect(await countAudit(prisma, 'products.reactivated', product.id)).toBe(
        1,
      );
    });

    it('editar una variante: nombre, SKU y atributos con auditoría', async () => {
      const product = await createProduct(server, adminToken, { unitId: pza });
      const variant = product.variants[0];
      const sku = `ED-${uniqueSuffix()}`;
      const res = await patch(`/variants/${variant.id}`)
        .send({
          name: 'Roja',
          sku,
          attributes: [{ name: 'color', value: 'Rojo' }],
        })
        .expect(200);
      expect(res.body).toMatchObject({
        name: 'Roja',
        sku,
        attributes: [{ name: 'color', value: 'Rojo' }],
      });
      const row = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'product_variants.updated', entityId: variant.id },
      });
      expect(row.metadata).toMatchObject({
        changed: ['name', 'sku', 'attributes'],
        skuBefore: variant.sku,
        skuAfter: sku,
      });
    });
  });

  describe('AC 13 y AC 10: validación', () => {
    it.each([
      [{ satProductKey: '1234567' }],
      [{ satProductKey: '12345678A' }],
      [{ satUnitKey: 'ABCD' }],
      [{ satUnitKey: 'A-1' }],
      [{ iepsFactor: 'tasa' }],
      [{ iepsValue: '0.08' }],
      [{ organizationId: '0190d0c0-0000-7000-8000-000000000001' }],
    ])('%j → 400 validation_failed', async (extra) => {
      const res = await post('/products')
        .send({ name: 'Inválido', unitId: pza, ...extra })
        .expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    });

    it('claves SAT válidas, nulas o ausentes; ninguna respuesta trae IEPS ni searchName', async () => {
      const product = await createProduct(server, adminToken, {
        unitId: pza,
        satProductKey: '50202301',
        satUnitKey: 'h87',
      });
      expect(product).toMatchObject({
        satProductKey: '50202301',
        satUnitKey: 'H87',
      });
      await createProduct(server, adminToken, {
        unitId: pza,
        satProductKey: null,
        satUnitKey: null,
      });
      const cleared = await patch(`/products/${product.id}`)
        .send({ satProductKey: null, satUnitKey: '' })
        .expect(200);
      expect(cleared.body).toMatchObject({
        satProductKey: null,
        satUnitKey: null,
      });
      const detail = await get(`/products/${product.id}`).expect(200);
      const list = await get('/products?pageSize=100').expect(200);
      for (const body of [product, detail.body, list.body.items[0]]) {
        for (const key of [
          'iepsFactor',
          'iepsValue',
          'searchName',
          'organizationId',
        ]) {
          expect(body).not.toHaveProperty(key);
        }
      }
    });

    it.each(['0', '-1.00', '10.001', 'abc', '10000000.00', 99.9])(
      'precio %j → 400 validation_failed',
      async (price) => {
        const res = await post('/products')
          .send({ name: 'Precio malo', unitId: pza, variants: [{ price }] })
          .expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      },
    );
  });

  describe('AC 18: listado', () => {
    let listOrg: TestOrganization;
    let token: string;
    let parentId: string;
    let childId: string;
    let brandId: string;
    const ids: Record<string, string> = {};
    const s = uniqueSuffix();

    beforeAll(async () => {
      listOrg = await createOrganization(prisma);
      const admin = await createUser(prisma, {
        organization: listOrg,
        roles: ['admin'],
      });
      token = await tokenFor(server, listOrg, admin);
      const unit = await unitId(prisma, listOrg.id, 'pza');
      parentId = (
        await post('/categories', token).send({ name: 'Carnes frías' })
      ).body.id;
      childId = (
        await post('/categories', token).send({ name: 'Jamones', parentId })
      ).body.id;
      brandId = (await post('/brands', token).send({ name: 'Marca X' })).body
        .id;
      const make = async (key: string, body: Record<string, unknown>) => {
        ids[key] = (
          await createProduct(server, token, { unitId: unit, ...body })
        ).id;
      };
      await make('jamon', {
        name: 'Jamón de pavo',
        categoryId: childId,
        brandId,
        variants: [{ sku: `JAM-${s}`, barcodes: [`750100${s}`] }],
      });
      await make('salchicha', {
        name: 'Salchicha',
        categoryId: parentId,
        variants: [{ sku: `SAL-${s}` }],
      });
      await make('pina', { name: 'Piña en almíbar' });
      await make('porcentaje', { name: 'Descuento 100% real' });
      await make('inactivo', { name: 'Producto inactivo' });
      await post(`/products/${ids.inactivo}/deactivate`, token).expect(200);
    });

    const listIds = async (query: string) => {
      const res = await get(`/products?${query}`, token).expect(200);
      return (res.body.items as ProductSummary[]).map((item) => item.id);
    };

    it('por defecto solo activos, por nombre; status=inactive y all', async () => {
      const active = await get('/products', token).expect(200);
      expect(active.body.total).toBe(4);
      expect(active.body.items.map((i: ProductSummary) => i.name)).toEqual([
        'Descuento 100% real',
        'Jamón de pavo',
        'Piña en almíbar',
        'Salchicha',
      ]);
      expect(await listIds('status=inactive')).toEqual([ids.inactivo]);
      expect(await listIds('status=all')).toHaveLength(5);
    });

    it('categoría incluye subcategorías; marca filtra', async () => {
      expect((await listIds(`categoryId=${parentId}`)).sort()).toEqual(
        [ids.jamon, ids.salchicha].sort(),
      );
      expect(await listIds(`categoryId=${childId}`)).toEqual([ids.jamon]);
      expect(await listIds(`brandId=${brandId}`)).toEqual([ids.jamon]);
      // Id inexistente o de otra organización → lista vacía.
      expect(await listIds(`categoryId=${org.branchId}`)).toEqual([]);
    });

    it('busca por nombre sin acentos, SKU y código (exacto y prefijo)', async () => {
      expect(await listIds('search=jamon')).toEqual([ids.jamon]);
      expect(await listIds('search=PINA')).toEqual([ids.pina]);
      expect(await listIds(`search=${encodeURIComponent('piña')}`)).toEqual([
        ids.pina,
      ]);
      expect(await listIds(`search=JAM-${s}`)).toEqual([ids.jamon]);
      expect(await listIds(`search=jam-${s.slice(0, 3)}`)).toEqual([ids.jamon]);
      expect(await listIds(`search=750100${s}`)).toEqual([ids.jamon]);
      expect(await listIds('search=750100')).toEqual([ids.jamon]);
    });

    it('"%" y "_" no devuelven todo el catálogo', async () => {
      expect(await listIds('search=%25')).toEqual([ids.porcentaje]);
      expect(await listIds('search=_')).toEqual([]);
    });

    it('paginación con total coherente', async () => {
      const page1 = await get('/products?pageSize=3&page=1', token).expect(200);
      const page2 = await get('/products?pageSize=3&page=2', token).expect(200);
      expect(page1.body).toMatchObject({ total: 4, page: 1, pageSize: 3 });
      expect(page1.body.items).toHaveLength(3);
      expect(page2.body).toMatchObject({ total: 4, page: 2, pageSize: 3 });
      expect(page2.body.items).toHaveLength(1);
      const all = [...page1.body.items, ...page2.body.items].map(
        (i: ProductSummary) => i.id,
      );
      expect(new Set(all).size).toBe(4);
    });

    it('resumen con categoría (path), marca, unidad y precio mínimo/máximo', async () => {
      const priced = await createProduct(server, token, {
        unitId: await unitId(prisma, listOrg.id, 'kg'),
        name: `Queso ${s}`,
        categoryId: childId,
        variants: [{ price: '20.00' }, { price: '15.50' }, {}],
      });
      const res = await get(`/products?search=queso ${s}`, token).expect(200);
      expect(res.body.items[0]).toMatchObject({
        id: priced.id,
        category: {
          id: childId,
          name: 'Jamones',
          path: 'Carnes frías › Jamones',
        },
        unit: { symbol: 'kg' },
        variantCount: 3,
        priceMin: '15.50',
        priceMax: '20.00',
        unpricedVariants: 1,
        primaryImageId: null,
      });
      await post(`/products/${priced.id}/deactivate`, token).expect(200);
    });
  });

  describe('secuencias (§5.6, §5.7, §6.1)', () => {
    let seqOrg: TestOrganization;
    let token: string;
    let unit: string;

    beforeAll(async () => {
      seqOrg = await createOrganization(prisma);
      const admin = await createUser(prisma, {
        organization: seqOrg,
        roles: ['admin'],
      });
      token = await tokenFor(server, seqOrg, admin);
      unit = await unitId(prisma, seqOrg.id, 'pza');
    });

    const nextValue = async (code: string): Promise<bigint> => {
      const row = await prisma.sequence.findUnique({
        where: { organizationId_code: { organizationId: seqOrg.id, code } },
      });
      return row?.nextValue ?? 1n;
    };
    const skuOf = (n: bigint) => `SKU-${n.toString().padStart(6, '0')}`;

    it('la variante 1 sin SKU salta el SKU que la variante 2 captura', async () => {
      await createProduct(server, token, { unitId: unit });
      const n = await nextValue('sku');
      const product = await createProduct(server, token, {
        unitId: unit,
        variants: [{}, { sku: skuOf(n) }],
      });
      expect(product.variants.map((v) => v.sku)).toEqual([
        skuOf(n + 1n),
        skuOf(n),
      ]);
    });

    it('salta un SKU-00000N que ya existe en la organización', async () => {
      const n = await nextValue('sku');
      await createProduct(server, token, {
        unitId: unit,
        variants: [{ sku: skuOf(n).toLowerCase() }],
      });
      const product = await createProduct(server, token, { unitId: unit });
      expect(product.variants[0].sku).toBe(skuOf(n + 1n));
    });

    it('cinco pares de altas en paralelo con necesidades opuestas → diez 201 sin choques', async () => {
      const bodies = Array.from({ length: 5 }, (_, i) => [
        {
          name: `Par A ${i}`,
          unitId: unit,
          variants: [
            { sku: `PA-${i}-${uniqueSuffix()}`, generateBarcode: true },
            {},
          ],
        },
        {
          name: `Par B ${i}`,
          unitId: unit,
          variants: [{ generateBarcode: true }],
        },
      ]).flat();
      const responses = await Promise.all(
        bodies.map((body) => post('/products', token).send(body)),
      );
      expect(responses.map((res) => res.status)).toEqual(
        Array.from({ length: 10 }, () => 201),
      );
      const products = responses.map((res) => res.body as ProductDetail);
      const generatedSkus = products.flatMap((p) =>
        p.variants.map((v) => v.sku).filter((sku) => sku.startsWith('SKU-')),
      );
      const codes = products.flatMap((p) =>
        p.variants.flatMap((v) => v.barcodes.map((b) => b.code)),
      );
      expect(generatedSkus).toHaveLength(10);
      expect(new Set(generatedSkus).size).toBe(10);
      expect(codes).toHaveLength(10);
      expect(new Set(codes).size).toBe(10);
      for (const code of codes) {
        expect(code).toMatch(/^20\d{11}$/);
        expect(Number(code[12])).toBe(ean13CheckDigit(code.slice(0, 12)));
      }
    });

    it('el código generado en el alta queda principal si no hay capturados', async () => {
      const product = await createProduct(server, token, {
        unitId: unit,
        variants: [
          { generateBarcode: true },
          { barcodes: [`CAP-${uniqueSuffix()}`], generateBarcode: true },
        ],
      });
      expect(product.variants[0].barcodes).toEqual([
        expect.objectContaining({ isPrimary: true, source: 'generated' }),
      ]);
      expect(product.variants[1].barcodes).toEqual([
        expect.objectContaining({ isPrimary: true, source: 'captured' }),
        expect.objectContaining({ isPrimary: false, source: 'generated' }),
      ]);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'products.created', entityId: product.id },
      });
      expect(audit.metadata).toMatchObject({
        taxProfile: 'IVA_16',
        variants: [
          { id: product.variants[0].id, price: null },
          { id: product.variants[1].id, price: null },
        ],
      });
      // En el alta no se emiten barcodes.generated aparte.
      expect(
        await countAudit(
          prisma,
          'barcodes.generated',
          product.variants[0].barcodes[0].id,
        ),
      ).toBe(0);
    });
  });
});
