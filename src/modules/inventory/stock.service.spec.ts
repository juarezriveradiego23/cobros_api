import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { KardexQuery } from './dto/stock.dto.js';
import type { InventoryLedgerService } from './inventory-ledger.service.js';
import type { InventoryTx } from './inventory-tx.js';
import { StockService } from './stock.service.js';

const d = (value: string) => new Prisma.Decimal(value);
const ORG = '0190d0c0-0000-7000-8000-0000000000aa';
const VARIANT = '0190d0c0-0000-7000-8000-0000000000bb';
const WAREHOUSE = '0190d0c0-0000-7000-8000-0000000000cc';

const actor: AuthUser = {
  id: '0190d0c0-0000-7000-8000-0000000000dd',
  organizationId: ORG,
  username: 'almacen',
  sessionVersion: 1,
  mustChangePin: false,
  branchId: null,
  roleCodes: [],
  permissions: new Set(),
};

// La prueba de concurrencia real no es determinista (habría que confirmar una
// escritura entre dos consultas de la misma petición); aquí se comprueba que
// las lecturas (renglones, total, saldo, pendiente de costo y resoluciones)
// salen del cliente de `snapshot` y no del cliente raíz.
describe('StockService.kardex (NIT-2)', () => {
  it('lee renglones, total y saldo dentro de una sola instantánea', async () => {
    const prisma = {
      productVariant: {
        findFirst: vi.fn().mockResolvedValue({
          id: VARIANT,
          name: 'Única',
          sku: 'SKU-1',
          isActive: true,
          product: {
            id: '0190d0c0-0000-7000-8000-0000000000ee',
            name: 'Producto',
            isActive: true,
            unit: { symbol: 'pza', precision: 0 },
          },
        }),
      },
      warehouse: {
        findFirst: vi.fn().mockResolvedValue({
          id: WAREHOUSE,
          code: 'principal',
          name: 'Principal',
          isActive: true,
        }),
      },
    };
    const tx = {
      inventoryMovement: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: '0190d0c0-0000-7000-8000-0000000000ff',
            variantId: VARIANT,
            warehouseId: WAREHOUSE,
            sequence: 1,
            type: 'initial_stock',
            quantity: d('5'),
            unitCost: d('10'),
            onHandAfter: d('5'),
            averageCostAfter: d('10'),
            createdAt: new Date('2026-12-28T10:00:00Z'),
            adjustment: null,
            transfer: null,
            createdBy: null,
          },
        ]),
        count: vi.fn().mockResolvedValue(1),
      },
      inventory: {
        findUnique: vi.fn().mockResolvedValue({
          variantId: VARIANT,
          warehouseId: WAREHOUSE,
          onHand: d('5'),
          reservedQuantity: d('0'),
          averageCost: d('10'),
          minimumQuantity: null,
          updatedAt: new Date('2026-12-28T10:00:00Z'),
        }),
      },
      inventoryCostResolution: { findMany: vi.fn().mockResolvedValue([]) },
      $queryRaw: vi.fn().mockResolvedValue([{ pending: d('0') }]),
    };
    const inventoryTx = {
      snapshot: vi.fn((fn: (client: unknown) => Promise<unknown>) => fn(tx)),
    };
    const service = new StockService(
      prisma as unknown as PrismaService,
      inventoryTx as unknown as InventoryTx,
      {} as InventoryLedgerService,
      {} as AuditService,
    );
    const query = { page: 1, pageSize: 50, order: 'desc' } as KardexQuery;

    const page = await service.kardex(actor, VARIANT, WAREHOUSE, query);

    expect(inventoryTx.snapshot).toHaveBeenCalledTimes(1);
    expect(tx.inventoryMovement.findMany).toHaveBeenCalledTimes(1);
    expect(tx.inventoryMovement.count).toHaveBeenCalledTimes(1);
    expect(tx.inventory.findUnique).toHaveBeenCalledTimes(1);
    expect(tx.inventoryCostResolution.findMany).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(page.balance.costPendingQuantity).toBe('0');
    expect(page.total).toBe(1);
    expect(page.items[0].onHandAfter).toBe(page.balance.onHand);
  });
});
