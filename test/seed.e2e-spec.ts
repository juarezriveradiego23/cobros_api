import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  DEMO_B_CATALOG,
  DEMO_CATALOG,
  SEED_UNITS,
  type SampleProduct,
} from '../src/database/seed/catalog-seed.js';
import {
  DEMO_ORGANIZATION,
  EXTRA_ORGANIZATION,
  SEED_ADMIN_USERNAME,
  seed,
} from '../src/database/seed/seed.js';
import {
  DEMO_B_INVENTORY,
  DEMO_INVENTORY,
  type SampleStock,
} from '../src/database/seed/inventory-seed.js';
import { ean13CheckDigit } from '../src/modules/catalog/domain/ean13.js';
import {
  ROLE_MATRIX,
  type SystemRoleCode,
} from '../src/modules/authz/permissions.js';
import { createTestPrisma, TEST_ADMIN_PIN } from './support/fixtures.js';
import { expectReconciled } from './support/inventory.js';

/** Tablas del catálogo cuyo `max(updated_at)` no debe moverse. */
const CATALOG_TABLES = [
  'units',
  'categories',
  'brands',
  'products',
  'product_variants',
  'product_prices',
  'barcodes',
  'product_images',
  'inventories',
] as const;

// AC 12, 26, 27 y 6: el seed es idempotente, no toca al admin existente y
// siembra unidades y un catálogo de ejemplo distinto en demo y demo-b.
describe('Seed (e2e)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function snapshot() {
    const [
      organizations,
      branches,
      warehouses,
      roles,
      permissions,
      rolePermissions,
      users,
      employees,
      userRoles,
      units,
      categories,
      brands,
      products,
      variants,
      prices,
      barcodes,
      inventories,
      movements,
      adjustments,
      adjustmentItems,
    ] = await Promise.all([
      prisma.organization.count(),
      prisma.branch.count(),
      prisma.warehouse.count(),
      prisma.role.count(),
      prisma.permission.count(),
      prisma.rolePermission.count(),
      prisma.user.count(),
      prisma.employee.count(),
      prisma.userRole.count(),
      prisma.unit.count(),
      prisma.category.count(),
      prisma.brand.count(),
      prisma.product.count(),
      prisma.productVariant.count(),
      prisma.productPrice.count(),
      prisma.barcode.count(),
      prisma.inventory.count(),
      prisma.inventoryMovement.count(),
      prisma.stockAdjustment.count(),
      prisma.stockAdjustmentItem.count(),
    ]);
    const admin = await prisma.user.findFirstOrThrow({
      where: {
        username: SEED_ADMIN_USERNAME,
        organization: { code: DEMO_ORGANIZATION.code },
      },
      select: {
        pinHash: true,
        mustChangePin: true,
        failedPinAttempts: true,
        lockedUntil: true,
        sessionVersion: true,
        updatedAt: true,
      },
    });
    const updatedAt: Record<string, string | null> = {};
    for (const table of CATALOG_TABLES) {
      // Nombre fijo de la lista de arriba, no entrada del usuario.
      const [row] = await prisma.$queryRawUnsafe<{ max: Date | null }[]>(
        `SELECT max(updated_at) AS max FROM "${table}"`,
      );
      updatedAt[table] = row.max?.toISOString() ?? null;
    }
    return {
      counts: {
        organizations,
        branches,
        warehouses,
        roles,
        permissions,
        rolePermissions,
        users,
        employees,
        userRoles,
        units,
        categories,
        brands,
        products,
        variants,
        prices,
        barcodes,
        inventories,
        movements,
        adjustments,
        adjustmentItems,
      },
      admin,
      updatedAt,
    };
  }

  const catalogOf = (organizationCode: string) =>
    prisma.product.findMany({
      where: { organization: { code: organizationCode } },
      include: {
        variants: {
          include: { barcodes: true, prices: { where: { validTo: null } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });

  it('dos corridas dejan los mismos conteos, el mismo admin y el catálogo intacto', async () => {
    await seed(prisma, { adminPin: TEST_ADMIN_PIN });
    const first = await snapshot();

    // Otro PIN en la segunda corrida: no debe tocar al admin que ya existe.
    const summary = await seed(prisma, { adminPin: '470258' });
    const second = await snapshot();

    expect(second).toEqual(first);
    expect(summary.permissions.created).toBe(0);
    expect(summary.organizations[0]).toMatchObject({
      code: DEMO_ORGANIZATION.code,
      created: [],
      updated: [],
    });
    expect(summary.organizations[0].existing).toContain('unidades');
    // global-setup ya sembró cobros_test: los cinco productos existían.
    expect(summary.organizations[0].catalog).toEqual({
      created: 0,
      existing: DEMO_CATALOG.length,
    });
    expect(DEMO_CATALOG).toHaveLength(5);
    // global-setup también sembró las existencias: todas se saltan.
    expect(summary.organizations[0].inventory).toEqual({
      stocked: [],
      skipped: DEMO_INVENTORY.map((line) => line.sku),
    });
  });

  /** Saldo de `principal` por SKU de una organización. */
  async function stockOf(
    organizationCode: string,
    sample: readonly SampleStock[],
  ) {
    const org = await prisma.organization.findUniqueOrThrow({
      where: { code: organizationCode },
      select: { id: true },
    });
    const rows = await prisma.inventory.findMany({
      where: {
        organizationId: org.id,
        warehouse: { code: 'principal' },
        variant: { sku: { in: sample.map((line) => line.sku) } },
      },
      include: { variant: { select: { sku: true } } },
    });
    return new Map(rows.map((row) => [row.variant.sku, row]));
  }

  /** Comprueba las existencias de ejemplo: movimientos, saldo, promedio, mínimo y bajo mínimo. */
  async function expectSampleStock(
    organizationCode: string,
    sample: readonly SampleStock[],
    belowMinimum: string[],
  ) {
    const bySku = await stockOf(organizationCode, sample);
    for (const line of sample) {
      const row = bySku.get(line.sku);
      expect([line.sku, row?.lastMovementSeq]).toEqual([line.sku, 1]);
      expect(row!.onHand.toFixed(3)).toBe(Number(line.quantity).toFixed(3));
      expect(row!.averageCost?.toFixed(4)).toBe(line.unitCost);
      expect(row!.minimumQuantity?.toFixed(3) ?? null).toBe(
        line.minimum === undefined ? null : Number(line.minimum).toFixed(3),
      );
      const movement = await prisma.inventoryMovement.findFirstOrThrow({
        where: { inventory: { id: row!.id } },
        include: { adjustment: true },
      });
      expect(movement).toMatchObject({
        type: 'initial_stock',
        sequence: 1,
        createdById: null,
      });
      expect(movement.adjustment).toMatchObject({
        reason: 'initial_stock',
        status: 'applied',
        notes: 'Existencia inicial de ejemplo',
        createdById: null,
      });
    }
    const below = [...bySku.values()]
      .filter(
        (row) =>
          row.minimumQuantity !== null &&
          row.onHand.minus(row.reservedQuantity).lessThan(row.minimumQuantity),
      )
      .map((row) => row.variant.sku);
    expect(below).toEqual(belowMinimum);
    const org = await prisma.organization.findUniqueOrThrow({
      where: { code: organizationCode },
    });
    await expectReconciled(prisma, org.id);
  }

  it('demo: existencias de ejemplo por movimientos, una bajo mínimo y conciliación vacía (AC 25)', async () => {
    await expectSampleStock(DEMO_ORGANIZATION.code, DEMO_INVENTORY, [
      'DEMO-REF-600',
    ]);
  });

  it('demo tiene las ocho unidades y el catálogo de ejemplo con su desglose', async () => {
    const org = await prisma.organization.findUniqueOrThrow({
      where: { code: DEMO_ORGANIZATION.code },
    });
    const units = await prisma.unit.findMany({
      where: { organizationId: org.id },
      select: {
        code: true,
        name: true,
        symbol: true,
        allowsFraction: true,
        precision: true,
        satUnitKey: true,
      },
    });
    expect(units).toEqual(
      expect.arrayContaining(SEED_UNITS.map((u) => ({ ...u }))),
    );

    const products = await catalogOf(DEMO_ORGANIZATION.code);
    const bySku = new Map(
      products.flatMap((p) => p.variants.map((v) => [v.sku, { p, v }])),
    );
    for (const sample of DEMO_CATALOG) {
      for (const variant of sample.variants) {
        const found = bySku.get(variant.sku);
        expect(found?.p.name).toBe(sample.name);
        expect(found?.p.taxProfile).toBe(sample.taxProfile);
        expect(found?.v.prices[0].price.toFixed(2)).toBe(variant.price);
        expect(found?.v.prices[0].reason).toBe('initial');
        expect(found?.v.prices[0].createdById).toBeNull();
        expect(
          found?.v.barcodes.map((b) => [b.code, b.isPrimary, b.source]),
        ).toEqual(
          variant.barcodes.map((code, i) => [code, i === 0, 'captured']),
        );
      }
    }
    // IVA 8 %: 21.60 = 20.00 + 1.60.
    const water = bySku.get('DEMO-AGU-1L')!.v.prices[0];
    expect([water.base.toFixed(2), water.tax.toFixed(2)]).toEqual([
      '20.00',
      '1.60',
    ]);
    // Variantes con atributos: nombre por defecto con sus valores.
    expect(bySku.get('DEMO-PLA-M-BL')?.v.name).toBe('M / Blanco');
    expect(bySku.get('DEMO-REF-600')?.v.name).toBe('Única');
    // Categoría anidada.
    const refresco = bySku.get('DEMO-REF-600')!.p;
    const refrescos = await prisma.category.findUniqueOrThrow({
      where: { id: refresco.categoryId! },
      include: { parent: true },
    });
    expect([refrescos.parent?.name, refrescos.name]).toEqual([
      'Bebidas',
      'Refrescos',
    ]);
  });

  it('los códigos del ejemplo son EAN-13 válidos', () => {
    for (const sample of [...DEMO_CATALOG, ...DEMO_B_CATALOG]) {
      for (const { barcodes } of sample.variants) {
        for (const code of barcodes) {
          expect([code, Number(code[12])]).toEqual([
            code,
            ean13CheckDigit(code.slice(0, 12)),
          ]);
        }
      }
    }
  });

  it('con demo-b: catálogos disjuntos, idempotente y matriz de roles igual a ROLE_MATRIX', async () => {
    const first = await seed(prisma, {
      adminPin: TEST_ADMIN_PIN,
      extraOrganization: true,
    });
    const extra = first.organizations[1];
    expect(extra.code).toBe(EXTRA_ORGANIZATION.code);
    expect((extra.catalog?.created ?? 0) + (extra.catalog?.existing ?? 0)).toBe(
      DEMO_B_CATALOG.length,
    );

    const before = await snapshot();
    const second = await seed(prisma, {
      adminPin: '470258',
      extraOrganization: true,
    });
    expect(await snapshot()).toEqual(before);
    for (const org of second.organizations) {
      expect(org).toMatchObject({ created: [], updated: [] });
      expect(org.existing).toContain('unidades');
    }
    expect(second.organizations[1].catalog).toEqual({
      created: 0,
      existing: DEMO_B_CATALOG.length,
    });
    expect(second.organizations[1].inventory).toEqual({
      stocked: [],
      skipped: DEMO_B_INVENTORY.map((line) => line.sku),
    });
    await expectSampleStock(EXTRA_ORGANIZATION.code, DEMO_B_INVENTORY, [
      'DEMOB-CLA-KG',
    ]);

    // AC 27: sin nombres, SKU ni códigos en común.
    const keys = (products: Awaited<ReturnType<typeof catalogOf>>) => ({
      names: products.map((p) => p.name),
      skus: products.flatMap((p) => p.variants.map((v) => v.sku)),
      codes: products.flatMap((p) =>
        p.variants.flatMap((v) => v.barcodes.map((b) => b.code)),
      ),
    });
    const demo = keys(await catalogOf(DEMO_ORGANIZATION.code));
    const demoB = keys(await catalogOf(EXTRA_ORGANIZATION.code));
    const sampleSkus = (sample: SampleProduct[]) =>
      sample.flatMap((p) => p.variants.map((v) => v.sku));
    expect(demoB.skus).toEqual(
      expect.arrayContaining(sampleSkus(DEMO_B_CATALOG)),
    );
    for (const field of ['names', 'skus', 'codes'] as const) {
      const shared = demo[field].filter((value) =>
        demoB[field].includes(value),
      );
      expect([field, shared]).toEqual([field, []]);
    }

    // AC 6: la matriz de cada rol de sistema es exactamente ROLE_MATRIX.
    for (const code of [DEMO_ORGANIZATION.code, EXTRA_ORGANIZATION.code]) {
      const roles = await prisma.role.findMany({
        where: { organization: { code }, isSystem: true },
        include: { rolePermissions: { include: { permission: true } } },
      });
      for (const role of roles) {
        expect([
          code,
          role.code,
          role.rolePermissions.map((rp) => rp.permission.code).sort(),
        ]).toEqual([
          code,
          role.code,
          [...ROLE_MATRIX[role.code as SystemRoleCode]].sort(),
        ]);
      }
    }
  });
});
