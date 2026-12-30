import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { SupplierPage } from '../src/modules/purchases/purchases.types.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import { createSupplier, uniqueRfc } from './support/purchases.js';

// Criterios 6, 7 y 8 (parte del proveedor) de requirements §6.2; design §5.3.
describe('Compras: proveedores (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let token: string;
  let otherToken: string;

  const post = (path: string, t = token) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const put = (path: string, t = token) =>
    request(server).put(`/api/v1${path}`).set(bearer(t));
  const get = (path: string, t = token) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));

  async function search(term: string, extra = ''): Promise<SupplierPage> {
    const res = await get(
      `/suppliers?search=${encodeURIComponent(term)}${extra}`,
    ).expect(200);
    return res.body as SupplierPage;
  }

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    const [manager, otherAdmin] = await Promise.all([
      createUser(prisma, { organization: org, roles: ['manager'] }),
      createUser(prisma, { organization: otherOrg, roles: ['admin'] }),
    ]);
    token = await tokenFor(server, org, manager);
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('criterio 6: RFC', () => {
    it('moral (12) y física (13) válidos → 201 con el RFC en mayúsculas', async () => {
      const moral = uniqueRfc('moral');
      const fisica = uniqueRfc('fisica');
      const a = await createSupplier(server, token, {
        rfc: ` ${moral.toLowerCase()} `,
      });
      expect(a.rfc).toBe(moral);
      const b = await createSupplier(server, token, { rfc: fisica });
      expect(b.rfc).toBe(fisica);
      expect(b.rfc).toHaveLength(13);
    });

    it.each([
      ['fecha imposible', 'ABC991332XX1'],
      ['longitud 11', 'ABC010101X1'],
      ['caracteres inválidos', 'AB#010101XX1'],
      ['29 de febrero de año no bisiesto', 'AAA010229XX1'],
    ])('%s → 400 invalid_rfc', async (_name, rfc) => {
      const res = await post('/suppliers')
        .send({ legalName: 'Con RFC malo', rfc })
        .expect(400);
      expect(res.body.errorCode).toBe('invalid_rfc');
    });

    it('29 de febrero de año bisiesto es válido', async () => {
      const s = await createSupplier(server, token, { rfc: 'AAA000229XX1' });
      expect(s.rfc).toBe('AAA000229XX1');
    });

    it('el mismo RFC en la organización → 409 supplier_rfc_taken; en otra → 201', async () => {
      const rfc = uniqueRfc();
      await createSupplier(server, token, { rfc });
      const dup = await post('/suppliers')
        .send({ legalName: 'Repetido', rfc: rfc.toLowerCase() })
        .expect(409);
      expect(dup.body.errorCode).toBe('supplier_rfc_taken');
      const other = await createSupplier(server, otherToken, { rfc });
      expect(other.rfc).toBe(rfc);
      // Editar otro proveedor al RFC tomado también da 409.
      const second = await createSupplier(server, token);
      const edit = await put(`/suppliers/${second.id}`)
        .send({ legalName: second.legalName, rfc })
        .expect(409);
      expect(edit.body.errorCode).toBe('supplier_rfc_taken');
    });
  });

  describe('criterio 7: búsqueda', () => {
    it('sin acentos por razón social, por nombre comercial y por RFC', async () => {
      const rfc = uniqueRfc();
      const s = await createSupplier(server, token, {
        legalName: 'Jamón Serrano del Bajío, S.A.',
        tradeName: 'Embutidos Peñón',
        rfc,
      });
      expect((await search('Jamon')).items.map((i) => i.id)).toContain(s.id);
      expect((await search('bajio')).items.map((i) => i.id)).toContain(s.id);
      expect((await search('PENON')).items.map((i) => i.id)).toContain(s.id);
      expect((await search(rfc.toLowerCase())).items.map((i) => i.id)).toEqual(
        [s.id],
      );
    });

    it('% se busca como texto', async () => {
      const s = await createSupplier(server, token, {
        legalName: 'Ofertas 100% Garantizadas',
      });
      const found = await search('100%');
      expect(found.items.map((i) => i.id)).toEqual([s.id]);
      const all = await get('/suppliers?pageSize=100').expect(200);
      expect(all.body.total).toBeGreaterThan(1);
      const percent = await search('%');
      expect(percent.items.map((i) => i.id)).toEqual([s.id]);
    });

    it('un proveedor sin nombre comercial ni RFC no aparece al buscar "null"', async () => {
      const s = await createSupplier(server, token, {
        legalName: 'Sin datos opcionales',
      });
      expect(s.tradeName).toBeNull();
      expect(s.rfc).toBeNull();
      expect((await search('null')).items).toEqual([]);
      expect((await search('opcionales')).items.map((i) => i.id)).toEqual([
        s.id,
      ]);
    });
  });

  describe('criterio 8: desactivar y reactivar', () => {
    it('son idempotentes, con una sola auditoría por cambio, y el filtro de estado', async () => {
      const s = await createSupplier(server, token, {
        legalName: 'Proveedor Temporal Único',
      });
      const first = await post(`/suppliers/${s.id}/deactivate`).expect(200);
      expect(first.body).toMatchObject({ isActive: false });
      expect(first.body.deactivatedAt).not.toBeNull();
      const second = await post(`/suppliers/${s.id}/deactivate`).expect(200);
      expect(second.body.deactivatedAt).toBe(first.body.deactivatedAt);
      expect(await countAudit(prisma, 'suppliers.deactivated', s.id)).toBe(1);

      expect((await search('Temporal Unico')).items).toEqual([]);
      expect(
        (await search('Temporal Unico', '&status=inactive')).items.map(
          (i) => i.id,
        ),
      ).toEqual([s.id]);
      expect(
        (await search('Temporal Unico', '&status=all')).items.map((i) => i.id),
      ).toEqual([s.id]);

      const back = await post(`/suppliers/${s.id}/reactivate`).expect(200);
      expect(back.body).toMatchObject({ isActive: true, deactivatedAt: null });
      await post(`/suppliers/${s.id}/reactivate`).expect(200);
      expect(await countAudit(prisma, 'suppliers.reactivated', s.id)).toBe(1);
    });
  });

  describe('alta, edición y detalle', () => {
    it('contactos en el orden de captura; PUT reemplaza todo', async () => {
      const s = await createSupplier(server, token, {
        legalName: 'Con contactos',
        tradeName: 'Contactos',
        phone: '55 1234 5678',
        email: 'ventas@example.com',
        address: 'Calle 1',
        creditDays: 30,
        notes: 'Nota',
        contacts: [
          { name: 'Zoila', jobTitle: 'Ventas', phone: '5511111111' },
          { name: 'Ana', email: 'ana@example.com' },
          { name: 'Mario' },
        ],
      });
      expect(s).toMatchObject({
        creditDays: 30,
        contactCount: 3,
        address: 'Calle 1',
      });
      expect(s.contacts.map((c) => c.name)).toEqual(['Zoila', 'Ana', 'Mario']);
      expect(await countAudit(prisma, 'suppliers.created', s.id)).toBe(1);

      const reordered = await put(`/suppliers/${s.id}`)
        .send({
          legalName: 'Con contactos',
          contacts: [{ name: 'Mario' }, { name: 'Zoila' }],
        })
        .expect(200);
      expect(reordered.body.contacts.map((c: { name: string }) => c.name)).toEqual(
        ['Mario', 'Zoila'],
      );
      // Sin tradeName ni creditDays (ni los demás opcionales): null y 0.
      expect(reordered.body).toMatchObject({
        tradeName: null,
        creditDays: 0,
        phone: null,
        email: null,
        address: null,
        notes: null,
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'suppliers.updated', entityId: s.id },
      });
      expect(audit.metadata).toMatchObject({
        before: { tradeName: 'Contactos', creditDays: 30 },
        after: { tradeName: null, creditDays: 0 },
        contacts: 2,
      });

      const empty = await put(`/suppliers/${s.id}`)
        .send({ legalName: 'Con contactos', contacts: [] })
        .expect(200);
      expect(empty.body).toMatchObject({ contactCount: 0, contacts: [] });
      const detail = await get(`/suppliers/${s.id}`).expect(200);
      expect(detail.body.contacts).toEqual([]);
      // La búsqueda se recalcula al editar.
      expect((await search('Contactos')).items.map((i) => i.id)).toEqual([
        s.id,
      ]);
    });

    it('validación: isActive en el cuerpo, más de 10 contactos, teléfono malo → 400', async () => {
      for (const body of [
        { legalName: 'X', isActive: false },
        {
          legalName: 'X',
          contacts: Array.from({ length: 11 }, (_, i) => ({ name: `C${i}` })),
        },
        { legalName: 'X', phone: 'abc' },
        { legalName: '   ' },
        { legalName: 'X', creditDays: 366 },
        { legalName: 'X', email: 'no-es-correo' },
      ]) {
        const res = await post('/suppliers').send(body);
        expect([res.status, res.body.errorCode]).toEqual([
          400,
          'validation_failed',
        ]);
      }
    });

    it('404 supplier_not_found con un id que no es de la organización', async () => {
      const foreign = await createSupplier(server, otherToken);
      for (const res of [
        await get(`/suppliers/${foreign.id}`),
        await put(`/suppliers/${foreign.id}`).send({ legalName: 'X' }),
        await post(`/suppliers/${foreign.id}/deactivate`),
        await post(`/suppliers/${foreign.id}/reactivate`),
      ]) {
        expect([res.status, res.body.errorCode]).toEqual([
          404,
          'supplier_not_found',
        ]);
      }
    });
  });
});
