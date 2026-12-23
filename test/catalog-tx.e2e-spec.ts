import { ConflictException, type INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { CatalogTx } from '../src/modules/catalog/catalog-tx.js';
import { createTestApp } from './support/app.js';
import { createProduct, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';

// Red de seguridad de CatalogTx.write (design §6.1): un interbloqueo real
// tomado con SQL crudo (P2010 + TransactionWriteConflict) responde 409
// concurrent_update. La preparación va por HTTP; el interbloqueo, no.
describe('Catálogo: CatalogTx ante un interbloqueo real (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let productP: string;
  let productQ: string;

  beforeAll(async () => {
    app = await createTestApp();
    const server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const token = await tokenFor(server, org, admin);
    const unit = await unitId(prisma, org.id, 'pza');
    productP = (await createProduct(server, token, { unitId: unit })).id;
    productQ = (await createProduct(server, token, { unitId: unit })).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('dos write() que se bloquean al revés: exactamente uno da 409 concurrent_update', async () => {
    const catalogTx = app.get(CatalogTx);
    // Barrera: cada transacción espera a que las dos tengan su primer bloqueo.
    let arrived = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reach = async () => {
      arrived++;
      if (arrived === 2) release();
      await barrier;
    };
    const lockBoth = (first: string, second: string) =>
      catalogTx.write(async (tx) => {
        await catalogTx.lockProduct(tx, org.id, first);
        await reach();
        await catalogTx.lockProduct(tx, org.id, second);
        return 'ok';
      });

    const results = await Promise.allSettled([
      lockBoth(productP, productQ),
      lockBoth(productQ, productP),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const error = rejected[0].reason as ConflictException;
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({
      statusCode: 409,
      errorCode: 'concurrent_update',
    });
  });
});
