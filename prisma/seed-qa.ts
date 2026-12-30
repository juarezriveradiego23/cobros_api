// Entrada de `npm run db:seed:qa` (jiti prisma/seed-qa.ts). Solo desarrollo y
// pruebas: crea o restablece los usuarios qa-admin, qa-cajero, qa-gerente y
// qa-almacen en la organización demo-b con los PIN de QA_*_PIN, y la orden de
// compra de ejemplo (proveedor, autorizada y recibida 2 de 4). Nunca toca la
// organización demo. No imprime PIN.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import type { PosSeedSummary } from '../src/database/seed/pos-seed.js';
import {
  type PurchaseSeedSummary,
  seedPurchaseSample,
} from '../src/database/seed/purchases-seed.js';
import { seedQaUsers } from '../src/database/seed/qa-users.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PinPolicy } from '../src/modules/auth/pin/pin-policy.js';

const pin = z
  .string('falta en .env (ver .env.example)')
  .superRefine((value, ctx) => {
    const problem = PinPolicy.validate(value);
    if (problem) {
      ctx.addIssue({ code: 'custom', message: problem });
    }
  });

const qaEnvSchema = z.object({
  DATABASE_URL: z.string('falta en .env').min(1, 'falta en .env'),
  SEED_ADMIN_PIN: pin,
  QA_ADMIN_PIN: pin,
  QA_CASHIER_PIN: pin,
  QA_GERENTE_PIN: pin,
  QA_WAREHOUSE_PIN: pin,
});

function readQaEnv() {
  const result = qaEnvSchema.safeParse(process.env);
  if (!result.success) {
    // Solo las claves y el problema, nunca los valores.
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Variables del seed de QA inválidas:\n${issues}`);
  }
  return result.data;
}

const OUTCOMES = {
  created: 'creado',
  reset: 'restablecido',
  unchanged: 'sin cambios',
} as const;

function printPos(pos: PosSeedSummary): void {
  console.log(`  POS creado: ${pos.created.join(', ') || 'nada'}`);
  console.log(`  POS ya existía: ${pos.existing.join(', ') || 'nada'}`);
  console.log(`  POS actualizado: ${pos.updated.join(', ') || 'nada'}`);
}

function printPurchases(purchases: PurchaseSeedSummary): void {
  const { suppliers } = purchases;
  console.log(
    `  proveedores: ${suppliers.created.length} creados, ${suppliers.existing.length} ya existían`,
  );
  console.log(
    purchases.created
      ? `  orden de ejemplo: ${purchases.created.folio} (recepción ${purchases.created.receiptFolio})`
      : `  orden de ejemplo: sin cambios, ${purchases.skipped}`,
  );
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'db:seed:qa crea usuarios de prueba y no corre con NODE_ENV=production',
    );
  }
  const env = readQaEnv();
  // errorFormat 'minimal': como prisma/seed.ts, por jiti.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
    errorFormat: 'minimal',
  });
  try {
    const { summary, purchases } = await prisma.$transaction(
      async (tx) => {
        const summary = await seedQaUsers(tx, {
          seedAdmin: env.SEED_ADMIN_PIN,
          admin: env.QA_ADMIN_PIN,
          cashier: env.QA_CASHIER_PIN,
          manager: env.QA_GERENTE_PIN,
          warehouse: env.QA_WAREHOUSE_PIN,
        });
        // Después de seedQaUsers: la orden necesita a qa-almacen y qa-gerente.
        const purchases = await seedPurchaseSample(
          tx,
          summary.organization.organizationId,
        );
        return { summary, purchases };
      },
      { timeout: 30_000 },
    );
    const org = summary.organization;
    console.log(`Organización ${org.code}:`);
    console.log(`  creado: ${org.created.join(', ') || 'nada'}`);
    console.log(`  ya existía: ${org.existing.join(', ') || 'nada'}`);
    console.log(`  actualizado: ${org.updated.join(', ') || 'nada'}`);
    console.log(
      `  catálogo: ${summary.catalog.created} creados, ${summary.catalog.existing} ya existían`,
    );
    console.log(
      `  inventario: ${summary.inventory.stocked.length} con existencia, ${summary.inventory.skipped.length} saltadas`,
    );
    printPos(summary.pos);
    printPurchases(purchases);
    for (const user of summary.users) {
      console.log(`Usuario ${user.username}: ${OUTCOMES[user.outcome]}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
