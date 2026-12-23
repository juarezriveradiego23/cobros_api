import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { validationFailed } from '../catalog/catalog-errors.js';
import { SequencesService } from '../catalog/sequences.service.js';
import { formatFolio } from './domain/folio.js';
import { formatQuantity } from './domain/quantity.js';
import {
  operationHash,
  receivePayload,
  type OperationKind,
} from './domain/request-hash.js';
import { validateDraftItems } from './draft-items.js';
import { instantRange } from './dto/stock.dto.js';
import type {
  ReceiveTransferDto,
  TransferDto,
  TransfersQuery,
} from './dto/transfers.dto.js';
import {
  invalidDocumentState,
  invalidTransferWarehouses,
  invalidWarehouse,
  transferNotFound,
} from './inventory-errors.js';
import {
  InventoryLedgerService,
  type LedgerLine,
} from './inventory-ledger.service.js';
import {
  ACTOR_SELECT,
  VARIANT_SELECT,
  WAREHOUSE_REF,
  showCosts,
  toOperationResult,
  toTransferDetail,
  toTransferSummary,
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
  CommandOutcome,
  OperationResult,
  TransferDetail,
  TransferPage,
} from './inventory.types.js';

const SUMMARY_INCLUDE = {
  sourceWarehouse: WAREHOUSE_REF,
  destinationWarehouse: WAREHOUSE_REF,
  createdBy: ACTOR_SELECT,
} as const;

const DETAIL_INCLUDE = {
  ...SUMMARY_INCLUDE,
  sentBy: ACTOR_SELECT,
  receivedBy: ACTOR_SELECT,
  cancelledBy: ACTOR_SELECT,
  items: {
    include: { variant: { select: VARIANT_SELECT } },
    orderBy: { lineNumber: 'asc' },
  },
} as const;

interface LockedTransfer {
  id: string;
  status: 'draft' | 'sent' | 'received' | 'cancelled';
  folio: string;
  source_warehouse_id: string;
  destination_warehouse_id: string;
}

/**
 * Transferencias entre almacenes (design §5.6): borrador, enviar (salida
 * `transfer_out` del origen al promedio vigente, limitada al disponible),
 * recibir (entrada `transfer_in` al costo enviado; el faltante queda solo en
 * la partida) y cancelar en borrador. Enviar y recibir son idempotentes
 * (§8.4).
 */
@Injectable()
export class TransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryTx: InventoryTx,
    private readonly ledger: InventoryLedgerService,
    private readonly operations: InventoryOperationsService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, query: TransfersQuery): Promise<TransferPage> {
    const where: Prisma.StockTransferWhereInput = {
      organizationId: actor.organizationId,
      ...(query.sourceWarehouseId
        ? { sourceWarehouseId: query.sourceWarehouseId }
        : {}),
      ...(query.destinationWarehouseId
        ? { destinationWarehouseId: query.destinationWarehouseId }
        : {}),
      ...(query.warehouseId
        ? {
            OR: [
              { sourceWarehouseId: query.warehouseId },
              { destinationWarehouseId: query.warehouseId },
            ],
          }
        : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const createdAt = instantRange(query.from, query.to);
    if (createdAt) {
      where.createdAt = createdAt;
    }
    const [rows, total] = await Promise.all([
      this.prisma.stockTransfer.findMany({
        where,
        include: { ...SUMMARY_INCLUDE, _count: { select: { items: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.stockTransfer.count({ where }),
    ]);
    return {
      items: rows.map((row) => toTransferSummary(row, row._count.items)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  get(actor: AuthUser, id: string): Promise<TransferDetail> {
    return this.detail(this.prisma, actor, id);
  }

  create(
    actor: AuthUser,
    dto: TransferDto,
    context: RequestContext,
  ): Promise<TransferDetail> {
    this.checkWarehouses(dto);
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const { sourceId, destinationId } = await this.validateDraft(
        tx,
        actor,
        dto,
      );
      const folio = formatFolio(
        'TR',
        await this.sequences.next(tx, organizationId, 'stock_transfer'),
      );
      const transfer = await tx.stockTransfer.create({
        data: {
          organizationId,
          folio,
          sourceWarehouseId: sourceId,
          destinationWarehouseId: destinationId,
          notes: dto.notes ?? null,
          createdById: actor.id,
        },
        select: { id: true },
      });
      await tx.stockTransferItem.createMany({
        data: this.itemsData(organizationId, transfer.id, dto),
      });
      await this.record(
        tx,
        actor,
        context,
        'stock_transfers.created',
        transfer.id,
        {
          folio,
          sourceWarehouseId: sourceId,
          destinationWarehouseId: destinationId,
          lines: dto.items.length,
        },
      );
      return this.detail(tx, actor, transfer.id);
    });
  }

  /** Reemplaza el borrador completo (las partidas se borran y se insertan 1…n). */
  update(
    actor: AuthUser,
    id: string,
    dto: TransferDto,
    context: RequestContext,
  ): Promise<TransferDetail> {
    this.checkWarehouses(dto);
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const transfer = await this.lockDocument(tx, actor, id);
      if (transfer.status !== 'draft') {
        throw invalidDocumentState(transfer.status);
      }
      const { sourceId, destinationId } = await this.validateDraft(
        tx,
        actor,
        dto,
      );
      await tx.stockTransferItem.deleteMany({
        where: { organizationId, transferId: transfer.id },
      });
      await tx.stockTransferItem.createMany({
        data: this.itemsData(organizationId, transfer.id, dto),
      });
      await tx.stockTransfer.update({
        where: { id: transfer.id },
        data: {
          sourceWarehouseId: sourceId,
          destinationWarehouseId: destinationId,
          notes: dto.notes ?? null,
        },
      });
      await this.record(
        tx,
        actor,
        context,
        'stock_transfers.updated',
        transfer.id,
        {
          folio: transfer.folio,
          sourceWarehouseId: sourceId,
          destinationWarehouseId: destinationId,
          lines: dto.items.length,
        },
      );
      return this.detail(tx, actor, transfer.id);
    });
  }

  /** Solo en borrador: una enviada se corrige con otra transferencia de regreso. */
  cancel(
    actor: AuthUser,
    id: string,
    context: RequestContext,
  ): Promise<TransferDetail> {
    return this.inventoryTx.write(async (tx) => {
      const transfer = await this.lockDocument(tx, actor, id);
      if (transfer.status !== 'draft') {
        throw invalidDocumentState(transfer.status);
      }
      await tx.stockTransfer.update({
        where: { id: transfer.id },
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
        'stock_transfers.cancelled',
        transfer.id,
        { folio: transfer.folio },
      );
      return this.detail(tx, actor, transfer.id);
    });
  }

  /** Enviar (`draft → sent`) con `Idempotency-Key`. */
  send(
    actor: AuthUser,
    id: string,
    operationId: string,
    context: RequestContext,
  ): Promise<CommandOutcome<TransferDetail>> {
    return this.inventoryTx.write(
      async (tx) => {
        const organizationId = actor.organizationId;
        const transfer = await this.lockDocument(tx, actor, id);
        const key: OperationKey = {
          organizationId,
          operationId,
          kind: 'transfer_send',
          documentId: transfer.id,
          requestHash: operationHash('transfer_send', transfer.id, null),
        };
        if (await this.operations.isReplay(tx, key)) {
          return {
            result: await this.result(tx, actor, transfer.id, key.kind),
            replayed: true,
          };
        }
        if (transfer.status !== 'draft') {
          throw invalidDocumentState(transfer.status);
        }
        await this.operations.insert(tx, key, actor.id);
        const items = await tx.stockTransferItem.findMany({
          where: { organizationId, transferId: transfer.id },
          orderBy: { lineNumber: 'asc' },
        });
        const lines: LedgerLine[] = items.map((item) => ({
          direction: 'outbound',
          type: 'transfer_out',
          variantId: item.variantId,
          warehouseId: transfer.source_warehouse_id,
          quantity: item.quantity,
          line: item.lineNumber,
        }));
        const { movements } = await this.ledger.record(tx, {
          organizationId,
          actorId: actor.id,
          source: { transferId: transfer.id },
          lines,
          limit: 'available',
          alsoRequireActive: [transfer.destination_warehouse_id],
        });
        const costByVariant = new Map(
          movements.map((movement) => [movement.variantId, movement.unitCost]),
        );
        for (const item of items) {
          await tx.stockTransferItem.update({
            where: { id: item.id },
            data: { sentUnitCost: costByVariant.get(item.variantId) ?? null },
          });
        }
        await tx.stockTransfer.update({
          where: { id: transfer.id },
          data: { status: 'sent', sentAt: new Date(), sentById: actor.id },
        });
        await this.record(
          tx,
          actor,
          context,
          'stock_transfers.sent',
          transfer.id,
          {
            folio: transfer.folio,
            lines: items.length,
          },
        );
        return {
          result: await this.result(tx, actor, transfer.id, key.kind),
          replayed: false,
        };
      },
      { timeout: INVENTORY_COMMAND_TIMEOUT },
    );
  }

  /**
   * Recibir (`sent → received`) con `Idempotency-Key`: el cuerpo trae todas
   * las partidas; entrada al costo enviado solo de las recibidas > 0, y
   * faltante = enviada − recibida en todas.
   */
  receive(
    actor: AuthUser,
    id: string,
    operationId: string,
    dto: ReceiveTransferDto,
    context: RequestContext,
  ): Promise<CommandOutcome<TransferDetail>> {
    const received = dto.items.map((item) => ({
      itemId: item.itemId.toLowerCase(),
      receivedQuantity: new Prisma.Decimal(item.receivedQuantity),
    }));
    return this.inventoryTx.write(
      async (tx) => {
        const organizationId = actor.organizationId;
        const transfer = await this.lockDocument(tx, actor, id);
        const key: OperationKey = {
          organizationId,
          operationId,
          kind: 'transfer_receive',
          documentId: transfer.id,
          requestHash: operationHash(
            'transfer_receive',
            transfer.id,
            receivePayload(received),
          ),
        };
        if (await this.operations.isReplay(tx, key)) {
          return {
            result: await this.result(tx, actor, transfer.id, key.kind),
            replayed: true,
          };
        }
        if (transfer.status !== 'sent') {
          throw invalidDocumentState(transfer.status);
        }
        const items = await tx.stockTransferItem.findMany({
          where: { organizationId, transferId: transfer.id },
          include: { variant: { select: VARIANT_SELECT } },
          orderBy: { lineNumber: 'asc' },
        });
        // El cuerpo debe traer exactamente las partidas de la transferencia.
        const byItem = new Map(items.map((item) => [item.id, item]));
        for (const entry of received) {
          if (!byItem.has(entry.itemId)) {
            throw validationFailed(
              `La partida ${entry.itemId} no es de esta transferencia`,
            );
          }
        }
        const quantityOf = new Map(
          received.map((entry) => [entry.itemId, entry.receivedQuantity]),
        );
        for (const item of items) {
          const quantity = quantityOf.get(item.id);
          if (quantity === undefined) {
            throw validationFailed(
              `Falta la cantidad recibida de la partida ${item.lineNumber}`,
            );
          }
          if (quantity.greaterThan(item.quantity)) {
            const precision = item.variant.product.unit.precision;
            throw validationFailed(
              `Partida ${item.lineNumber}: la cantidad recibida (${formatQuantity(quantity, precision)}) supera la enviada (${formatQuantity(item.quantity, precision)})`,
            );
          }
        }
        await this.operations.insert(tx, key, actor.id);
        const lines: LedgerLine[] = items
          .filter((item) => quantityOf.get(item.id)!.greaterThan(0))
          .map((item) => ({
            direction: 'inbound',
            type: 'transfer_in',
            variantId: item.variantId,
            warehouseId: transfer.destination_warehouse_id,
            quantity: quantityOf.get(item.id)!,
            ...(item.sentUnitCost ? { unitCost: item.sentUnitCost } : {}),
            line: item.lineNumber,
          }));
        if (lines.length > 0) {
          await this.ledger.record(tx, {
            organizationId,
            actorId: actor.id,
            source: { transferId: transfer.id },
            lines,
          });
        }
        const shortages: { sku: string; quantity: string }[] = [];
        for (const item of items) {
          const quantity = quantityOf.get(item.id)!;
          const shortage = item.quantity.minus(quantity);
          if (shortage.greaterThan(0)) {
            shortages.push({
              sku: item.variant.sku,
              quantity: formatQuantity(
                shortage,
                item.variant.product.unit.precision,
              ),
            });
          }
          await tx.stockTransferItem.update({
            where: { id: item.id },
            data: { receivedQuantity: quantity, shortageQuantity: shortage },
          });
        }
        await tx.stockTransfer.update({
          where: { id: transfer.id },
          data: {
            status: 'received',
            receivedAt: new Date(),
            receivedById: actor.id,
          },
        });
        await this.record(
          tx,
          actor,
          context,
          'stock_transfers.received',
          transfer.id,
          {
            folio: transfer.folio,
            lines: items.length,
            shortageLines: shortages.length,
            shortages,
          },
        );
        return {
          result: await this.result(tx, actor, transfer.id, key.kind),
          replayed: false,
        };
      },
      { timeout: INVENTORY_COMMAND_TIMEOUT },
    );
  }

  /** NIT N1: origen ≠ destino comparando en minúsculas (si no, la CHECK daría 500). */
  private checkWarehouses(dto: TransferDto): void {
    if (
      dto.sourceWarehouseId.toLowerCase() ===
      dto.destinationWarehouseId.toLowerCase()
    ) {
      throw invalidTransferWarehouses();
    }
  }

  /** Origen y destino activos de la organización (400 `invalid_warehouse`), variantes y precisión. */
  private async validateDraft(
    tx: Tx,
    actor: AuthUser,
    dto: TransferDto,
  ): Promise<{ sourceId: string; destinationId: string }> {
    const sourceId = dto.sourceWarehouseId.toLowerCase();
    const destinationId = dto.destinationWarehouseId.toLowerCase();
    const warehouses = await tx.warehouse.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: [sourceId, destinationId] },
        isActive: true,
      },
      select: { id: true },
    });
    if (warehouses.length !== 2) {
      throw invalidWarehouse(400);
    }
    await validateDraftItems(
      tx,
      actor.organizationId,
      dto.items.map((item, index) => ({
        variantId: item.variantId,
        quantity: item.quantity,
        line: index + 1,
      })),
    );
    return { sourceId, destinationId };
  }

  private itemsData(
    organizationId: string,
    transferId: string,
    dto: TransferDto,
  ): Prisma.StockTransferItemCreateManyInput[] {
    return dto.items.map((item, index) => ({
      organizationId,
      transferId,
      lineNumber: index + 1,
      variantId: item.variantId,
      quantity: item.quantity,
    }));
  }

  private async lockDocument(
    tx: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<LockedTransfer> {
    const rows = await tx.$queryRaw<LockedTransfer[]>`
      SELECT id, status::text AS status, folio, source_warehouse_id, destination_warehouse_id
      FROM stock_transfers
      WHERE organization_id = ${actor.organizationId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
    if (rows.length === 0) {
      throw transferNotFound();
    }
    return rows[0];
  }

  private async load(client: Tx, actor: AuthUser, id: string) {
    const row = await client.stockTransfer.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
      include: DETAIL_INCLUDE,
    });
    if (!row) {
      throw transferNotFound();
    }
    return {
      row,
      document: toTransferDetail(row, { showCosts: showCosts(actor) }),
    };
  }

  private async detail(
    client: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<TransferDetail> {
    return (await this.load(client, actor, id)).document;
  }

  /** Respuesta de enviar o recibir, igual en la primera vez y en la repetición (§8.5). */
  private async result(
    tx: Tx,
    actor: AuthUser,
    id: string,
    kind: OperationKind,
  ): Promise<OperationResult<TransferDetail>> {
    const { row, document } = await this.load(tx, actor, id);
    const movements = await this.operations.movements(
      tx,
      actor.organizationId,
      kind,
      row.id,
    );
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
        'stock_transfer',
        id,
        metadata,
      ),
      tx,
    );
  }
}
