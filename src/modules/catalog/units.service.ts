import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { unitInUse, unitNotFound, validationFailed } from './catalog-errors.js';
import { toUnitInfo } from './catalog-mappers.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import type { UnitInfo } from './catalog.types.js';
import { isActiveFilter, type CatalogStatus } from './dto/common.dto.js';
import {
  unitPrecisionProblem,
  type CreateUnitDto,
  type UpdateUnitDto,
} from './dto/taxonomy.dto.js';

/** Unidades de medida de la organización (design §5.8). */
@Injectable()
export class UnitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogTx: CatalogTx,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, status: CatalogStatus): Promise<UnitInfo[]> {
    const rows = await this.prisma.unit.findMany({
      where: {
        organizationId: actor.organizationId,
        ...isActiveFilter(status),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toUnitInfo);
  }

  create(
    actor: AuthUser,
    dto: CreateUnitDto,
    context: RequestContext,
  ): Promise<UnitInfo> {
    return this.catalogTx.write(async (tx) => {
      const unit = await tx.unit.create({
        data: {
          organizationId: actor.organizationId,
          code: dto.code,
          name: dto.name,
          symbol: dto.symbol,
          allowsFraction: dto.allowsFraction,
          precision: dto.precision,
          satUnitKey: dto.satUnitKey ?? null,
          createdById: actor.id,
        },
      });
      await this.record(tx, actor, context, 'units.created', unit.id, {
        code: unit.code,
      });
      return toUnitInfo(unit);
    });
  }

  update(
    actor: AuthUser,
    id: string,
    dto: UpdateUnitDto,
    context: RequestContext,
  ): Promise<UnitInfo> {
    return this.catalogTx.write(async (tx) => {
      // FOR UPDATE: el par allowsFraction/precision se valida contra la fila
      // vigente; dos PATCH simultáneos no pueden violar units_precision_check.
      await tx.$queryRaw`
        SELECT id FROM units
        WHERE organization_id = ${actor.organizationId}::uuid AND id = ${id}::uuid
        FOR UPDATE`;
      const unit = await this.find(tx, actor, id);
      const allowsFraction = dto.allowsFraction ?? unit.allowsFraction;
      const precision = dto.precision ?? unit.precision;
      const problem = unitPrecisionProblem(allowsFraction, precision);
      if (problem) {
        throw validationFailed(problem);
      }
      // Con movimientos, la precisión no baja (design §5.9): las cantidades
      // registradas dejarían de caber en la unidad. Subirla se permite.
      if (
        precision < unit.precision ||
        (unit.allowsFraction && !allowsFraction)
      ) {
        const movement = await tx.inventoryMovement.findFirst({
          where: {
            organizationId: actor.organizationId,
            inventory: { variant: { product: { unitId: unit.id } } },
          },
          select: { id: true },
        });
        if (movement) {
          throw unitInUse();
        }
      }
      const data: Prisma.UnitUpdateInput = {};
      const changed: string[] = [];
      if (dto.name !== undefined && dto.name !== unit.name) {
        data.name = dto.name;
        changed.push('name');
      }
      if (dto.symbol !== undefined && dto.symbol !== unit.symbol) {
        data.symbol = dto.symbol;
        changed.push('symbol');
      }
      if (allowsFraction !== unit.allowsFraction) {
        data.allowsFraction = allowsFraction;
        changed.push('allowsFraction');
      }
      if (precision !== unit.precision) {
        data.precision = precision;
        changed.push('precision');
      }
      if (dto.satUnitKey !== undefined && dto.satUnitKey !== unit.satUnitKey) {
        data.satUnitKey = dto.satUnitKey;
        changed.push('satUnitKey');
      }
      if (changed.length === 0) {
        return toUnitInfo(unit);
      }
      const updated = await tx.unit.update({ where: { id: unit.id }, data });
      await this.record(tx, actor, context, 'units.updated', unit.id, {
        changed,
      });
      return toUnitInfo(updated);
    });
  }

  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<UnitInfo> {
    return this.catalogTx.write(async (tx) => {
      const unit = await this.find(tx, actor, id);
      if (unit.isActive === isActive) {
        return toUnitInfo(unit);
      }
      const updated = await tx.unit.update({
        where: { id: unit.id },
        data: { isActive },
      });
      await this.record(
        tx,
        actor,
        context,
        isActive ? 'units.reactivated' : 'units.deactivated',
        unit.id,
        { code: unit.code },
      );
      return toUnitInfo(updated);
    });
  }

  private async find(tx: Tx, actor: AuthUser, id: string) {
    const unit = await tx.unit.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
    });
    if (!unit) {
      throw unitNotFound();
    }
    return unit;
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
      catalogAuditEntry(actor, context, action, 'unit', id, metadata),
      tx,
    );
  }
}
