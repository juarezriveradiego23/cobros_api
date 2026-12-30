import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { PinHasher } from '../../modules/auth/pin/pin-hasher.js';
import {
  ADMIN_ROLE_CODE,
  ALL_PERMISSIONS,
  PERMISSION_DESCRIPTIONS,
  ROLE_MATRIX,
  SYSTEM_ROLES,
  type SystemRoleCode,
} from '../../modules/authz/permissions.js';
import {
  type CatalogSeedSummary,
  DEMO_B_CATALOG,
  DEMO_CATALOG,
  seedCatalogSample,
  seedUnits,
} from './catalog-seed.js';
import {
  DEMO_B_INVENTORY,
  DEMO_INVENTORY,
  type InventorySeedSummary,
  seedInventorySample,
} from './inventory-seed.js';
import {
  DEMO_B_POS,
  DEMO_POS,
  type PosSeedSummary,
  seedPaymentMethods,
  seedPosSample,
} from './pos-seed.js';
import {
  DEMO_B_SUPPLIERS,
  DEMO_SUPPLIERS,
  seedSupplierSample,
  type SupplierSeedSummary,
} from './purchases-seed.js';

type Tx = Prisma.TransactionClient;

export interface SeedOptions {
  /** PIN temporal del admin; solo se usa si el admin aún no existe. */
  adminPin: string;
  /** Crea también la organización `demo-b` (solo desarrollo). */
  extraOrganization?: boolean;
}

export interface SeedOrganizationOptions {
  code: string;
  name: string;
  adminPin: string;
}

export interface OrganizationSeedSummary {
  code: string;
  organizationId: string;
  /** Lo que no existía y se creó. */
  created: string[];
  /** Lo que ya existía (upsert; puede haberse actualizado). */
  existing: string[];
  /** Cambios sobre algo que ya existía (p. ej. la matriz de un rol). */
  updated: string[];
  /**
   * Catálogo de ejemplo: productos creados y saltados (su primer SKU ya
   * existía). Solo en las organizaciones que lo reciben (`demo`, `demo-b`).
   */
  catalog?: CatalogSeedSummary;
  /** Existencias de ejemplo (por movimientos), en las mismas organizaciones que `catalog`. */
  inventory?: InventorySeedSummary;
  /** Ejemplo del POS (caja, ticket, negativos), en las mismas organizaciones. */
  pos?: PosSeedSummary;
  /** Proveedores de ejemplo, en las mismas organizaciones. */
  suppliers?: SupplierSeedSummary;
}

export interface SeedSummary {
  permissions: { created: number; updated: number };
  organizations: OrganizationSeedSummary[];
}

export const DEMO_ORGANIZATION = { code: 'demo', name: 'Organización demo' };
export const EXTRA_ORGANIZATION = {
  code: 'demo-b',
  name: 'Organización demo B',
};
export const SEED_ADMIN_USERNAME = 'admin';
const BRANCH = { code: 'matriz', name: 'Matriz' };
const WAREHOUSE = { code: 'principal', name: 'Almacén principal' };
const ADMIN_EMPLOYEE = {
  employeeNumber: 'ADM-001',
  firstName: 'Administrador',
  lastName: '',
};

const hasher = new PinHasher();

/** Paso 1: catálogo global de permisos (upsert por código). */
export async function seedPermissions(
  tx: Tx,
): Promise<SeedSummary['permissions']> {
  const existing = new Map(
    (
      await tx.permission.findMany({
        select: { code: true, description: true },
      })
    ).map((p) => [p.code, p.description]),
  );
  for (const code of ALL_PERMISSIONS) {
    const description = PERMISSION_DESCRIPTIONS[code];
    // Solo escribe si falta o cambió la descripción: así la segunda corrida
    // no mueve updated_at (criterio 27).
    if (existing.get(code) === description) {
      continue;
    }
    await tx.permission.upsert({
      where: { code },
      create: { code, description },
      update: { description },
    });
  }
  const created = ALL_PERMISSIONS.filter((code) => !existing.has(code)).length;
  return { created, updated: ALL_PERMISSIONS.length - created };
}

/**
 * Pasos 2 a 8 para una organización: la organización, la sucursal `matriz`,
 * el almacén `principal` (por defecto), los roles de sistema con sus permisos
 * exactamente como ROLE_MATRIX, el usuario `admin`, las unidades de medida y
 * las formas de pago. El admin solo se crea si
 * no existe; si existe, no se toca su PIN, estado ni bloqueo y solo se asegura
 * que tenga el rol `admin`. Los permisos deben existir (seedPermissions).
 */
export async function seedOrganization(
  tx: Tx,
  options: SeedOrganizationOptions,
): Promise<OrganizationSeedSummary> {
  const created: string[] = [];
  const existing: string[] = [];
  const updated: string[] = [];
  const track = (label: string, existed: boolean) =>
    (existed ? existing : created).push(label);

  // 2. Organización.
  const existingOrg = await tx.organization.findUnique({
    where: { code: options.code },
    select: { id: true },
  });
  const organization = await tx.organization.upsert({
    where: { code: options.code },
    create: { code: options.code, name: options.name },
    update: {},
    select: { id: true },
  });
  track('organización', existingOrg !== null);
  const organizationId = organization.id;

  // 3. Sucursal matriz.
  const branchKey = { organizationId, code: BRANCH.code };
  const existingBranch = await tx.branch.findUnique({
    where: { organizationId_code: branchKey },
    select: { id: true },
  });
  const branch = await tx.branch.upsert({
    where: { organizationId_code: branchKey },
    create: { ...branchKey, name: BRANCH.name },
    update: {},
    select: { id: true },
  });
  track('sucursal', existingBranch !== null);

  // 4. Almacén principal, por defecto de la matriz.
  const warehouseKey = { organizationId, code: WAREHOUSE.code };
  const existingWarehouse = await tx.warehouse.findUnique({
    where: { organizationId_code: warehouseKey },
    select: { id: true },
  });
  await tx.warehouse.upsert({
    where: { organizationId_code: warehouseKey },
    create: {
      ...warehouseKey,
      branchId: branch.id,
      name: WAREHOUSE.name,
      isDefault: true,
    },
    update: {},
  });
  track('almacén', existingWarehouse !== null);

  // 5. Roles de sistema y su matriz exacta.
  const permissionIds = new Map(
    (
      await tx.permission.findMany({
        where: { code: { in: [...ALL_PERMISSIONS] } },
        select: { id: true, code: true },
      })
    ).map((p) => [p.code, p.id]),
  );
  const roleIds = new Map<SystemRoleCode, string>();
  for (const code of Object.keys(SYSTEM_ROLES) as SystemRoleCode[]) {
    const { name, description } = SYSTEM_ROLES[code];
    const roleKey = { organizationId, code };
    const existingRole = await tx.role.findUnique({
      where: { organizationId_code: roleKey },
      select: { id: true },
    });
    const role = await tx.role.upsert({
      where: { organizationId_code: roleKey },
      create: { ...roleKey, name, description, isSystem: true },
      update: { name, description, isSystem: true },
      select: { id: true },
    });
    track(`rol ${code}`, existingRole !== null);
    roleIds.set(code, role.id);

    const wanted = ROLE_MATRIX[code].map((permission) => {
      const id = permissionIds.get(permission);
      if (!id) {
        throw new Error(
          `Falta el permiso ${permission}; corre seedPermissions primero`,
        );
      }
      return id;
    });
    const removed = await tx.rolePermission.deleteMany({
      where: { roleId: role.id, permissionId: { notIn: wanted } },
    });
    const added = await tx.rolePermission.createMany({
      data: wanted.map((permissionId) => ({
        organizationId,
        roleId: role.id,
        permissionId,
      })),
      skipDuplicates: true,
    });
    if (existingRole && (removed.count > 0 || added.count > 0)) {
      updated.push(`permisos de ${code} (+${added.count} / -${removed.count})`);
    }
  }

  // 6. Usuario admin.
  const adminRoleId = roleIds.get(ADMIN_ROLE_CODE)!;
  const existingAdmin = await tx.user.findUnique({
    where: {
      organizationId_username: {
        organizationId,
        username: SEED_ADMIN_USERNAME,
      },
    },
    select: { id: true },
  });
  if (existingAdmin) {
    const ensured = await tx.userRole.createMany({
      data: [{ organizationId, userId: existingAdmin.id, roleId: adminRoleId }],
      skipDuplicates: true,
    });
    existing.push('usuario admin');
    if (ensured.count > 0) {
      updated.push('rol admin del usuario admin');
    }
  } else {
    const admin = await tx.user.create({
      data: {
        organizationId,
        username: SEED_ADMIN_USERNAME,
        pinHash: await hasher.hash(options.adminPin),
        mustChangePin: true,
      },
      select: { id: true },
    });
    await tx.employee.create({
      data: {
        organizationId,
        userId: admin.id,
        branchId: branch.id,
        ...ADMIN_EMPLOYEE,
      },
    });
    await tx.userRole.create({
      data: { organizationId, userId: admin.id, roleId: adminRoleId },
    });
    created.push('usuario admin');
  }

  // 7. Unidades de medida (no pisa las que el usuario editó).
  track('unidades', await seedUnits(tx, organizationId));

  // 8. Formas de pago (no toca las que existen).
  track('formas de pago', (await seedPaymentMethods(tx, organizationId)) === 0);

  return { code: options.code, organizationId, created, existing, updated };
}

/**
 * Seed idempotente: se puede correr las veces que haga falta y deja el mismo
 * resultado. Todo va en una transacción.
 */
export async function seed(
  prisma: PrismaClient,
  options: SeedOptions,
): Promise<SeedSummary> {
  return prisma.$transaction(
    async (tx) => {
      const permissions = await seedPermissions(tx);
      const demo = await seedOrganization(tx, {
        ...DEMO_ORGANIZATION,
        adminPin: options.adminPin,
      });
      demo.catalog = await seedCatalogSample(
        tx,
        demo.organizationId,
        DEMO_CATALOG,
      );
      demo.inventory = await seedInventorySample(
        tx,
        demo.organizationId,
        DEMO_INVENTORY,
      );
      demo.pos = await seedPosSample(tx, demo.organizationId, DEMO_POS);
      demo.suppliers = await seedSupplierSample(
        tx,
        demo.organizationId,
        DEMO_SUPPLIERS,
      );
      const organizations = [demo];
      if (options.extraOrganization) {
        const extra = await seedOrganization(tx, {
          ...EXTRA_ORGANIZATION,
          adminPin: options.adminPin,
        });
        extra.catalog = await seedCatalogSample(
          tx,
          extra.organizationId,
          DEMO_B_CATALOG,
        );
        extra.inventory = await seedInventorySample(
          tx,
          extra.organizationId,
          DEMO_B_INVENTORY,
        );
        extra.pos = await seedPosSample(tx, extra.organizationId, DEMO_B_POS);
        extra.suppliers = await seedSupplierSample(
          tx,
          extra.organizationId,
          DEMO_B_SUPPLIERS,
        );
        organizations.push(extra);
      }
      return { permissions, organizations };
    },
    { timeout: 30_000 },
  );
}
