import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  DEMO_B_SUPPLIERS,
  DEMO_SUPPLIERS,
  SAMPLE_ORDER_NOTES,
  seedPurchaseSample,
  seedSupplierSample,
} from '../src/database/seed/purchases-seed.js';
import { type QaPins, seedQaUsers } from '../src/database/seed/qa-users.js';
import {
  createOrganization,
  createTestPrisma,
  TEST_ADMIN_PIN,
  uniqueSuffix,
} from './support/fixtures.js';
import { expectReconciled } from './support/inventory.js';

/** Los mismos valores que .env.example (QA_*_PIN). */
const PINS: QaPins = {
  seedAdmin: TEST_ADMIN_PIN,
  admin: '482916',
  cashier: '593027',
  manager: '715283',
  warehouse: '604138',
};

/** Tablas con `updated_at` que el seed de compras podría mover. */
const UPDATED_AT_TABLES = [
  'suppliers',
  'supplier_contacts',
  'purchase_orders',
  'purchase_items',
  'goods_receipts',
  'inventories',
  'sequences',
] as const;

// Criterio 30 (parte de compras, design §12): proveedores y orden de ejemplo
// idempotentes, sin escribir saldos a mano.
describe('Seed de compras (e2e)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  /** Conteos y `max(updated_at)` de compras e inventario de una organización. */
  const state = async (organizationId: string) => {
    const where = { organizationId };
    const counts = {
      suppliers: await prisma.supplier.count({ where }),
      contacts: await prisma.supplierContact.count({ where }),
      orders: await prisma.purchaseOrder.count({ where }),
      items: await prisma.purchaseItem.count({ where }),
      events: await prisma.purchaseOrderEvent.count({ where }),
      receipts: await prisma.goodsReceipt.count({ where }),
      receiptItems: await prisma.goodsReceiptItem.count({ where }),
      movements: await prisma.inventoryMovement.count({ where }),
      sequences: await prisma.sequence.count({ where }),
      audits: await prisma.auditLog.count({ where }),
    };
    const updatedAt: Record<string, string | null> = {};
    for (const table of UPDATED_AT_TABLES) {
      // Nombre fijo de la lista de arriba, no entrada del usuario.
      const [row] = await prisma.$queryRawUnsafe<{ max: Date | null }[]>(
        `SELECT max(updated_at) AS max FROM "${table}" WHERE organization_id = $1::uuid`,
        organizationId,
      );
      updatedAt[table] = row.max?.toISOString() ?? null;
    }
    return { counts, updatedAt };
  };

  const runQa = (code: string) =>
    prisma.$transaction(
      async (tx) => {
        const qa = await seedQaUsers(tx, PINS, code);
        const purchases = await seedPurchaseSample(
          tx,
          qa.organization.organizationId,
        );
        return { organizationId: qa.organization.organizationId, purchases };
      },
      { timeout: 30_000 },
    );

  it('seedSupplierSample: crea el proveedor con su contacto y la segunda corrida no toca nada', async () => {
    const org = await createOrganization(prisma);
    const run = () =>
      prisma.$transaction((tx) =>
        seedSupplierSample(tx, org.id, DEMO_SUPPLIERS),
      );

    expect(await run()).toEqual({
      created: [DEMO_SUPPLIERS[0].legalName],
      existing: [],
    });
    const supplier = await prisma.supplier.findUniqueOrThrow({
      where: {
        organizationId_rfc: {
          organizationId: org.id,
          rfc: DEMO_SUPPLIERS[0].rfc,
        },
      },
      include: { contacts: { orderBy: { position: 'asc' } } },
    });
    expect(supplier).toMatchObject({
      legalName: 'Distribuidora del Centro, S.A. de C.V.',
      tradeName: 'Distribuidora del Centro',
      phone: '5512345678',
      creditDays: 15,
      isActive: true,
      createdById: null,
      searchText:
        'distribuidora del centro, s.a. de c.v. distribuidora del centro dce010101ab1',
    });
    expect(
      supplier.contacts.map((c) => [c.position, c.name, c.jobTitle, c.phone]),
    ).toEqual([[1, 'Jorge Ramírez', 'Ventas', '5587654321']]);

    const before = await state(org.id);
    expect(await run()).toEqual({
      created: [],
      existing: [DEMO_SUPPLIERS[0].legalName],
    });
    expect(await state(org.id)).toEqual(before);
  });

  it('orden de demo-b: partially_received 2 de 4, tres eventos y la segunda corrida no cambia nada', async () => {
    const code = `qa-${uniqueSuffix()}`;
    const first = await runQa(code);
    const { organizationId } = first;
    expect(first.purchases).toMatchObject({
      suppliers: { created: [DEMO_B_SUPPLIERS[0].legalName], existing: [] },
      created: { folio: 'OC-MATRIZ-000001', receiptFolio: 'RC-MATRIZ-000001' },
      skipped: null,
    });

    const users = new Map(
      (
        await prisma.user.findMany({
          where: {
            organizationId,
            username: { in: ['qa-almacen', 'qa-gerente'] },
          },
          select: { id: true, username: true },
        })
      ).map((u) => [u.username, u.id]),
    );
    const almacen = users.get('qa-almacen');
    const gerente = users.get('qa-gerente');

    const order = await prisma.purchaseOrder.findFirstOrThrow({
      where: { organizationId, notes: SAMPLE_ORDER_NOTES },
      include: {
        supplier: { include: { contacts: true } },
        items: true,
        events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        receipts: { include: { items: true } },
      },
    });
    expect(order).toMatchObject({
      folio: 'OC-MATRIZ-000001',
      status: 'partially_received',
      origin: 'normal',
      createdById: almacen,
      authorizedById: gerente,
    });
    expect(order.authorizedAt).not.toBeNull();
    expect(order.supplier).toMatchObject({
      rfc: 'FMN020202CD2',
      tradeName: 'Mayorista del Norte',
      creditDays: 30,
    });
    expect(order.supplier.contacts.map((c) => [c.name, c.email])).toEqual([
      ['Laura Méndez', 'ventas@mayoristanorte.example'],
    ]);
    expect(
      order.items.map((i) => [
        i.sku,
        i.quantity.toFixed(0),
        i.receivedQuantity.toFixed(0),
        i.unitCost.toFixed(4),
        i.taxProfile,
        i.inventoryUnitCost.toFixed(4),
      ]),
    ).toEqual([['DEMOB-PIN-BL', '4', '2', '310.0000', 'IVA_16', '310.0000']]);
    expect([
      order.subtotal.toFixed(2),
      order.taxTotal.toFixed(2),
      order.total.toFixed(2),
    ]).toEqual(['1240.00', '198.40', '1438.40']);

    const [receipt] = order.receipts;
    expect(order.receipts).toHaveLength(1);
    expect(receipt).toMatchObject({
      folio: 'RC-MATRIZ-000001',
      supplierInvoiceFolio: null,
      paymentTerms: 'credit',
      creditDays: 30,
      createdById: almacen,
    });
    expect(receipt.items.map((i) => i.quantity.toFixed(0))).toEqual(['2']);
    expect(receipt.total.toFixed(2)).toBe('719.20');

    expect(
      order.events.map((e) => [
        e.fromStatus,
        e.status,
        e.createdById,
        e.goodsReceiptId,
      ]),
    ).toEqual([
      [null, 'draft', almacen, null],
      ['draft', 'authorized', gerente, null],
      ['authorized', 'partially_received', almacen, receipt.id],
    ]);

    const movements = await prisma.inventoryMovement.findMany({
      where: { organizationId, goodsReceiptId: receipt.id },
    });
    expect(
      movements.map((m) => [
        m.type,
        m.quantity.toFixed(0),
        m.unitCost?.toFixed(4),
        m.createdById,
      ]),
    ).toEqual([['purchase_receipt', '2', '310.0000', almacen]]);
    const balance = await prisma.inventory.findFirstOrThrow({
      where: {
        organizationId,
        variant: { sku: 'DEMOB-PIN-BL' },
        warehouse: { code: 'principal' },
      },
    });
    expect([
      balance.onHand.toFixed(0),
      balance.averageCost?.toFixed(4),
    ]).toEqual(['8', '310.0000']);
    // Sin auditoría, como el resto del seed.
    expect(
      await prisma.auditLog.count({
        where: {
          organizationId,
          entityType: { in: ['purchase_order', 'goods_receipt', 'supplier'] },
        },
      }),
    ).toBe(0);

    const before = await state(organizationId);
    const second = await runQa(code);
    expect(second.purchases).toEqual({
      suppliers: { created: [], existing: [DEMO_B_SUPPLIERS[0].legalName] },
      created: null,
      skipped: 'la orden de ejemplo ya existe (OC-MATRIZ-000001)',
    });
    expect(await state(organizationId)).toEqual(before);
    await expectReconciled(prisma, organizationId);
  });
});
