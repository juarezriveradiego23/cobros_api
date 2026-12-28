import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import {
  InventoryLedgerService,
  type LedgerLine,
} from '../src/modules/inventory/inventory-ledger.service.js';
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
import {
  createWarehouse,
  expectReconciled,
  newKey,
  stockIn,
} from './support/inventory.js';

const d = (value: string) => new Prisma.Decimal(value);

// Almacenes (design §5.7, §9.2, §11; AC 20).
describe('Inventario: almacenes (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let ledger: InventoryLedgerService;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let token: string;
  let cashierToken: string;
  let pza: string;
  let principalId: string;

  const code = (prefix = 'w') => `${prefix}-${uniqueSuffix()}`;
  const get = (path: string, t = token) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const post = (path: string, t = token) =>
    request(server).post(`/api/v1${path}`).set(bearer(t));
  const patch = (path: string, t = token) =>
    request(server).patch(`/api/v1${path}`).set(bearer(t));

  /** Movimiento directo con el ledger (tipos reservados, sin documento). */
  const record = (lines: LedgerLine[]) =>
    prisma.$transaction((tx) =>
      ledger.record(tx, {
        organizationId: org.id,
        actorId: null,
        source: {},
        lines,
      }),
    );
  async function newVariant(): Promise<string> {
    const product = await createProduct(server, token, { unitId: pza });
    return product.variants[0].id;
  }
  const isDefault = async (id: string) =>
    (
      await prisma.warehouse.findUniqueOrThrow({
        where: { id },
        select: { isDefault: true },
      })
    ).isDefault;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    ledger = app.get(InventoryLedgerService);
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    token = await tokenFor(server, org, admin);
    cashierToken = await tokenFor(server, org, cashier);
    pza = await unitId(prisma, org.id, 'pza');
    principalId = (
      await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: { organizationId: org.id, code: 'principal' },
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await expectReconciled(prisma, otherOrg.id);
    await app.close();
    await prisma.$disconnect();
  });

  describe('alta y consulta', () => {
    it('crea un almacén y lo audita; GET por id y en la lista por code', async () => {
      const c = code('alta');
      const res = await post('/warehouses')
        .send({
          code: `  ${c.toUpperCase()} `,
          name: ' Bodega ',
          branchId: org.branchId,
        })
        .expect(201);
      expect(res.body).toMatchObject({
        code: c,
        name: 'Bodega',
        branch: { id: org.branchId, code: 'matriz' },
        isDefault: false,
        isActive: true,
      });
      expect(Object.keys(res.body).sort()).toEqual(
        [
          'branch',
          'code',
          'createdAt',
          'id',
          'isActive',
          'isDefault',
          'name',
          'updatedAt',
        ].sort(),
      );
      expect(await countAudit(prisma, 'warehouses.created', res.body.id)).toBe(
        1,
      );
      const detail = await get(
        `/warehouses/${res.body.id}`,
        cashierToken,
      ).expect(200);
      expect(detail.body).toEqual(res.body);
      const list = await get('/warehouses', cashierToken).expect(200);
      const codes = (list.body as { code: string }[]).map((w) => w.code);
      expect(codes).toContain(c);
      expect(codes).toEqual([...codes].sort());
    });

    it('código repetido (sin distinguir mayúsculas) → 409 warehouse_code_taken', async () => {
      const c = code('rep');
      await createWarehouse(server, token, org.branchId, c);
      const res = await post('/warehouses')
        .send({ code: c.toUpperCase(), name: 'Otro', branchId: org.branchId })
        .expect(409);
      expect(res.body.errorCode).toBe('warehouse_code_taken');
    });

    it('validación del cuerpo: código inválido, organizationId y sucursal de otra organización', async () => {
      const bad = await post('/warehouses')
        .send({ code: 'con espacio', name: 'X', branchId: org.branchId })
        .expect(400);
      expect(bad.body.errorCode).toBe('validation_failed');
      const extra = await post('/warehouses')
        .send({
          code: code(),
          name: 'X',
          branchId: org.branchId,
          organizationId: otherOrg.id,
        })
        .expect(400);
      expect(extra.body.errorCode).toBe('validation_failed');
      const foreign = await post('/warehouses')
        .send({ code: code(), name: 'X', branchId: otherOrg.branchId })
        .expect(400);
      expect(foreign.body.errorCode).toBe('invalid_branch');
      const foreignDefault = await post('/warehouses')
        .send({
          code: code(),
          name: 'X',
          branchId: otherOrg.branchId,
          isDefault: true,
        })
        .expect(400);
      expect(foreignDefault.body.errorCode).toBe('invalid_branch');
    });

    it('un almacén de otra organización da 404 warehouse_not_found', async () => {
      const foreign = await prisma.warehouse.findUniqueOrThrow({
        where: {
          organizationId_code: {
            organizationId: otherOrg.id,
            code: 'principal',
          },
        },
        select: { id: true },
      });
      const res = await get(`/warehouses/${foreign.id}`).expect(404);
      expect(res.body.errorCode).toBe('warehouse_not_found');
      await patch(`/warehouses/${foreign.id}`).send({ name: 'X' }).expect(404);
      await post(`/warehouses/${foreign.id}/deactivate`).expect(404);
    });

    it('el cajero no administra almacenes (403)', async () => {
      const res = await post('/warehouses', cashierToken)
        .send({ code: code(), name: 'X', branchId: org.branchId })
        .expect(403);
      expect(res.body.errorCode).toBe('permission_denied');
    });
  });

  describe('predeterminado', () => {
    it('PATCH isDefault: true desmarca al anterior y audita default_changed', async () => {
      const nuevo = await createWarehouse(
        server,
        token,
        org.branchId,
        code('def'),
      );
      const previous = (
        await prisma.warehouse.findFirstOrThrow({
          where: {
            organizationId: org.id,
            branchId: org.branchId,
            isDefault: true,
          },
          select: { id: true },
        })
      ).id;
      const res = await patch(`/warehouses/${nuevo.id}`)
        .send({ isDefault: true })
        .expect(200);
      expect(res.body.isDefault).toBe(true);
      expect(await isDefault(previous)).toBe(false);
      expect(
        await countAudit(prisma, 'warehouses.default_changed', nuevo.id),
      ).toBe(1);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'warehouses.default_changed', entityId: nuevo.id },
      });
      expect(audit.metadata).toEqual({
        branchId: org.branchId,
        previousDefaultId: previous,
      });
      // Repetirlo no cambia nada ni audita.
      await patch(`/warehouses/${nuevo.id}`)
        .send({ isDefault: true })
        .expect(200);
      expect(
        await countAudit(prisma, 'warehouses.default_changed', nuevo.id),
      ).toBe(1);
      // Devuelve el predeterminado al principal para el resto de las pruebas.
      await patch(`/warehouses/${principalId}`)
        .send({ isDefault: true })
        .expect(200);
      expect(await isDefault(nuevo.id)).toBe(false);
      expect(await isDefault(principalId)).toBe(true);
    });

    it('POST con isDefault: true desmarca al anterior de la sucursal', async () => {
      const created = await createWarehouse(
        server,
        token,
        org.branchId,
        code('pd'),
        {
          isDefault: true,
        },
      );
      expect(created.isDefault).toBe(true);
      expect(await isDefault(principalId)).toBe(false);
      expect(
        await prisma.warehouse.count({
          where: {
            organizationId: org.id,
            branchId: org.branchId,
            isDefault: true,
          },
        }),
      ).toBe(1);
      await patch(`/warehouses/${principalId}`)
        .send({ isDefault: true })
        .expect(200);
    });

    it('isDefault: false → 400 validation_failed con el mensaje', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('f'));
      const res = await patch(`/warehouses/${w.id}`)
        .send({ isDefault: false })
        .expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
      expect(res.body.message).toContain(
        'Para cambiar el predeterminado marca otro almacén',
      );
      const empty = await patch(`/warehouses/${w.id}`).send({}).expect(400);
      expect(empty.body.errorCode).toBe('validation_failed');
    });

    it('marcar como predeterminado un inactivo → 409 invalid_warehouse y nada cambia', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('in'));
      await post(`/warehouses/${w.id}/deactivate`).expect(200);
      const res = await patch(`/warehouses/${w.id}`)
        .send({ isDefault: true, name: 'Nombre nuevo' })
        .expect(409);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_warehouse',
        message:
          'No se puede marcar como predeterminado un almacén inactivo; reactívalo primero',
      });
      expect(await isDefault(principalId)).toBe(true);
      const after = await get(`/warehouses/${w.id}`).expect(200);
      expect(after.body.name).toBe(w.name);
      expect(after.body.isDefault).toBe(false);
    });

    it('editar el nombre de un inactivo → 200 y audita updated', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('nm'));
      await post(`/warehouses/${w.id}/deactivate`).expect(200);
      const res = await patch(`/warehouses/${w.id}`)
        .send({ name: 'Renombrado' })
        .expect(200);
      expect(res.body).toMatchObject({ name: 'Renombrado', isActive: false });
      expect(await countAudit(prisma, 'warehouses.updated', w.id)).toBe(1);
      // El mismo nombre no audita otra vez.
      await patch(`/warehouses/${w.id}`)
        .send({ name: 'Renombrado' })
        .expect(200);
      expect(await countAudit(prisma, 'warehouses.updated', w.id)).toBe(1);
    });
  });

  describe('desactivar y reactivar (AC 20)', () => {
    it('el predeterminado → 409 warehouse_is_default', async () => {
      const res = await post(`/warehouses/${principalId}/deactivate`).expect(
        409,
      );
      expect(res.body.errorCode).toBe('warehouse_is_default');
    });

    it('con existencia → 409 warehouse_has_stock; en 0 se desactiva', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('st'));
      const variant = await newVariant();
      await record([
        {
          direction: 'inbound',
          type: 'purchase_receipt',
          variantId: variant,
          warehouseId: w.id,
          quantity: d('3'),
          unitCost: d('10.0000'),
        },
      ]);
      const res = await post(`/warehouses/${w.id}/deactivate`).expect(409);
      expect(res.body.errorCode).toBe('warehouse_has_stock');
      await record([
        {
          direction: 'outbound',
          type: 'supplier_return',
          variantId: variant,
          warehouseId: w.id,
          quantity: d('3'),
        },
      ]);
      const ok = await post(`/warehouses/${w.id}/deactivate`).expect(200);
      expect(ok.body.isActive).toBe(false);
    });

    it('solo con reservado → 409 warehouse_has_stock', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('rs'));
      const variant = await newVariant();
      await record([
        {
          direction: 'inbound',
          type: 'purchase_receipt',
          variantId: variant,
          warehouseId: w.id,
          quantity: d('2'),
          unitCost: d('5.0000'),
        },
      ]);
      await prisma.$transaction(async (tx) => {
        await ledger.reserve(tx, {
          organizationId: org.id,
          variantId: variant,
          warehouseId: w.id,
          quantity: d('1'),
        });
      });
      await record([
        {
          direction: 'outbound',
          type: 'supplier_return',
          variantId: variant,
          warehouseId: w.id,
          quantity: d('2'),
        },
      ]);
      const res = await post(`/warehouses/${w.id}/deactivate`).expect(409);
      expect(res.body.errorCode).toBe('warehouse_has_stock');
      await prisma.$transaction(async (tx) => {
        await ledger.release(tx, {
          organizationId: org.id,
          variantId: variant,
          warehouseId: w.id,
          quantity: d('1'),
        });
      });
      await post(`/warehouses/${w.id}/deactivate`).expect(200);
    });

    it('desactivar y reactivar son idempotentes, sin auditoría extra', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('id'));
      await post(`/warehouses/${w.id}/deactivate`).expect(200);
      const again = await post(`/warehouses/${w.id}/deactivate`).expect(200);
      expect(again.body.isActive).toBe(false);
      expect(await countAudit(prisma, 'warehouses.deactivated', w.id)).toBe(1);
      const inactive = await get('/warehouses?status=inactive').expect(200);
      expect((inactive.body as { id: string }[]).map((x) => x.id)).toContain(
        w.id,
      );
      const active = await get('/warehouses').expect(200);
      expect((active.body as { id: string }[]).map((x) => x.id)).not.toContain(
        w.id,
      );
      const back = await post(`/warehouses/${w.id}/reactivate`).expect(200);
      expect(back.body.isActive).toBe(true);
      await post(`/warehouses/${w.id}/reactivate`).expect(200);
      expect(await countAudit(prisma, 'warehouses.reactivated', w.id)).toBe(1);
    });

    it('desactivado: 400 en documentos nuevos y 409 al aplicar un borrador que lo usa', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('dc'));
      const variant = await newVariant();
      const draft = await post('/inventory/adjustments')
        .send({
          warehouseId: w.id,
          reason: 'correction',
          items: [
            {
              variantId: variant,
              quantity: '2',
              direction: 'inbound',
              unitCost: '1.0000',
            },
          ],
        })
        .expect(201);
      await post(`/warehouses/${w.id}/deactivate`).expect(200);
      const applied = await post(
        `/inventory/adjustments/${draft.body.id}/apply`,
      )
        .set('Idempotency-Key', newKey())
        .expect(409);
      expect(applied.body.errorCode).toBe('invalid_warehouse');
      expect(
        await prisma.inventoryMovement.count({
          where: { adjustmentId: draft.body.id },
        }),
      ).toBe(0);
      const created = await post('/inventory/adjustments')
        .send({
          warehouseId: w.id,
          reason: 'damage',
          items: [{ variantId: variant, quantity: '1' }],
        })
        .expect(400);
      expect(created.body.errorCode).toBe('invalid_warehouse');
      // Sigue consultable.
      await get(`/inventory/adjustments/${draft.body.id}`).expect(200);
      await get(`/warehouses/${w.id}`).expect(200);
    });

    it('con una transferencia enviada sin recibir → 409 warehouse_has_open_transfers (origen y destino)', async () => {
      const source = await createWarehouse(
        server,
        token,
        org.branchId,
        code('ts'),
      );
      const dest = await createWarehouse(
        server,
        token,
        org.branchId,
        code('td'),
      );
      const variant = await newVariant();
      await stockIn(server, token, source.id, [
        { variantId: variant, quantity: '2', unitCost: '1.0000' },
      ]);
      const transfer = await post('/inventory/transfers')
        .send({
          sourceWarehouseId: source.id,
          destinationWarehouseId: dest.id,
          items: [{ variantId: variant, quantity: '2' }],
        })
        .expect(201);
      await post(`/inventory/transfers/${transfer.body.id}/send`)
        .set('Idempotency-Key', newKey())
        .expect(200);
      // Los dos quedan con existencia 0 (el origen envió todo; el destino no ha recibido).
      for (const w of [source, dest]) {
        const res = await post(`/warehouses/${w.id}/deactivate`).expect(409);
        expect(res.body.errorCode).toBe('warehouse_has_open_transfers');
      }
      await post(`/inventory/transfers/${transfer.body.id}/receive`)
        .set('Idempotency-Key', newKey())
        .send({
          items: [{ itemId: transfer.body.items[0].id, receivedQuantity: '0' }],
        })
        .expect(200);
      await post(`/warehouses/${source.id}/deactivate`).expect(200);
      await post(`/warehouses/${dest.id}/deactivate`).expect(200);
    });
    it('con una caja activa → 409 warehouse_in_use; con la caja inactiva se desactiva (§8.1)', async () => {
      const w = await createWarehouse(server, token, org.branchId, code('cj'));
      const register = await prisma.cashRegister.create({
        data: {
          organizationId: org.id,
          code: code('caja').toLowerCase().slice(0, 16),
          name: 'Caja 1',
          branchId: org.branchId,
          warehouseId: w.id,
        },
        select: { id: true },
      });
      const res = await post(`/warehouses/${w.id}/deactivate`).expect(409);
      expect(res.body).toMatchObject({
        errorCode: 'warehouse_in_use',
        message:
          'Una caja activa usa este almacén; cámbiale el almacén o desactívala primero',
      });
      expect(await countAudit(prisma, 'warehouses.deactivated', w.id)).toBe(0);
      await prisma.cashRegister.update({
        where: { id: register.id },
        data: { isActive: false, deactivatedAt: new Date() },
      });
      const ok = await post(`/warehouses/${w.id}/deactivate`).expect(200);
      expect(ok.body.isActive).toBe(false);
    });

    it('reactivar con la sucursal inactiva → 400 invalid_branch', async () => {
      const branch = await prisma.branch.create({
        data: { organizationId: org.id, code: code('suc'), name: 'Sucursal' },
        select: { id: true },
      });
      const w = await createWarehouse(server, token, branch.id, code('br'));
      await post(`/warehouses/${w.id}/deactivate`).expect(200);
      await prisma.branch.update({
        where: { id: branch.id },
        data: { isActive: false },
      });
      const res = await post(`/warehouses/${w.id}/reactivate`).expect(400);
      expect(res.body.errorCode).toBe('invalid_branch');
      const create = await post('/warehouses')
        .send({ code: code(), name: 'X', branchId: branch.id })
        .expect(400);
      expect(create.body.errorCode).toBe('invalid_branch');
    });
  });
});
