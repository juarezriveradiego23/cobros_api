import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { productNotFound, variantNotFound } from '../catalog/catalog-errors.js';
import { fitsPrecision, formatQuantity } from './domain/quantity.js';
import {
  instantRange,
  type KardexQuery,
  type MinimumDto,
  type StockQuery,
  type VariantOptionsQuery,
} from './dto/stock.dto.js';
import {
  invalidQuantityPrecision,
  warehouseNotFound,
} from './inventory-errors.js';
import {
  InventoryLedgerService,
  stockKey,
} from './inventory-ledger.service.js';
import {
  ACTOR_SELECT,
  VARIANT_SELECT,
  WAREHOUSE_REF,
  showCosts,
  toKardexEntry,
  toStockEntry,
  toStockRow,
  toVariantOption,
  variantParts,
  type KardexResolutionRow,
  type StockBalanceRow,
  type WarehouseRefRow,
} from './inventory-mappers.js';
import {
  InventoryTx,
  inventoryAuditEntry,
  type RequestContext,
  type Tx,
} from './inventory-tx.js';
import type {
  KardexPage,
  ProductStock,
  StockEntry,
  StockPage,
  VariantOptionPage,
  VariantStock,
} from './inventory.types.js';
import {
  costPendingQuantity,
  listStock,
  listVariantOptions,
} from './stock-queries.js';

type Reader = PrismaService | Tx;

const BALANCE_SELECT = {
  variantId: true,
  warehouseId: true,
  onHand: true,
  reservedQuantity: true,
  averageCost: true,
  minimumQuantity: true,
  updatedAt: true,
} as const;

const DOCUMENT_SELECT = { select: { id: true, folio: true } } as const;
/** Recepción de compra con su orden (kardex, design §5.10). */
const GOODS_RECEIPT_SELECT = {
  select: {
    id: true,
    folio: true,
    purchaseOrder: { select: { id: true, folio: true } },
  },
} as const;

/** El movimiento del otro lado de una resolución de costo, con su documento. */
const LINKED_MOVEMENT_SELECT = {
  id: true,
  sequence: true,
  type: true,
  adjustment: DOCUMENT_SELECT,
  transfer: DOCUMENT_SELECT,
  sale: DOCUMENT_SELECT,
  goodsReceipt: GOODS_RECEIPT_SELECT,
} as const;

/**
 * Consultas de existencias, buscador de variantes, kardex y mínimos (design
 * §5.8, §9.2, §9.3.2). Los ids de la ruta que no son de la organización dan
 * 404. Las claves de costo solo salen con `inventory.read_costs` (§9.7).
 */
@Injectable()
export class StockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryTx: InventoryTx,
    private readonly ledger: InventoryLedgerService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, query: StockQuery): Promise<StockPage> {
    const { rows, total } = await listStock(this.prisma, {
      organizationId: actor.organizationId,
      warehouseId: query.warehouseId,
      search: query.search,
      belowMinimum: query.belowMinimum,
      nonZero: query.nonZero,
      negative: query.negative,
      costPending: query.costPending,
      page: query.page,
      pageSize: query.pageSize,
    });
    const show = showCosts(actor);
    return {
      items: rows.map((row) => toStockRow(row, show)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Una entrada por almacén activo, por `code` (cero si no hay fila). */
  async variantStock(
    actor: AuthUser,
    variantId: string,
  ): Promise<VariantStock> {
    const organizationId = actor.organizationId;
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, organizationId },
      select: VARIANT_SELECT,
    });
    if (!variant) {
      throw variantNotFound();
    }
    const [warehouses, balances] = await Promise.all([
      this.activeWarehouses(organizationId),
      this.prisma.inventory.findMany({
        where: { organizationId, variantId: variant.id },
        select: BALANCE_SELECT,
      }),
    ]);
    const parts = variantParts(variant);
    return {
      ...parts,
      warehouses: this.entries(
        warehouses,
        balances,
        parts.unit.precision,
        showCosts(actor),
      ),
    };
  }

  /** Existencias de todas las variantes del producto en una petición. */
  async productStock(
    actor: AuthUser,
    productId: string,
  ): Promise<ProductStock> {
    const organizationId = actor.organizationId;
    const product = await this.prisma.product.findFirst({
      where: { id: productId, organizationId },
      select: {
        id: true,
        name: true,
        isActive: true,
        unit: { select: { symbol: true, precision: true } },
        variants: {
          select: { id: true, name: true, sku: true, isActive: true },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!product) {
      throw productNotFound();
    }
    const [warehouses, balances] = await Promise.all([
      this.activeWarehouses(organizationId),
      this.prisma.inventory.findMany({
        where: {
          organizationId,
          variantId: { in: product.variants.map((v) => v.id) },
        },
        select: BALANCE_SELECT,
      }),
    ]);
    const show = showCosts(actor);
    const precision = product.unit.precision;
    return {
      product: {
        id: product.id,
        name: product.name,
        isActive: product.isActive,
      },
      unit: { symbol: product.unit.symbol, precision },
      variants: product.variants.map((variant) => ({
        variant: {
          id: variant.id,
          name: variant.name,
          sku: variant.sku,
          isActive: variant.isActive,
        },
        warehouses: this.entries(
          warehouses,
          balances.filter((b) => b.variantId === variant.id),
          precision,
          show,
        ),
      })),
    };
  }

  /** Buscador de variantes de los documentos con la existencia en el almacén. */
  async variantOptions(
    actor: AuthUser,
    warehouseId: string,
    query: VariantOptionsQuery,
  ): Promise<VariantOptionPage> {
    const warehouse = await this.findWarehouse(this.prisma, actor, warehouseId);
    const { rows, total } = await listVariantOptions(this.prisma, {
      organizationId: actor.organizationId,
      warehouseId: warehouse.id,
      search: query.search,
      includeInactive: query.includeInactive,
      page: query.page,
      pageSize: query.pageSize,
    });
    const show = showCosts(actor);
    return {
      items: rows.map((row) => toVariantOption(row, show)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Kardex paginado por `sequence` (estable), con el saldo actual. */
  async kardex(
    actor: AuthUser,
    variantId: string,
    warehouseId: string,
    query: KardexQuery,
  ): Promise<KardexPage> {
    const organizationId = actor.organizationId;
    const createdAt = instantRange(query.from, query.to);
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, organizationId },
      select: VARIANT_SELECT,
    });
    if (!variant) {
      throw variantNotFound();
    }
    const warehouse = await this.findWarehouse(this.prisma, actor, warehouseId);
    const where: Prisma.InventoryMovementWhereInput = {
      organizationId,
      variantId: variant.id,
      warehouseId: warehouse.id,
      ...(createdAt ? { createdAt } : {}),
      ...(query.types ? { type: { in: query.types } } : {}),
    };
    // Renglones, total y saldo de la misma instantánea (NIT-2): el último
    // renglón coincide con `balance` aunque otra operación escriba en medio.
    const { rows, total, balance, pending, resolutions } =
      await this.inventoryTx.snapshot(async (tx) => {
        const rows = await tx.inventoryMovement.findMany({
          where,
          include: {
            createdBy: ACTOR_SELECT,
            adjustment: DOCUMENT_SELECT,
            transfer: DOCUMENT_SELECT,
            sale: { select: { id: true, folio: true, status: true } },
            goodsReceipt: GOODS_RECEIPT_SELECT,
          },
          orderBy: { sequence: query.order },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        });
        const ids = rows.map((r) => r.id);
        return {
          rows,
          total: await tx.inventoryMovement.count({ where }),
          balance: await this.findBalance(
            tx,
            organizationId,
            variant.id,
            warehouse.id,
          ),
          pending: await costPendingQuantity(tx, {
            organizationId,
            variantId: variant.id,
            warehouseId: warehouse.id,
          }),
          resolutions:
            ids.length === 0
              ? []
              : await tx.inventoryCostResolution.findMany({
                  where: {
                    organizationId,
                    OR: [
                      { outboundMovementId: { in: ids } },
                      { inboundMovementId: { in: ids } },
                    ],
                  },
                  select: {
                    quantity: true,
                    unitCost: true,
                    amount: true,
                    outboundMovementId: true,
                    inboundMovementId: true,
                    outbound: { select: LINKED_MOVEMENT_SELECT },
                    inbound: { select: LINKED_MOVEMENT_SELECT },
                  },
                }),
        };
      });
    const byMovement = new Map<string, KardexResolutionRow[]>();
    const push = (id: string, row: KardexResolutionRow) =>
      byMovement.set(id, [...(byMovement.get(id) ?? []), row]);
    for (const r of resolutions) {
      const slice = {
        quantity: r.quantity,
        unitCost: r.unitCost,
        amount: r.amount,
      };
      push(r.outboundMovementId, { ...slice, other: r.inbound });
      push(r.inboundMovementId, { ...slice, other: r.outbound });
    }
    const parts = variantParts(variant);
    const precision = parts.unit.precision;
    const show = showCosts(actor);
    return {
      ...parts,
      balance: toStockEntry(warehouse, balance, precision, show, pending),
      items: rows.map((row) =>
        toKardexEntry(row, precision, show, byMovement.get(row.id)),
      ),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /**
   * Fija o quita el mínimo (design §5.8). 404 de la ruta antes de bloquear;
   * `lock` crea la fila en 0 si falta y da 409 con el almacén inactivo. Quitar
   * el mínimo de una fila que no existe responde en cero sin crearla (N3).
   */
  setMinimum(
    actor: AuthUser,
    variantId: string,
    warehouseId: string,
    dto: MinimumDto,
    context: RequestContext,
  ): Promise<StockEntry> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const variant = await tx.productVariant.findFirst({
        where: { id: variantId, organizationId },
        select: { id: true, product: { select: { unit: true } } },
      });
      if (!variant) {
        throw variantNotFound();
      }
      const warehouse = await this.findWarehouse(tx, actor, warehouseId);
      const show = showCosts(actor);
      const minimum =
        dto.minimumQuantity === null
          ? null
          : new Prisma.Decimal(dto.minimumQuantity);

      if (minimum === null) {
        const existing = await this.findBalance(
          tx,
          organizationId,
          variant.id,
          warehouse.id,
        );
        if (!existing) {
          return toStockEntry(
            warehouse,
            null,
            variant.product.unit.precision,
            show,
          );
        }
      }

      // Ids leídos de la BD (minúsculas): la clave del mapa de `lock` (N2).
      const locked = await this.ledger.lock(tx, organizationId, [
        { variantId: variant.id, warehouseId: warehouse.id },
      ]);
      const s = locked.get(stockKey(warehouse.id, variant.id))!;
      const precision = s.unit.precision;
      if (minimum !== null && !fitsPrecision(minimum, precision)) {
        throw invalidQuantityPrecision(
          undefined,
          s.sku,
          s.unit.symbol,
          precision,
        );
      }
      const unchanged =
        minimum === null
          ? s.minimumQuantity === null
          : s.minimumQuantity !== null && s.minimumQuantity.equals(minimum);
      if (unchanged) {
        return toStockEntry(warehouse, s, precision, show);
      }
      const updated = await tx.inventory.update({
        where: { id: s.inventoryId },
        data: { minimumQuantity: minimum },
        select: BALANCE_SELECT,
      });
      const format = (q: Prisma.Decimal | null) =>
        q === null ? null : formatQuantity(q, precision);
      await this.audit.record(
        inventoryAuditEntry(
          actor,
          context,
          'inventories.minimum_set',
          'inventory',
          s.inventoryId,
          {
            variantId: variant.id,
            warehouseId: warehouse.id,
            before: format(s.minimumQuantity),
            after: format(minimum),
          },
        ),
        tx,
      );
      return toStockEntry(warehouse, updated, precision, show);
    });
  }

  private activeWarehouses(organizationId: string) {
    return this.prisma.warehouse.findMany({
      where: { organizationId, isActive: true },
      select: WAREHOUSE_REF.select,
      orderBy: [{ code: 'asc' }],
    });
  }

  private entries(
    warehouses: readonly WarehouseRefRow[],
    balances: readonly (StockBalanceRow & { warehouseId: string })[],
    precision: number,
    show: boolean,
  ): StockEntry[] {
    const byWarehouse = new Map(balances.map((b) => [b.warehouseId, b]));
    return warehouses.map((warehouse) =>
      toStockEntry(
        warehouse,
        byWarehouse.get(warehouse.id) ?? null,
        precision,
        show,
      ),
    );
  }

  private async findWarehouse(
    client: Reader,
    actor: AuthUser,
    id: string,
  ): Promise<WarehouseRefRow> {
    const warehouse = await client.warehouse.findFirst({
      where: { id, organizationId: actor.organizationId },
      select: WAREHOUSE_REF.select,
    });
    if (!warehouse) {
      throw warehouseNotFound();
    }
    return warehouse;
  }

  private findBalance(
    client: Reader,
    organizationId: string,
    variantId: string,
    warehouseId: string,
  ) {
    return client.inventory.findUnique({
      where: {
        organizationId_variantId_warehouseId: {
          organizationId,
          variantId,
          warehouseId,
        },
      },
      select: BALANCE_SELECT,
    });
  }
}
