import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { validationFailed } from '../catalog/catalog-errors.js';
import { SequencesService } from '../catalog/sequences.service.js';
import {
  adjustmentItemProblem,
  adjustmentMovement,
  keepPreviousCosts,
  planCount,
  type AdjustmentReason,
  type StockDirection,
} from './domain/adjustment-rules.js';
import { formatFolio } from './domain/folio.js';
import { fitsPrecision, formatQuantity } from './domain/quantity.js';
import { operationHash } from './domain/request-hash.js';
import { validateDraftItems } from './draft-items.js';
import type { AdjustmentDto, AdjustmentsQuery } from './dto/adjustments.dto.js';
import { instantRange } from './dto/stock.dto.js';
import {
  adjustmentNotFound,
  invalidDocumentState,
  invalidQuantityPrecision,
  invalidWarehouse,
} from './inventory-errors.js';
import {
  InventoryLedgerService,
  stockKey,
  type LedgerLine,
} from './inventory-ledger.service.js';
import {
  ACTOR_SELECT as ACTOR,
  VARIANT_SELECT,
  WAREHOUSE_REF,
  showCosts,
  toAdjustmentDetail,
  toAdjustmentSummary,
  toOperationResult,
  type MovementLine,
} from './inventory-mappers.js';
import {
  InventoryOperationsService,
  type OperationKey,
} from './inventory-operations.service.js';
import {
  INVENTORY_COMMAND_TIMEOUT,
  InventoryTx,
  inventoryAuditEntry,
  type RequestContext,
  type Tx,
} from './inventory-tx.js';
import type {
  AdjustmentDetail,
  AdjustmentPage,
  CommandOutcome,
  OperationResult,
} from './inventory.types.js';

type Decimal = Prisma.Decimal;

const SUMMARY_INCLUDE = {
  warehouse: WAREHOUSE_REF,
  createdBy: ACTOR,
} as const;

const DETAIL_INCLUDE = {
  ...SUMMARY_INCLUDE,
  appliedBy: ACTOR,
  cancelledBy: ACTOR,
  items: {
    include: { variant: { select: VARIANT_SELECT } },
    orderBy: { lineNumber: 'asc' },
  },
} as const;

interface LockedAdjustment {
  id: string;
  status: 'draft' | 'applied' | 'cancelled';
  folio: string;
  reason: AdjustmentReason;
  warehouse_id: string;
}

/**
 * Ajustes de inventario (design §5.5): borradores sin bloqueos, aplicar con
 * idempotencia (§8.4) y cancelar. Aplicar bloquea el documento, luego todas
 * las partidas con el ledger (el conteo necesita la existencia con la fila
 * tomada) y registra solo las partidas con movimiento.
 */
@Injectable()
export class AdjustmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryTx: InventoryTx,
    private readonly ledger: InventoryLedgerService,
    private readonly operations: InventoryOperationsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  async list(
    actor: AuthUser,
    query: AdjustmentsQuery,
  ): Promise<AdjustmentPage> {
    const where: Prisma.StockAdjustmentWhereInput = {
      organizationId: actor.organizationId,
      ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.reason ? { reason: query.reason } : {}),
    };
    const createdAt = instantRange(query.from, query.to);
    if (createdAt) {
      where.createdAt = createdAt;
    }
    const [rows, total] = await Promise.all([
      this.prisma.stockAdjustment.findMany({
        where,
        include: { ...SUMMARY_INCLUDE, _count: { select: { items: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.stockAdjustment.count({ where }),
    ]);
    return {
      items: rows.map((row) => toAdjustmentSummary(row, row._count.items)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  get(actor: AuthUser, id: string): Promise<AdjustmentDetail> {
    return this.detail(this.prisma, actor, id);
  }

  create(
    actor: AuthUser,
    dto: AdjustmentDto,
    context: RequestContext,
  ): Promise<AdjustmentDetail> {
    this.checkItems(actor, dto);
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const warehouseId = await this.validateDraft(tx, actor, dto);
      const folio = formatFolio(
        'AJ',
        await this.sequences.next(tx, organizationId, 'stock_adjustment'),
      );
      const adjustment = await tx.stockAdjustment.create({
        data: {
          organizationId,
          warehouseId,
          folio,
          reason: dto.reason,
          notes: dto.notes ?? null,
          createdById: actor.id,
        },
        select: { id: true },
      });
      await tx.stockAdjustmentItem.createMany({
        data: this.itemsData(organizationId, adjustment.id, dto),
      });
      await this.record(
        tx,
        actor,
        context,
        'stock_adjustments.created',
        adjustment.id,
        {
          folio,
          warehouseId,
          reason: dto.reason,
          lines: dto.items.length,
        },
      );
      return this.detail(tx, actor, adjustment.id);
    });
  }

  /**
   * Reemplaza el borrador completo (las partidas se borran y se insertan 1…n).
   * Sin `inventory.read_costs`, las partidas conservan el costo previo de su
   * variante (NIT-1) y los motivos se revisan ya con ese costo.
   */
  update(
    actor: AuthUser,
    id: string,
    body: AdjustmentDto,
    context: RequestContext,
  ): Promise<AdjustmentDetail> {
    const hiddenCosts = !showCosts(actor);
    if (hiddenCosts) {
      this.checkCostPermission(actor, body);
    } else {
      this.checkItems(actor, body);
    }
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const adjustment = await this.lockDocument(tx, actor, id);
      if (adjustment.status !== 'draft') {
        throw invalidDocumentState(adjustment.status);
      }
      const dto = hiddenCosts
        ? await this.withPreviousCosts(tx, organizationId, adjustment.id, body)
        : body;
      if (hiddenCosts) {
        this.checkRules(dto);
      }
      const warehouseId = await this.validateDraft(tx, actor, dto);
      await tx.stockAdjustmentItem.deleteMany({
        where: { organizationId, adjustmentId: adjustment.id },
      });
      await tx.stockAdjustmentItem.createMany({
        data: this.itemsData(organizationId, adjustment.id, dto),
      });
      await tx.stockAdjustment.update({
        where: { id: adjustment.id },
        data: { warehouseId, reason: dto.reason, notes: dto.notes ?? null },
      });
      await this.record(
        tx,
        actor,
        context,
        'stock_adjustments.updated',
        adjustment.id,
        {
          folio: adjustment.folio,
          warehouseId,
          reason: dto.reason,
          lines: dto.items.length,
        },
      );
      return this.detail(tx, actor, adjustment.id);
    });
  }

  cancel(
    actor: AuthUser,
    id: string,
    context: RequestContext,
  ): Promise<AdjustmentDetail> {
    return this.inventoryTx.write(async (tx) => {
      const adjustment = await this.lockDocument(tx, actor, id);
      if (adjustment.status !== 'draft') {
        throw invalidDocumentState(adjustment.status);
      }
      await tx.stockAdjustment.update({
        where: { id: adjustment.id },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledById: actor.id,
        },
      });
      await this.record(
        tx,
        actor,
        context,
        'stock_adjustments.cancelled',
        adjustment.id,
        { folio: adjustment.folio },
      );
      return this.detail(tx, actor, adjustment.id);
    });
  }

  /** Aplicar con `Idempotency-Key` (design §5.5, §8.4). */
  apply(
    actor: AuthUser,
    id: string,
    operationId: string,
    context: RequestContext,
  ): Promise<CommandOutcome<AdjustmentDetail>> {
    return this.inventoryTx.write(
      async (tx) => {
        const organizationId = actor.organizationId;
        // 1. Documento FOR UPDATE.
        const adjustment = await this.lockDocument(tx, actor, id);
        // 2. Clave: repetición, reutilizada o nueva.
        const key: OperationKey = {
          organizationId,
          operationId,
          kind: 'adjustment_apply',
          documentId: adjustment.id,
          requestHash: operationHash('adjustment_apply', adjustment.id, null),
        };
        if (await this.operations.isReplay(tx, key)) {
          return {
            result: await this.result(tx, actor, adjustment.id),
            replayed: true,
          };
        }
        // 3. Estado.
        if (adjustment.status !== 'draft') {
          throw invalidDocumentState(adjustment.status);
        }
        // 4. La clave, en la misma transacción que los movimientos.
        await this.operations.insert(tx, key, actor.id);
        // 5. Todas las partidas bloqueadas, luego las líneas con movimiento.
        const warehouseId = adjustment.warehouse_id;
        const items = await tx.stockAdjustmentItem.findMany({
          where: { organizationId, adjustmentId: adjustment.id },
          orderBy: { lineNumber: 'asc' },
        });
        const locked = await this.ledger.lock(
          tx,
          organizationId,
          items.map((item) => ({
            variantId: item.variantId,
            warehouseId,
            line: item.lineNumber,
          })),
        );
        const lines: LedgerLine[] = [];
        const counts: {
          id: string;
          expected: Decimal;
          difference: Decimal;
          quantity: Decimal | null;
          direction: StockDirection | null;
        }[] = [];
        const auditItems: Record<string, unknown>[] = [];
        for (const item of items) {
          const stock = locked.get(stockKey(warehouseId, item.variantId))!;
          const { precision, symbol } = stock.unit;
          const line = item.lineNumber;
          const isCount = adjustment.reason === 'physical_count';
          const captured = isCount ? item.countedQuantity! : item.quantity!;
          if (!fitsPrecision(captured, precision)) {
            throw invalidQuantityPrecision(line, stock.sku, symbol, precision);
          }
          const text = (q: Decimal) => formatQuantity(q, precision);
          const cost = item.unitCost ? { unitCost: item.unitCost } : {};
          const target = { variantId: item.variantId, warehouseId, line };
          if (adjustment.reason === 'physical_count') {
            const plan = planCount(stock.onHand, captured, line);
            if ('problem' in plan) {
              throw validationFailed(plan.problem);
            }
            counts.push({
              id: item.id,
              expected: stock.onHand,
              difference: plan.difference,
              quantity: plan.quantity,
              direction: plan.direction,
            });
            if (plan.direction === 'inbound') {
              lines.push({
                direction: 'inbound',
                type: 'adjustment_in',
                ...target,
                quantity: plan.quantity!,
                ...cost,
              });
            } else if (plan.direction === 'outbound') {
              lines.push({
                direction: 'outbound',
                type: 'adjustment_out',
                ...target,
                quantity: plan.quantity!,
              });
            }
            auditItems.push({
              sku: stock.sku,
              direction: plan.direction,
              quantity: plan.quantity ? text(plan.quantity) : null,
              expected: text(stock.onHand),
              counted: text(captured),
            });
          } else {
            const movement = adjustmentMovement(
              adjustment.reason,
              item.direction ?? undefined,
            );
            lines.push(
              movement.direction === 'inbound'
                ? { ...movement, ...target, quantity: captured, ...cost }
                : { ...movement, ...target, quantity: captured },
            );
            auditItems.push({
              sku: stock.sku,
              direction: movement.direction,
              quantity: text(captured),
            });
          }
        }
        if (lines.length > 0) {
          await this.ledger.record(tx, {
            organizationId,
            actorId: actor.id,
            source: { adjustmentId: adjustment.id },
            lines,
          });
        }
        for (const count of counts) {
          await tx.stockAdjustmentItem.update({
            where: { id: count.id },
            data: {
              expectedQuantity: count.expected,
              difference: count.difference,
              quantity: count.quantity,
              direction: count.direction,
            },
          });
        }
        await tx.stockAdjustment.update({
          where: { id: adjustment.id },
          data: {
            status: 'applied',
            appliedAt: new Date(),
            appliedById: actor.id,
          },
        });
        await this.record(
          tx,
          actor,
          context,
          'stock_adjustments.applied',
          adjustment.id,
          {
            folio: adjustment.folio,
            reason: adjustment.reason,
            lines: items.length,
            movements: lines.length,
            items: auditItems,
          },
        );
        return {
          result: await this.result(tx, actor, adjustment.id),
          replayed: false,
        };
      },
      { timeout: INVENTORY_COMMAND_TIMEOUT },
    );
  }

  /** 403 si trae costo sin `inventory.read_costs`; 400 si una partida no cumple su motivo. */
  private checkItems(actor: AuthUser, dto: AdjustmentDto): void {
    this.checkCostPermission(actor, dto);
    this.checkRules(dto);
  }

  /** 403 `permission_denied` si alguna partida trae costo sin `inventory.read_costs`. */
  private checkCostPermission(actor: AuthUser, dto: AdjustmentDto): void {
    if (dto.items.some((item) => item.unitCost != null)) {
      this.inventoryTx.requirePermission(
        actor,
        PERMISSIONS.INVENTORY_READ_COSTS,
      );
    }
  }

  /** 400 `validation_failed` si una partida no cumple su motivo. */
  private checkRules(dto: AdjustmentDto): void {
    dto.items.forEach((item, index) => {
      const problem = adjustmentItemProblem(dto.reason, item, index + 1);
      if (problem) {
        throw validationFailed(problem);
      }
    });
  }

  /** Almacén activo (400 `invalid_warehouse`), variantes y precisión; devuelve el id del almacén. */
  private async validateDraft(
    tx: Tx,
    actor: AuthUser,
    dto: AdjustmentDto,
  ): Promise<string> {
    const warehouse = await tx.warehouse.findFirst({
      where: {
        id: dto.warehouseId,
        organizationId: actor.organizationId,
        isActive: true,
      },
      select: { id: true },
    });
    if (!warehouse) {
      throw invalidWarehouse(400);
    }
    await validateDraftItems(
      tx,
      actor.organizationId,
      dto.items.map((item, index) => ({
        variantId: item.variantId,
        quantity:
          dto.reason === 'physical_count'
            ? item.countedQuantity
            : item.quantity,
        line: index + 1,
      })),
    );
    return warehouse.id;
  }

  /** El cuerpo con el costo guardado de cada variante en las partidas que no lo traen (NIT-1). */
  private async withPreviousCosts(
    tx: Tx,
    organizationId: string,
    adjustmentId: string,
    dto: AdjustmentDto,
  ): Promise<AdjustmentDto> {
    const previous = await tx.stockAdjustmentItem.findMany({
      where: { organizationId, adjustmentId, unitCost: { not: null } },
      select: { variantId: true, unitCost: true },
    });
    const costs = new Map(
      previous.map((item) => [item.variantId, item.unitCost!.toString()]),
    );
    return {
      warehouseId: dto.warehouseId,
      reason: dto.reason,
      notes: dto.notes,
      items: keepPreviousCosts(dto.reason, dto.items, costs),
    };
  }

  private itemsData(
    organizationId: string,
    adjustmentId: string,
    dto: AdjustmentDto,
  ): Prisma.StockAdjustmentItemCreateManyInput[] {
    return dto.items.map((item, index) => {
      const movement =
        dto.reason === 'physical_count'
          ? null
          : adjustmentMovement(dto.reason, item.direction ?? undefined);
      return {
        organizationId,
        adjustmentId,
        lineNumber: index + 1,
        variantId: item.variantId,
        direction: movement?.direction ?? null,
        quantity: movement ? item.quantity! : null,
        countedQuantity: movement ? null : item.countedQuantity!,
        unitCost: item.unitCost ?? null,
      };
    });
  }

  private async lockDocument(
    tx: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<LockedAdjustment> {
    const rows = await tx.$queryRaw<LockedAdjustment[]>`
      SELECT id, status::text AS status, folio, reason::text AS reason, warehouse_id
      FROM stock_adjustments
      WHERE organization_id = ${actor.organizationId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
    if (rows.length === 0) {
      throw adjustmentNotFound();
    }
    return rows[0];
  }

  private async load(client: Tx, actor: AuthUser, id: string) {
    const organizationId = actor.organizationId;
    const row = await client.stockAdjustment.findUnique({
      where: { organizationId_id: { organizationId, id } },
      include: DETAIL_INCLUDE,
    });
    if (!row) {
      throw adjustmentNotFound();
    }
    const movements =
      row.status === 'applied'
        ? await this.operations.movements(
            client,
            organizationId,
            'adjustment_apply',
            row.id,
          )
        : [];
    const currentOnHand = new Map<string, Decimal>();
    if (row.status === 'draft') {
      const balances = await client.inventory.findMany({
        where: {
          organizationId,
          warehouseId: row.warehouseId,
          variantId: { in: row.items.map((item) => item.variantId) },
        },
        select: { variantId: true, onHand: true },
      });
      for (const balance of balances) {
        currentOnHand.set(balance.variantId, balance.onHand);
      }
    }
    const document = toAdjustmentDetail(row, {
      showCosts: showCosts(actor),
      movements,
      currentOnHand,
    });
    return { row, movements, document };
  }

  private async detail(
    client: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<AdjustmentDetail> {
    return (await this.load(client, actor, id)).document;
  }

  /** Respuesta de aplicar, igual en la primera vez y en la repetición (§8.5). */
  private async result(
    tx: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<OperationResult<AdjustmentDetail>> {
    const { row, movements, document } = await this.load(tx, actor, id);
    const lineByVariant = new Map<string, MovementLine>(
      row.items.map((item) => [
        item.variantId,
        {
          line: item.lineNumber,
          precision: item.variant.product.unit.precision,
        },
      ]),
    );
    return toOperationResult(
      document,
      movements,
      lineByVariant,
      showCosts(actor),
    );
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
      inventoryAuditEntry(
        actor,
        context,
        action,
        'stock_adjustment',
        id,
        metadata,
      ),
      tx,
    );
  }
}
