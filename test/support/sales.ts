import { randomUUID } from 'node:crypto';
import {
  Prisma,
  type PrismaClient,
} from '../../src/generated/prisma/client.js';
import { createUser, uniqueSuffix, type TestOrganization } from './fixtures.js';

const d = (value: string) => new Prisma.Decimal(value);

/** Una caja con su sesión abierta por (organización, almacén), para `insertBareSale`. */
const bareSessions = new Map<
  string,
  { id: string; cashRegisterId: string; cashierId: string }
>();

let bareFolio = 0;

/**
 * Venta mínima directa en la BD (sin partidas, pagos ni movimientos), para
 * dar el `saleId` que exigen los movimientos `sale` y `sale_cancellation`
 * cuando la prueba llama a `InventoryLedgerService` directo. Crea una vez por
 * almacén una caja y una sesión abierta de un cajero nuevo. `warehouseId`
 * debe ser de `org.branchId`.
 */
export async function insertBareSale(
  prisma: PrismaClient,
  org: TestOrganization,
  warehouseId: string,
): Promise<string> {
  const key = `${org.id}:${warehouseId}`;
  let session = bareSessions.get(key);
  if (!session) {
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const register = await prisma.cashRegister.create({
      data: {
        organizationId: org.id,
        code: `t-${uniqueSuffix()}`.slice(0, 16),
        name: 'Caja de prueba',
        branchId: org.branchId,
        warehouseId,
      },
    });
    const created = await prisma.cashSession.create({
      data: {
        organizationId: org.id,
        cashRegisterId: register.id,
        branchId: org.branchId,
        warehouseId,
        cashierId: cashier.id,
        openingFloat: d('0.00'),
      },
      select: { id: true, cashRegisterId: true, cashierId: true },
    });
    session = created;
    bareSessions.set(key, session);
  }
  bareFolio += 1;
  const folioNumber = 900_000 + bareFolio;
  const sale = await prisma.sale.create({
    data: {
      organizationId: org.id,
      branchId: org.branchId,
      warehouseId,
      cashRegisterId: session.cashRegisterId,
      cashSessionId: session.id,
      cashierId: session.cashierId,
      folio: `PRUEBA-${folioNumber}`,
      folioNumber,
      operationId: randomUUID(),
      lineCount: 1,
      subtotal: d('10.00'),
      discountTotal: d('0.00'),
      taxTotal: d('1.38'),
      total: d('10.00'),
      changeAmount: d('0.00'),
      discountLimitPercent: d('10.00'),
      maxDiscountPercent: d('0.00'),
    },
    select: { id: true },
  });
  return sale.id;
}
