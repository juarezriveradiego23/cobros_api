import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  isActiveFilter,
  type CatalogStatus,
} from '../catalog/dto/common.dto.js';
import type {
  CreateWarehouseDto,
  UpdateWarehouseDto,
} from './dto/warehouses.dto.js';
import {
  inactiveDefaultWarehouse,
  invalidBranch,
  warehouseHasOpenPurchaseOrders,
  warehouseHasOpenTransfers,
  warehouseHasStock,
  warehouseInUse,
  warehouseIsDefault,
  warehouseNotFound,
} from './inventory-errors.js';
import { toWarehouseInfo } from './inventory-mappers.js';
import {
  InventoryTx,
  inventoryAuditEntry,
  type RequestContext,
  type Tx,
} from './inventory-tx.js';
import type { WarehouseInfo } from './inventory.types.js';

const WAREHOUSE_INCLUDE = {
  branch: { select: { id: true, code: true, name: true } },
} as const;

/**
 * Almacenes de la organización (design §5.7). Cambiar el predeterminado toma
 * la sucursal `FOR NO KEY UPDATE` y después, en una sola sentencia y en orden
 * de `id`, el almacén que se marca y el predeterminado actual (§7.1).
 */
@Injectable()
export class WarehousesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryTx: InventoryTx,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, status: CatalogStatus): Promise<WarehouseInfo[]> {
    const rows = await this.prisma.warehouse.findMany({
      where: {
        organizationId: actor.organizationId,
        ...isActiveFilter(status),
      },
      include: WAREHOUSE_INCLUDE,
      orderBy: [{ code: 'asc' }],
    });
    return rows.map(toWarehouseInfo);
  }

  async get(actor: AuthUser, id: string): Promise<WarehouseInfo> {
    return toWarehouseInfo(await this.find(this.prisma, actor, id));
  }

  create(
    actor: AuthUser,
    dto: CreateWarehouseDto,
    context: RequestContext,
  ): Promise<WarehouseInfo> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const isDefault = dto.isDefault === true;
      let previousDefaultId: string | null = null;
      if (isDefault) {
        await this.lockBranch(tx, organizationId, dto.branchId);
        // A lo sumo una fila: no hay orden que respetar.
        const current = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM warehouses
          WHERE organization_id = ${organizationId}::uuid
            AND branch_id = ${dto.branchId}::uuid AND is_default
          FOR UPDATE`;
        previousDefaultId = current[0]?.id ?? null;
        if (previousDefaultId) {
          await tx.warehouse.update({
            where: { id: previousDefaultId },
            data: { isDefault: false },
          });
        }
      } else {
        await this.requireActiveBranch(tx, organizationId, dto.branchId);
      }
      const warehouse = await tx.warehouse.create({
        data: {
          organizationId,
          branchId: dto.branchId,
          code: dto.code,
          name: dto.name,
          isDefault,
        },
        include: WAREHOUSE_INCLUDE,
      });
      await this.record(
        tx,
        actor,
        context,
        'warehouses.created',
        warehouse.id,
        {
          code: warehouse.code,
          branchId: warehouse.branchId,
          isDefault,
        },
      );
      if (isDefault) {
        await this.record(
          tx,
          actor,
          context,
          'warehouses.default_changed',
          warehouse.id,
          { branchId: warehouse.branchId, previousDefaultId },
        );
      }
      return toWarehouseInfo(warehouse);
    });
  }

  update(
    actor: AuthUser,
    id: string,
    dto: UpdateWarehouseDto,
    context: RequestContext,
  ): Promise<WarehouseInfo> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      // 1. Sin bloqueo, para conocer la sucursal (no editable).
      const found = await this.find(tx, actor, id);
      let previousDefaultId: string | null = null;
      let defaultChanged = false;
      if (dto.isDefault !== true) {
        // 2. Solo el nombre: esa fila.
        await tx.$queryRaw`
          SELECT id FROM warehouses
          WHERE organization_id = ${organizationId}::uuid AND id = ${found.id}::uuid
          FOR UPDATE`;
      } else {
        // 3. Sucursal y luego el almacén y el predeterminado actual, por id.
        await tx.$queryRaw`
          SELECT id FROM branches
          WHERE organization_id = ${organizationId}::uuid AND id = ${found.branchId}::uuid
          FOR NO KEY UPDATE`;
        const rows = await tx.$queryRaw<
          { id: string; is_active: boolean; is_default: boolean }[]
        >`
          SELECT id, is_active, is_default FROM warehouses
          WHERE organization_id = ${organizationId}::uuid
            AND (id = ${found.id}::uuid OR (branch_id = ${found.branchId}::uuid AND is_default))
          ORDER BY id
          FOR UPDATE`;
        const target = rows.find((row) => row.id === found.id)!;
        // 4. Un inactivo no puede ser el predeterminado; no cambia nada.
        if (!target.is_active) {
          throw inactiveDefaultWarehouse();
        }
        // 5. Desmarca el anterior y después marca el nuevo (índice único parcial).
        if (!target.is_default) {
          previousDefaultId =
            rows.find((row) => row.id !== found.id)?.id ?? null;
          await tx.warehouse.updateMany({
            where: {
              organizationId,
              branchId: found.branchId,
              isDefault: true,
              id: { not: found.id },
            },
            data: { isDefault: false },
          });
          await tx.warehouse.update({
            where: { id: found.id },
            data: { isDefault: true },
          });
          defaultChanged = true;
        }
      }
      // 6. Nombre y auditoría (lectura nueva, con la fila ya tomada).
      const current = await this.find(tx, actor, id);
      const nameChanged = dto.name !== undefined && dto.name !== current.name;
      if (!nameChanged && !defaultChanged) {
        return toWarehouseInfo(current);
      }
      const updated = nameChanged
        ? await tx.warehouse.update({
            where: { id: current.id },
            data: { name: dto.name },
            include: WAREHOUSE_INCLUDE,
          })
        : current;
      if (nameChanged) {
        await this.record(
          tx,
          actor,
          context,
          'warehouses.updated',
          current.id,
          {
            changed: ['name'],
          },
        );
      }
      if (defaultChanged) {
        await this.record(
          tx,
          actor,
          context,
          'warehouses.default_changed',
          current.id,
          { branchId: current.branchId, previousDefaultId },
        );
      }
      return toWarehouseInfo(updated);
    });
  }

  /** Desactivar o reactivar (idempotente: si ya estaba así, sin cambios ni auditoría). */
  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<WarehouseInfo> {
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM warehouses
        WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
        FOR UPDATE`;
      if (rows.length === 0) {
        throw warehouseNotFound();
      }
      const warehouse = await this.find(tx, actor, id);
      if (warehouse.isActive === isActive) {
        return toWarehouseInfo(warehouse);
      }
      if (isActive) {
        await this.requireActiveBranch(tx, organizationId, warehouse.branchId);
      } else {
        if (warehouse.isDefault) {
          throw warehouseIsDefault();
        }
        const withStock = await tx.inventory.findFirst({
          where: {
            organizationId,
            warehouseId: warehouse.id,
            OR: [{ onHand: { not: 0 } }, { reservedQuantity: { not: 0 } }],
          },
          select: { id: true },
        });
        if (withStock) {
          throw warehouseHasStock();
        }
        const openTransfer = await tx.stockTransfer.findFirst({
          where: {
            organizationId,
            status: 'sent',
            OR: [
              { sourceWarehouseId: warehouse.id },
              { destinationWarehouseId: warehouse.id },
            ],
          },
          select: { id: true },
        });
        if (openTransfer) {
          throw warehouseHasOpenTransfers();
        }
        const openPurchaseOrder = await tx.purchaseOrder.findFirst({
          where: {
            organizationId,
            warehouseId: warehouse.id,
            status: { in: ['authorized', 'partially_received'] },
          },
          select: { id: true },
        });
        if (openPurchaseOrder) {
          throw warehouseHasOpenPurchaseOrders();
        }
        const cashRegister = await tx.cashRegister.findFirst({
          where: { organizationId, warehouseId: warehouse.id, isActive: true },
          select: { id: true },
        });
        if (cashRegister) {
          throw warehouseInUse();
        }
      }
      const updated = await tx.warehouse.update({
        where: { id: warehouse.id },
        data: { isActive },
        include: WAREHOUSE_INCLUDE,
      });
      await this.record(
        tx,
        actor,
        context,
        isActive ? 'warehouses.reactivated' : 'warehouses.deactivated',
        warehouse.id,
        { code: warehouse.code },
      );
      return toWarehouseInfo(updated);
    });
  }

  private async find(
    client: Pick<Tx, 'warehouse'>,
    actor: AuthUser,
    id: string,
  ) {
    const warehouse = await client.warehouse.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
      include: WAREHOUSE_INCLUDE,
    });
    if (!warehouse) {
      throw warehouseNotFound();
    }
    return warehouse;
  }

  /** Sucursal activa de la organización (400 `invalid_branch`), sin bloqueo. */
  private async requireActiveBranch(
    tx: Tx,
    organizationId: string,
    branchId: string,
  ): Promise<void> {
    const branch = await tx.branch.findFirst({
      where: { id: branchId, organizationId, isActive: true },
      select: { id: true },
    });
    if (!branch) {
      throw invalidBranch();
    }
  }

  /** Sucursal `FOR NO KEY UPDATE` (no choca con el `FOR KEY SHARE` de las FK); 400 si no existe o está inactiva. */
  private async lockBranch(
    tx: Tx,
    organizationId: string,
    branchId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<{ is_active: boolean }[]>`
      SELECT is_active FROM branches
      WHERE organization_id = ${organizationId}::uuid AND id = ${branchId}::uuid
      FOR NO KEY UPDATE`;
    if (rows.length === 0 || !rows[0].is_active) {
      throw invalidBranch();
    }
  }

  private record(
    tx: Tx,
    actor: AuthUser,
    context: RequestContext,
    action: string,
    id: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      inventoryAuditEntry(actor, context, action, 'warehouse', id, metadata),
      tx,
    );
  }
}
