import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { seed } from '../../src/database/seed/seed.js';
import { TEST_ADMIN_PIN } from './fixtures.js';
import {
  databaseName,
  readConnectionEnv,
  resolveTestDatabaseUrl,
} from './test-database.js';

const TEST_DB_NAME = /^[a-z0-9_]+_test$/;
const TABLE_NAME = /^[a-z0-9_]+$/;

/**
 * Prepara cobros_test antes de las e2e: la crea si no existe, aplica las
 * migraciones, vacía las tablas y corre el seed. Corre en el proceso
 * principal de Vitest, donde test.env no aplica; por eso resuelve la URL por
 * su cuenta con la misma función que vitest.config.e2e.ts.
 */
export default async function setup(): Promise<void> {
  const testUrl = resolveTestDatabaseUrl(readConnectionEnv());
  const name = databaseName(testUrl);
  if (!TEST_DB_NAME.test(name)) {
    throw new Error(`Nombre de base de pruebas no permitido: "${name}"`);
  }

  // 1. Crear la base si no existe, desde la base `postgres` del mismo servidor.
  const adminUrl = new URL(testUrl);
  adminUrl.pathname = '/postgres';
  adminUrl.search = '';
  const admin = new PrismaClient({
    adapter: new PrismaPg({ connectionString: adminUrl.toString() }),
  });
  try {
    const rows = await admin.$queryRaw<
      unknown[]
    >`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (rows.length === 0) {
      // El identificador ya se validó contra TEST_DB_NAME.
      await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
    }
  } finally {
    await admin.$disconnect();
  }

  // 2. Migraciones, sin shell (portable a Windows).
  const prismaCli = createRequire(import.meta.url).resolve(
    'prisma/build/index.js',
  );
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: 'pipe',
  });

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: testUrl }),
  });
  try {
    // 3. Vaciar las tablas de la app.
    const tables = (
      await prisma.$queryRaw<{ tablename: string }[]>`
        SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
    ).map((row) => row.tablename);
    if (tables.some((table) => !TABLE_NAME.test(table))) {
      throw new Error(`Nombre de tabla inesperado en ${name}`);
    }
    if (tables.length > 0) {
      await prisma.$executeRawUnsafe(
        `TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
      );
    }

    // 4. Seed con el PIN de prueba.
    await seed(prisma, { adminPin: TEST_ADMIN_PIN });
  } finally {
    await prisma.$disconnect();
  }
}
