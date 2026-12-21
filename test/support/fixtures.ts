import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { seedOrganization } from '../../src/database/seed/seed.js';
import { PinHasher } from '../../src/modules/auth/pin/pin-hasher.js';
import type { SystemRoleCode } from '../../src/modules/authz/permissions.js';

/** PIN del admin que siembra global-setup en cobros_test. */
export const TEST_ADMIN_PIN = '246810';
/** PIN por defecto de los usuarios que crean las fixtures. */
export const TEST_PIN = '135790';

const hasher = new PinHasher();

/** Sufijo aleatorio para que ninguna prueba dependa del estado de otra. */
export function uniqueSuffix(): string {
  return randomBytes(4).toString('hex');
}

/**
 * Cliente Prisma contra la base de pruebas. En los workers de Vitest
 * `DATABASE_URL` ya apunta a cobros_test (test.env de vitest.config.e2e.ts).
 */
export function createTestPrisma(
  connectionString = process.env.DATABASE_URL,
): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export interface TestOrganization {
  id: string;
  code: string;
  branchId: string;
  roleIds: Record<SystemRoleCode, string>;
  adminPin: string;
}

/**
 * Organización nueva con sucursal, almacén, roles de sistema y su admin
 * (PIN TEST_ADMIN_PIN, mustChangePin=true), igual que la del seed.
 */
export async function createOrganization(
  prisma: PrismaClient,
  options: { code?: string; name?: string; adminPin?: string } = {},
): Promise<TestOrganization> {
  const code = options.code ?? `org-${uniqueSuffix()}`;
  const adminPin = options.adminPin ?? TEST_ADMIN_PIN;
  const summary = await prisma.$transaction(
    (tx) =>
      seedOrganization(tx, {
        code,
        name: options.name ?? `Organización ${code}`,
        adminPin,
      }),
    { timeout: 30_000 },
  );
  const organizationId = summary.organizationId;
  const [branch, roles] = await Promise.all([
    prisma.branch.findUniqueOrThrow({
      where: { organizationId_code: { organizationId, code: 'matriz' } },
      select: { id: true },
    }),
    prisma.role.findMany({
      where: { organizationId },
      select: { id: true, code: true },
    }),
  ]);
  return {
    id: organizationId,
    code,
    branchId: branch.id,
    roleIds: Object.fromEntries(roles.map((r) => [r.code, r.id])) as Record<
      SystemRoleCode,
      string
    >,
    adminPin,
  };
}

export interface CreateUserOptions {
  organization: TestOrganization;
  roles: SystemRoleCode[];
  pin?: string;
  mustChangePin?: boolean;
  username?: string;
}

export interface TestUser {
  id: string;
  username: string;
  pin: string;
  organizationId: string;
}

/** Usuario con empleado y roles, directo en la base (sin pasar por la API). */
export async function createUser(
  prisma: PrismaClient,
  options: CreateUserOptions,
): Promise<TestUser> {
  const suffix = uniqueSuffix();
  const username = options.username ?? `u-${suffix}`;
  const pin = options.pin ?? TEST_PIN;
  const organizationId = options.organization.id;
  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        organizationId,
        username,
        pinHash: await hasher.hash(pin),
        mustChangePin: options.mustChangePin ?? false,
      },
      select: { id: true },
    });
    await tx.employee.create({
      data: {
        organizationId,
        userId: created.id,
        branchId: options.organization.branchId,
        employeeNumber: `E-${suffix}`,
        firstName: 'Prueba',
        lastName: username,
      },
    });
    if (options.roles.length > 0) {
      await tx.userRole.createMany({
        data: options.roles.map((role) => ({
          organizationId,
          userId: created.id,
          roleId: options.organization.roleIds[role],
        })),
      });
    }
    return created;
  });
  return { id: user.id, username, pin, organizationId };
}

/** Filas de auditoría con esa acción (y entidad, si se pasa). */
export function countAudit(
  prisma: PrismaClient,
  action: string,
  entityId?: string,
): Promise<number> {
  return prisma.auditLog.count({
    where: { action, ...(entityId ? { entityId } : {}) },
  });
}
