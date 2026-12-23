import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { CategoryInfo } from '../src/modules/catalog/catalog.types.js';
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

// AC 19 y 20: categorías, marcas y unidades.
describe('Catálogo: categorías, marcas y unidades (e2e)', () => {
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
  const patch = (path: string) =>
    request(server).patch(`/api/v1${path}`).set(bearer(token));
  const get = (path: string) =>
    request(server).get(`/api/v1${path}`).set(bearer(token));
  const category = async (name: string, parentId?: string) =>
    (await post('/categories').send({ name, parentId }).expect(201))
      .body as CategoryInfo;

  describe('AC 19: marcas', () => {
    it('nombre repetido sin distinguir mayúsculas → 409 brand_name_taken', async () => {
      const name = `Marca ${uniqueSuffix()}`;
      const brand = await post('/brands').send({ name }).expect(201);
      expect(brand.body).toMatchObject({ name, isActive: true });
      const dup = await post('/brands')
        .send({ name: name.toUpperCase() })
        .expect(409);
      expect(dup.body.errorCode).toBe('brand_name_taken');
      const other = await post('/brands')
        .send({ name: `Otra ${uniqueSuffix()}` })
        .expect(201);
      const rename = await patch(`/brands/${other.body.id}`)
        .send({ name: name.toLowerCase() })
        .expect(409);
      expect(rename.body.errorCode).toBe('brand_name_taken');
      expect(await countAudit(prisma, 'brands.created', brand.body.id)).toBe(1);
    });

    it('desactivar/reactivar idempotentes y listado por estado', async () => {
      const brand = await post('/brands')
        .send({ name: `Estado ${uniqueSuffix()}` })
        .expect(201);
      await post(`/brands/${brand.body.id}/deactivate`).expect(200);
      await post(`/brands/${brand.body.id}/deactivate`).expect(200);
      expect(
        await countAudit(prisma, 'brands.deactivated', brand.body.id),
      ).toBe(1);
      const active = await get('/brands').expect(200);
      const inactive = await get('/brands?status=inactive').expect(200);
      expect(active.body.map((b: { id: string }) => b.id)).not.toContain(
        brand.body.id,
      );
      expect(inactive.body.map((b: { id: string }) => b.id)).toContain(
        brand.body.id,
      );
      const back = await post(`/brands/${brand.body.id}/reactivate`).expect(
        200,
      );
      expect(back.body.isActive).toBe(true);
    });
  });

  describe('AC 19: categorías', () => {
    it('raíces y hermanas con el mismo nombre → 409 category_name_taken; en otro padre se acepta', async () => {
      const name = `Raíz ${uniqueSuffix()}`;
      const root = await category(name);
      const dup = await post('/categories')
        .send({ name: name.toUpperCase() })
        .expect(409);
      expect(dup.body.errorCode).toBe('category_name_taken');
      await category('Hija', root.id);
      const sibling = await post('/categories')
        .send({ name: 'HIJA', parentId: root.id })
        .expect(409);
      expect(sibling.body.errorCode).toBe('category_name_taken');
      const otherRoot = await category(`Otra ${uniqueSuffix()}`);
      await category('Hija', otherRoot.id);
    });

    it('path, depth y orden por path', async () => {
      const s = uniqueSuffix();
      const a = await category(`A ${s}`);
      const b = await category('B', a.id);
      const c = await category('C', b.id);
      expect(c).toMatchObject({
        parentId: b.id,
        path: `A ${s} › B › C`,
        depth: 3,
      });
      const list = (await get('/categories').expect(200))
        .body as CategoryInfo[];
      const paths = list.map((item) => item.path);
      expect(paths).toEqual(
        [...paths].sort((x, y) => x.localeCompare(y, 'es')),
      );
    });

    it('ciclo y cuarto nivel → 400 invalid_category_parent', async () => {
      const s = uniqueSuffix();
      const a = await category(`Ciclo ${s}`);
      const b = await category('B', a.id);
      const c = await category('C', b.id);
      const cycle = await patch(`/categories/${a.id}`)
        .send({ parentId: c.id })
        .expect(400);
      expect(cycle.body.errorCode).toBe('invalid_category_parent');
      const self = await patch(`/categories/${a.id}`)
        .send({ parentId: a.id })
        .expect(400);
      expect(self.body.errorCode).toBe('invalid_category_parent');
      const fourth = await post('/categories')
        .send({ name: 'D', parentId: c.id })
        .expect(400);
      expect(fourth.body.errorCode).toBe('invalid_category_parent');
      // Mover un subárbol de altura 2 bajo un nivel 2 daría 4 niveles.
      const x = await category(`X ${s}`);
      await category('Y', x.id);
      const deep = await patch(`/categories/${x.id}`)
        .send({ parentId: b.id })
        .expect(400);
      expect(deep.body.errorCode).toBe('invalid_category_parent');
      // A la raíz con parentId null.
      const moved = await patch(`/categories/${c.id}`)
        .send({ parentId: null })
        .expect(200);
      expect(moved.body).toMatchObject({ parentId: null, depth: 1 });
    });

    it('padre inactivo: hijas activas, asignables, y sin hijas nuevas', async () => {
      const parent = await category(`Padre ${uniqueSuffix()}`);
      const child = await category('Hija activa', parent.id);
      await post(`/categories/${parent.id}/deactivate`).expect(200);
      const all = (await get('/categories?status=all').expect(200))
        .body as CategoryInfo[];
      expect(all.find((item) => item.id === child.id)).toMatchObject({
        isActive: true,
        path: `${parent.name} › Hija activa`,
      });
      const product = await createProduct(server, token, {
        unitId: pza,
        categoryId: child.id,
      });
      expect(product.category?.id).toBe(child.id);
      const newChild = await post('/categories')
        .send({ name: 'Nueva', parentId: parent.id })
        .expect(400);
      expect(newChild.body.errorCode).toBe('invalid_category_parent');
      const other = await category(`Mover ${uniqueSuffix()}`);
      const move = await patch(`/categories/${other.id}`)
        .send({ parentId: parent.id })
        .expect(400);
      expect(move.body.errorCode).toBe('invalid_category_parent');
      await post(`/categories/${parent.id}/reactivate`).expect(200);
      expect(
        await countAudit(prisma, 'categories.deactivated', parent.id),
      ).toBe(1);
    });
  });

  describe('AC 20: inactivas al asignar y unidades', () => {
    it('categoría, marca o unidad inactivas → 400 invalid_* (alta y edición)', async () => {
      const cat = await category(`Inactiva ${uniqueSuffix()}`);
      const brand = (
        await post('/brands').send({ name: `Inactiva ${uniqueSuffix()}` })
      ).body;
      const unit = (
        await post('/units').send({
          code: `u${uniqueSuffix()}`,
          name: 'Inactiva',
          symbol: 'in',
          allowsFraction: false,
          precision: 0,
        })
      ).body;
      await post(`/categories/${cat.id}/deactivate`).expect(200);
      await post(`/brands/${brand.id}/deactivate`).expect(200);
      await post(`/units/${unit.id}/deactivate`).expect(200);
      const cases: [Record<string, string>, string][] = [
        [{ unitId: unit.id }, 'invalid_unit'],
        [{ unitId: pza, categoryId: cat.id }, 'invalid_category'],
        [{ unitId: pza, brandId: brand.id }, 'invalid_brand'],
      ];
      for (const [body, errorCode] of cases) {
        const res = await post('/products')
          .send({ name: 'Inactivas', ...body })
          .expect(400);
        expect(res.body.errorCode).toBe(errorCode);
      }
      const product = await createProduct(server, token, { unitId: pza });
      for (const [body, errorCode] of cases) {
        const res = await patch(`/products/${product.id}`)
          .send(body.unitId === pza ? { ...body, unitId: undefined } : body)
          .expect(400);
        expect(res.body.errorCode).toBe(errorCode);
      }
    });

    it('conservar una referencia que se desactivó después es válido', async () => {
      const brand = (
        await post('/brands').send({ name: `Conserva ${uniqueSuffix()}` })
      ).body;
      const product = await createProduct(server, token, {
        unitId: pza,
        brandId: brand.id,
      });
      await post(`/brands/${brand.id}/deactivate`).expect(200);
      await patch(`/products/${product.id}`)
        .send({ brandId: brand.id, name: 'Sigue con la marca' })
        .expect(200);
    });

    it('unidad: allowsFraction=false con precisión 2 o precisión 4 → 400; código repetido → 409', async () => {
      const code = `kg${uniqueSuffix()}`;
      for (const body of [
        { allowsFraction: false, precision: 2 },
        { allowsFraction: true, precision: 4 },
        { allowsFraction: true, precision: 0 },
      ]) {
        const res = await post('/units')
          .send({ code, name: 'Mala', symbol: 'm', ...body })
          .expect(400);
        expect(res.body.errorCode).toBe('validation_failed');
      }
      const unit = await post('/units')
        .send({
          code: ` ${code.toUpperCase()} `,
          name: 'Buena',
          symbol: 'b',
          allowsFraction: true,
          precision: 3,
          satUnitKey: 'kgm',
        })
        .expect(201);
      expect(unit.body).toMatchObject({
        code,
        allowsFraction: true,
        precision: 3,
        satUnitKey: 'KGM',
      });
      const dup = await post('/units')
        .send({
          code,
          name: 'Otra',
          symbol: 'o',
          allowsFraction: false,
          precision: 0,
        })
        .expect(409);
      expect(dup.body.errorCode).toBe('unit_code_taken');
      // La combinación final se valida en la edición.
      const bad = await patch(`/units/${unit.body.id}`)
        .send({ allowsFraction: false })
        .expect(400);
      expect(bad.body.errorCode).toBe('validation_failed');
      const ok = await patch(`/units/${unit.body.id}`)
        .send({ allowsFraction: false, precision: 0 })
        .expect(200);
      expect(ok.body).toMatchObject({ allowsFraction: false, precision: 0 });
      const noCode = await patch(`/units/${unit.body.id}`)
        .send({ code: 'otro' })
        .expect(400);
      expect(noCode.body.errorCode).toBe('validation_failed');
      expect(await countAudit(prisma, 'units.updated', unit.body.id)).toBe(1);
    });

    it('la CHECK units_precision_check rechaza un INSERT directo', async () => {
      await expect(
        prisma.unit.create({
          data: {
            organizationId: org.id,
            code: `chk${uniqueSuffix()}`,
            name: 'Directa',
            symbol: 'd',
            allowsFraction: false,
            precision: 2,
          },
        }),
      ).rejects.toThrow(/units_precision_check/);
    });

    it('404 en ids inexistentes de categoría, marca y unidad', async () => {
      const id = '0190d0c0-0000-7000-8000-000000000099';
      const cases: [string, string][] = [
        [`/categories/${id}`, 'category_not_found'],
        [`/brands/${id}`, 'brand_not_found'],
        [`/units/${id}`, 'unit_not_found'],
      ];
      for (const [path, errorCode] of cases) {
        const res = await patch(path).send({ name: 'x' }).expect(404);
        expect(res.body.errorCode).toBe(errorCode);
      }
    });
  });
});
