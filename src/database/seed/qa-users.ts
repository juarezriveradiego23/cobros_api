import type { Prisma } from '../../generated/prisma/client.js';
import { PinHasher } from '../../modules/auth/pin/pin-hasher.js';
import type { SystemRoleCode } from '../../modules/authz/permissions.js';
import {
  type CatalogSeedSummary,
  DEMO_B_CATALOG,
  seedCatalogSample,
} from './catalog-seed.js';
import {
  DEMO_B_INVENTORY,
  type InventorySeedSummary,
  seedInventorySample,
} from './inventory-seed.js';
import { DEMO_B_POS, type PosSeedSummary, seedPosSample } from './pos-seed.js';
import {
  DEMO_ORGANIZATION,
  EXTRA_ORGANIZATION,
  type OrganizationSeedSummary,
  seedOrganization,
  seedPermissions,
} from './seed.js';

type Tx = Prisma.TransactionClient;

/** PIN de cada usuario QA y del admin de la organización (si hay que crearlo). */
export interface QaPins {
  /** `SEED_ADMIN_PIN`: solo si el admin de `demo-b` aún no existe. */
  seedAdmin: string;
  admin: string;
  cashier: string;
  manager: string;
  warehouse: string;
}

interface QaUserSpec {
  username: string;
  role: SystemRoleCode;
  employeeNumber: string;
  lastName: string;
  pin: keyof Omit<QaPins, 'seedAdmin'>;
}

/** Usuarios de prueba de `demo-b` (design §10.2). */
export const QA_USERS: readonly QaUserSpec[] = [
  {
    username: 'qa-admin',
    role: 'admin',
    employeeNumber: 'QA-ADM',
    lastName: 'Administrador',
    pin: 'admin',
  },
  {
    username: 'qa-cajero',
    role: 'cashier',
    employeeNumber: 'QA-CAJ',
    lastName: 'Cajero',
    pin: 'cashier',
  },
  {
    username: 'qa-gerente',
    role: 'manager',
    employeeNumber: 'QA-GER',
    lastName: 'Gerente',
    pin: 'manager',
  },
  {
    username: 'qa-almacen',
    role: 'warehouse_keeper',
    employeeNumber: 'QA-ALM',
    lastName: 'Almacenista',
    pin: 'warehouse',
  },
];

/** Qué pasó con cada usuario QA. */
export type QaUserOutcome = 'created' | 'reset' | 'unchanged';

export interface QaSeedSummary {
  organization: OrganizationSeedSummary;
  catalog: CatalogSeedSummary;
  inventory: InventorySeedSummary;
  pos: PosSeedSummary;
  users: { username: string; outcome: QaUserOutcome }[];
}

const hasher = new PinHasher();

/**
 * Usuarios QA en `demo-b` (solo desarrollo y pruebas). Idempotente: asegura
 * permisos, la organización, su catálogo, sus existencias y su ejemplo del POS
 * (caja, ticket y negativos); crea los usuarios que
 * falten con el PIN de su variable y `mustChangePin = false`; restablece los
 * que no entran con ese PIN o están bloqueados, inactivos, con intentos
 * fallidos o con cambio de PIN pendiente; no toca los que están bien. Nunca
 * toca la organización `demo`.
 */
export async function seedQaUsers(
  tx: Tx,
  pins: QaPins,
  organizationCode: string = EXTRA_ORGANIZATION.code,
): Promise<QaSeedSummary> {
  if (organizationCode === DEMO_ORGANIZATION.code) {
    throw new Error('seedQaUsers nunca toca la organización demo');
  }
  await seedPermissions(tx);
  const organization = await seedOrganization(tx, {
    code: organizationCode,
    name:
      organizationCode === EXTRA_ORGANIZATION.code
        ? EXTRA_ORGANIZATION.name
        : `Organización ${organizationCode}`,
    adminPin: pins.seedAdmin,
  });
  const organizationId = organization.organizationId;
  const catalog = await seedCatalogSample(tx, organizationId, DEMO_B_CATALOG);
  const inventory = await seedInventorySample(
    tx,
    organizationId,
    DEMO_B_INVENTORY,
  );
  const pos = await seedPosSample(tx, organizationId, DEMO_B_POS);

  const branch = await tx.branch.findUniqueOrThrow({
    where: { organizationId_code: { organizationId, code: 'matriz' } },
    select: { id: true },
  });
  const users: QaSeedSummary['users'] = [];
  for (const spec of QA_USERS) {
    const pin = pins[spec.pin];
    const role = await tx.role.findUniqueOrThrow({
      where: { organizationId_code: { organizationId, code: spec.role } },
      select: { id: true },
    });
    const existing = await tx.user.findUnique({
      where: {
        organizationId_username: { organizationId, username: spec.username },
      },
    });
    let userId: string;
    let outcome: QaUserOutcome;
    if (!existing) {
      const created = await tx.user.create({
        data: {
          organizationId,
          username: spec.username,
          pinHash: await hasher.hash(pin),
          mustChangePin: false,
        },
        select: { id: true },
      });
      await tx.employee.create({
        data: {
          organizationId,
          userId: created.id,
          branchId: branch.id,
          employeeNumber: spec.employeeNumber,
          firstName: 'QA',
          lastName: spec.lastName,
        },
      });
      userId = created.id;
      outcome = 'created';
    } else {
      userId = existing.id;
      const pinMatches = await hasher.verify(pin, existing.pinHash);
      const needsReset =
        !pinMatches ||
        existing.lockedUntil !== null ||
        existing.status !== 'active' ||
        existing.failedPinAttempts > 0 ||
        existing.lastFailedPinAt !== null ||
        existing.mustChangePin;
      if (needsReset) {
        await tx.user.update({
          where: { id: existing.id },
          data: {
            ...(pinMatches
              ? {}
              : {
                  pinHash: await hasher.hash(pin),
                  sessionVersion: { increment: 1 },
                }),
            failedPinAttempts: 0,
            lastFailedPinAt: null,
            lockedUntil: null,
            status: 'active',
            deactivatedAt: null,
            deactivatedById: null,
            mustChangePin: false,
          },
        });
        outcome = 'reset';
      } else {
        outcome = 'unchanged';
      }
    }
    await tx.userRole.createMany({
      data: [{ organizationId, userId, roleId: role.id }],
      skipDuplicates: true,
    });
    users.push({ username: spec.username, outcome });
  }
  return { organization, catalog, inventory, pos, users };
}
