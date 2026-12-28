import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import {
  CommerceTx,
  commerceAuditEntry,
  type RequestContext,
  type Tx,
} from './commerce-tx.js';
import type {
  CashRegistersQuery,
  CreateCashRegisterDto,
  UpdateCashRegisterDto,
} from './dto/cash.dto.js';
import {
  cashRegisterInUse,
  cashRegisterNotFound,
  cashRegisterWarehouseInactive,
  invalidBranch,
  invalidWarehouse,
} from './sales-errors.js';
import { REGISTER_INCLUDE, toRegisterView } from './sales-mappers.js';
import type { CashRegisterView } from './sales.types.js';

interface LockedRegister {
  id: string;
  code: string;
  name: string;
  branch_id: string;
  warehouse_id: string;
  is_active: boolean;
}

/**
 * Cajas (design §8.1). Orden de bloqueos: la caja `FOR UPDATE` y después el
 * almacén `FOR SHARE` (§11: 1 → 5).
 */
@Injectable()
export class CashRegistersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
    private readonly audit: AuditService,
  ) {}

  /**
   * Activas (o todas con `includeInactive`, que exige
   * `cash_registers.manage` y se comprueba antes de consultar). Sin paginar.
   */
  async list(
    actor: AuthUser,
    query: CashRegistersQuery,
  ): Promise<CashRegisterView[]> {
    if (query.includeInactive) {
      this.commerceTx.requirePermission(
        actor,
        PERMISSIONS.CASH_REGISTERS_MANAGE,
      );
    }
    const rows = await this.prisma.cashRegister.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(query.includeInactive ? {} : { isActive: true }),
        ...(query.branchId ? { branchId: query.branchId } : {}),
      },
      include: REGISTER_INCLUDE,
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toRegisterView);
  }

  get(actor: AuthUser, id: string): Promise<CashRegisterView> {
    return this.view(this.prisma, actor.organizationId, id);
  }

  create(
    actor: AuthUser,
    dto: CreateCashRegisterDto,
    context: RequestContext,
  ): Promise<CashRegisterView> {
    return this.commerceTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const branches = await tx.$queryRaw<{ is_active: boolean }[]>`
        SELECT is_active FROM branches
        WHERE organization_id = ${organizationId}::uuid AND id = ${dto.branchId}::uuid
        FOR SHARE`;
      if (branches.length === 0 || !branches[0].is_active) {
        throw invalidBranch();
      }
      const warehouseId = await this.lockWarehouse(
        tx,
        organizationId,
        dto.branchId,
        dto.warehouseId,
      );
      const created = await tx.cashRegister.create({
        data: {
          organizationId,
          code: dto.code,
          name: dto.name,
          branchId: dto.branchId,
          warehouseId,
          createdById: actor.id,
        },
        select: { id: true },
      });
      await this.record(
        tx,
        actor,
        context,
        'cash_registers.created',
        created.id,
        {
          code: dto.code,
          name: dto.name,
          branchId: dto.branchId,
          warehouseId,
        },
      );
      return this.view(tx, organizationId, created.id);
    });
  }

  update(
    actor: AuthUser,
    id: string,
    dto: UpdateCashRegisterDto,
    context: RequestContext,
  ): Promise<CashRegisterView> {
    return this.commerceTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const register = await this.lock(tx, organizationId, id);
      const warehouseChanges =
        dto.warehouseId !== undefined &&
        dto.warehouseId.toLowerCase() !== register.warehouse_id;
      if (warehouseChanges && (await this.hasOpenSession(tx, register.id))) {
        throw cashRegisterInUse();
      }
      const warehouseId = warehouseChanges
        ? await this.lockWarehouse(
            tx,
            organizationId,
            register.branch_id,
            dto.warehouseId,
          )
        : register.warehouse_id;
      const name = dto.name ?? register.name;
      if (name === register.name && warehouseId === register.warehouse_id) {
        return this.view(tx, organizationId, register.id);
      }
      await tx.cashRegister.update({
        where: { id: register.id },
        data: { name, warehouseId },
      });
      await this.record(
        tx,
        actor,
        context,
        'cash_registers.updated',
        register.id,
        {
          before: { name: register.name, warehouseId: register.warehouse_id },
          after: { name, warehouseId },
        },
      );
      return this.view(tx, organizationId, register.id);
    });
  }

  /**
   * Desactivar / reactivar, idempotentes por estado. Desactivar con sesión
   * abierta → 409 `cash_register_in_use`; reactivar con el almacén inactivo
   * → 409 `invalid_warehouse` (R5).
   */
  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<CashRegisterView> {
    return this.commerceTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const register = await this.lock(tx, organizationId, id);
      if (register.is_active === isActive) {
        return this.view(tx, organizationId, register.id);
      }
      if (!isActive && (await this.hasOpenSession(tx, register.id))) {
        throw cashRegisterInUse();
      }
      if (isActive) {
        const [warehouse] = await tx.$queryRaw<{ is_active: boolean }[]>`
          SELECT is_active FROM warehouses
          WHERE organization_id = ${organizationId}::uuid AND id = ${register.warehouse_id}::uuid
          FOR SHARE`;
        if (!warehouse?.is_active) {
          throw cashRegisterWarehouseInactive();
        }
      }
      await tx.cashRegister.update({
        where: { id: register.id },
        data: { isActive, deactivatedAt: isActive ? null : new Date() },
      });
      await this.record(
        tx,
        actor,
        context,
        isActive ? 'cash_registers.reactivated' : 'cash_registers.deactivated',
        register.id,
        { code: register.code },
      );
      return this.view(tx, organizationId, register.id);
    });
  }

  private async view(
    client: Pick<Tx, 'cashRegister'>,
    organizationId: string,
    id: string,
  ): Promise<CashRegisterView> {
    const row = await client.cashRegister.findUnique({
      where: { organizationId_id: { organizationId, id } },
      include: REGISTER_INCLUDE,
    });
    if (!row) {
      throw cashRegisterNotFound();
    }
    return toRegisterView(row);
  }

  private async lock(
    tx: Tx,
    organizationId: string,
    id: string,
  ): Promise<LockedRegister> {
    const [row] = await tx.$queryRaw<LockedRegister[]>`
      SELECT id, code::text AS code, name, branch_id, warehouse_id, is_active
      FROM cash_registers
      WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
    if (!row) {
      throw cashRegisterNotFound();
    }
    return row;
  }

  private async hasOpenSession(tx: Tx, registerId: string): Promise<boolean> {
    const open = await tx.cashSession.findFirst({
      where: { cashRegisterId: registerId, status: 'open' },
      select: { id: true },
    });
    return open !== null;
  }

  /**
   * Almacén de la caja `FOR SHARE`: el indicado o el predeterminado de la
   * sucursal, activo y de esa sucursal; si no, 400 `invalid_warehouse`.
   */
  private async lockWarehouse(
    tx: Tx,
    organizationId: string,
    branchId: string,
    warehouseId: string | undefined,
  ): Promise<string> {
    const rows =
      warehouseId === undefined
        ? await tx.$queryRaw<{ id: string; is_active: boolean }[]>`
            SELECT id, is_active FROM warehouses
            WHERE organization_id = ${organizationId}::uuid AND branch_id = ${branchId}::uuid
              AND is_default
            FOR SHARE`
        : await tx.$queryRaw<{ id: string; is_active: boolean }[]>`
            SELECT id, is_active FROM warehouses
            WHERE organization_id = ${organizationId}::uuid AND branch_id = ${branchId}::uuid
              AND id = ${warehouseId}::uuid
            FOR SHARE`;
    if (rows.length === 0 || !rows[0].is_active) {
      throw invalidWarehouse(400);
    }
    return rows[0].id;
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
      commerceAuditEntry(actor, context, action, 'cash_register', id, metadata),
      tx,
    );
  }
}
