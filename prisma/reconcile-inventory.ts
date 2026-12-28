// Entrada de `npm run inventory:reconcile` (jiti prisma/reconcile-inventory.ts).
// Concilia el libro de movimientos contra los saldos y las transferencias de
// la base de DATABASE_URL (design §12.3). Solo lectura. Imprime el número de
// diferencias y las primeras 20 (ids y cantidades) y sale con 0 si no hay
// ninguna, 1 si hay diferencias o falla la conexión.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { InventoryReconciliation } from '../src/modules/inventory/inventory-reconciliation.js';

const SHOWN = 20;

async function main(): Promise<number> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Falta DATABASE_URL en .env');
  }
  // errorFormat 'minimal': como prisma/seed.ts, por jiti.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    errorFormat: 'minimal',
  });
  try {
    const issues = await new InventoryReconciliation().check(prisma);
    console.log(`Conciliación de inventario: ${issues.length} diferencias`);
    for (const issue of issues.slice(0, SHOWN)) {
      console.log(`  ${JSON.stringify(issue)}`);
    }
    if (issues.length > SHOWN) {
      console.log(`  … y ${issues.length - SHOWN} más`);
    }
    return issues.length === 0 ? 0 : 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
