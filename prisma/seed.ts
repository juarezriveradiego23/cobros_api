// Entrada de `npm run db:seed` (prisma db seed → jiti prisma/seed.ts).
// Crea la organización demo, sus roles y permisos, el usuario admin, las
// unidades de medida, las formas de pago, el catálogo, las existencias y el
// ejemplo del POS (caja, datos del ticket y existencias negativas) y los
// proveedores de ejemplo.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import { seed } from '../src/database/seed/seed.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PinPolicy } from '../src/modules/auth/pin/pin-policy.js';

const seedEnvSchema = z.object({
  DATABASE_URL: z.string('falta en .env').min(1, 'falta en .env'),
  SEED_ADMIN_PIN: z
    .string('falta en .env (ver .env.example)')
    .superRefine((pin, ctx) => {
      const problem = PinPolicy.validate(pin);
      if (problem) {
        ctx.addIssue({ code: 'custom', message: problem });
      }
    }),
  SEED_EXTRA_ORGANIZATION: z.stringbool().default(false),
});

function readSeedEnv() {
  const result = seedEnvSchema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Variables del seed inválidas:\n${issues}`);
  }
  return result.data;
}

async function main(): Promise<void> {
  const env = readSeedEnv();
  // errorFormat 'minimal': con el formato por defecto, un error de Prisma
  // ejecutado bajo jiti termina en un TypeError al formatearse.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
    errorFormat: 'minimal',
  });
  try {
    const summary = await seed(prisma, {
      adminPin: env.SEED_ADMIN_PIN,
      extraOrganization: env.SEED_EXTRA_ORGANIZATION,
    });
    console.log(
      `Permisos: ${summary.permissions.created} creados, ${summary.permissions.updated} ya existían`,
    );
    for (const org of summary.organizations) {
      console.log(`Organización ${org.code}:`);
      console.log(`  creado: ${org.created.join(', ') || 'nada'}`);
      console.log(`  ya existía: ${org.existing.join(', ') || 'nada'}`);
      console.log(`  actualizado: ${org.updated.join(', ') || 'nada'}`);
      if (org.catalog) {
        console.log(
          `  catálogo: ${org.catalog.created} creados, ${org.catalog.existing} ya existían`,
        );
      }
      if (org.inventory) {
        console.log(
          `  inventario: ${org.inventory.stocked.length} con existencia, ${org.inventory.skipped.length} saltadas`,
        );
      }
      if (org.pos) {
        console.log(`  POS creado: ${org.pos.created.join(', ') || 'nada'}`);
        console.log(
          `  POS ya existía: ${org.pos.existing.join(', ') || 'nada'}`,
        );
        console.log(
          `  POS actualizado: ${org.pos.updated.join(', ') || 'nada'}`,
        );
      }
      if (org.suppliers) {
        console.log(
          `  proveedores: ${org.suppliers.created.length} creados, ${org.suppliers.existing.length} ya existían`,
        );
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
