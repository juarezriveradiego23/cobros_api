import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
} from './support/fixtures.js';
import { expectReconciled } from './support/inventory.js';
import {
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  saleBody,
} from './support/sales.js';

// Datos del ticket (design §15.2, §18.2): edición, auditoría, límites y
// sucursal ajena; el detalle de venta y el corte muestran los vigentes.
describe('Ventas: datos del ticket (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let adminToken: string;
  let managerToken: string;
  let cashierToken: string;

  const put = (path: string, body: Record<string, unknown>, t = adminToken) =>
    request(server).put(`/api/v1${path}`).set(bearer(t)).send(body);
  const get = (path: string, t = adminToken) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const organization = () =>
    prisma.organization.findUniqueOrThrow({ where: { id: org.id } });

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma, { name: 'Organización Ticket' });
    otherOrg = await createOrganization(prisma);
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const manager = await createUser(prisma, {
      organization: org,
      roles: ['manager'],
    });
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    adminToken = await tokenFor(server, org, admin);
    managerToken = await tokenFor(server, org, manager);
    cashierToken = await tokenFor(server, org, cashier);
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('GET: sin datos usa el nombre de la organización; lista las sucursales activas', async () => {
    const res = await get('/ticket-settings').expect(200);
    expect(res.body).toEqual({
      tradeName: null,
      effectiveTradeName: 'Organización Ticket',
      footer: null,
      branches: [
        {
          id: org.branchId,
          code: 'matriz',
          name: expect.any(String),
          address: null,
          phone: null,
        },
      ],
    });
  });

  it('PUT: trim, \\r\\n → \\n, ticket_updated_at y auditoría con antes y después; sin cambios no audita', async () => {
    const res = await put('/ticket-settings', {
      tradeName: '  Abarrotes Ticket ',
      footer: ' ¡Gracias por su compra!\r\nConserve este ticket. ',
    }).expect(200);
    expect(res.body).toMatchObject({
      tradeName: 'Abarrotes Ticket',
      effectiveTradeName: 'Abarrotes Ticket',
      footer: '¡Gracias por su compra!\nConserve este ticket.',
    });
    const stored = await organization();
    expect(stored.ticketUpdatedAt).not.toBeNull();
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'ticket_settings.updated', entityId: org.id },
    });
    expect(audit.metadata).toEqual({
      before: { tradeName: null, footer: null },
      after: {
        tradeName: 'Abarrotes Ticket',
        footer: '¡Gracias por su compra!\nConserve este ticket.',
      },
    });
    await put('/ticket-settings', { tradeName: 'Abarrotes Ticket' }).expect(
      200,
    );
    expect(await countAudit(prisma, 'ticket_settings.updated', org.id)).toBe(1);
    expect((await organization()).ticketUpdatedAt).toEqual(
      stored.ticketUpdatedAt,
    );
    // Cadena vacía → null; el campo ausente no cambia.
    const cleared = await put('/ticket-settings', { tradeName: '   ' }).expect(
      200,
    );
    expect(cleared.body).toMatchObject({
      tradeName: null,
      effectiveTradeName: 'Organización Ticket',
      footer: '¡Gracias por su compra!\nConserve este ticket.',
    });
    expect(await countAudit(prisma, 'ticket_settings.updated', org.id)).toBe(2);
  });

  it('límites: nombre de 81, pie de 301 o de 6 renglones, tipos y campos de más → 400', async () => {
    for (const body of [
      { tradeName: 'x'.repeat(81) },
      { footer: 'x'.repeat(301) },
      { footer: 'a\nb\nc\nd\ne\nf' },
      { tradeName: 5 },
      { organizationId: otherOrg.id },
    ]) {
      const res = await put('/ticket-settings', body).expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    }
    await put('/ticket-settings', {
      tradeName: 'x'.repeat(80),
      footer: 'a\nb\nc\nd\ne',
    }).expect(200);
  });

  it('sucursal: dirección y teléfono con auditoría; límites; ajena o inactiva → 404', async () => {
    const res = await put(`/ticket-settings/branches/${org.branchId}`, {
      address: ' Av. Juárez 100, Centro ',
      phone: '55 1234 5678',
    }).expect(200);
    expect(res.body.branches[0]).toMatchObject({
      id: org.branchId,
      address: 'Av. Juárez 100, Centro',
      phone: '55 1234 5678',
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        action: 'ticket_settings.branch_updated',
        entityId: org.branchId,
      },
    });
    expect(audit.metadata).toEqual({
      before: { address: null, phone: null },
      after: { address: 'Av. Juárez 100, Centro', phone: '55 1234 5678' },
    });
    const branch = await prisma.branch.findUniqueOrThrow({
      where: { id: org.branchId },
    });
    expect(branch.ticketUpdatedAt).not.toBeNull();
    for (const body of [
      { phone: 'abc' },
      { phone: '1'.repeat(21) },
      { address: 'x'.repeat(201) },
    ]) {
      const bad = await put(
        `/ticket-settings/branches/${org.branchId}`,
        body,
      ).expect(400);
      expect(bad.body.errorCode).toBe('validation_failed');
    }
    const foreign = await put(
      `/ticket-settings/branches/${otherOrg.branchId}`,
      { phone: '1' },
    ).expect(404);
    expect(foreign.body.errorCode).toBe('branch_not_found');
    const inactive = await prisma.branch.create({
      data: {
        organizationId: org.id,
        code: `s-${uniqueSuffix()}`,
        name: 'Cerrada',
        isActive: false,
      },
      select: { id: true },
    });
    await put(`/ticket-settings/branches/${inactive.id}`, {
      phone: '1',
    }).expect(404);
    await put('/ticket-settings/branches/x', { phone: '1' }).expect(400);
    const list = await get('/ticket-settings').expect(200);
    expect(list.body.branches.map((b: { id: string }) => b.id)).not.toContain(
      inactive.id,
    );
  });

  it('gerente y cajero → 403', async () => {
    for (const t of [managerToken, cashierToken]) {
      const res = await get('/ticket-settings', t).expect(403);
      expect(res.body.errorCode).toBe('permission_denied');
      await put('/ticket-settings', { footer: 'x' }, t).expect(403);
      await put(
        `/ticket-settings/branches/${org.branchId}`,
        { phone: '1' },
        t,
      ).expect(403);
    }
  });

  it('el detalle de venta y el corte muestran los datos vigentes', async () => {
    await prisma.organization.update({
      where: { id: org.id },
      data: { allowNegativeStock: true },
    });
    const register = await createCashRegister(prisma, org);
    const session = await openSession(server, adminToken, register.id);
    const pza = await unitId(prisma, org.id, 'pza');
    const v = await createSellable(server, adminToken, pza, { price: '10.00' });
    const sale = await confirmSale(
      server,
      adminToken,
      saleBody(
        [{ variantId: v.id, quantity: '1' }],
        [{ method: 'cash', amount: '10.00' }],
        '10.00',
      ),
    ).expect(201);
    await put('/ticket-settings', {
      tradeName: 'Nombre vigente',
      footer: 'Pie vigente',
    }).expect(200);
    await put(`/ticket-settings/branches/${org.branchId}`, {
      phone: '222 123 4567',
    }).expect(200);
    const detail = await get(`/sales/${sale.body.id}`).expect(200);
    expect(detail.body.ticket).toEqual({
      tradeName: 'Nombre vigente',
      footer: 'Pie vigente',
      branchName: expect.any(String),
      address: 'Av. Juárez 100, Centro',
      phone: '222 123 4567',
    });
    const report = await get(`/cash-sessions/${session.id}/report`).expect(200);
    expect(report.body.ticket).toEqual(detail.body.ticket);
  });
});
