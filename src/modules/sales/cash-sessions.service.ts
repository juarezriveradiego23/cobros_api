import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { instantRange } from '../inventory/dto/stock.dto.js';
import {
  CommerceOperationsService,
  type CommerceOperationKey,
} from './commerce-operations.service.js';
import {
  CommerceTx,
  commerceAuditEntry,
  type RequestContext,
  type Tx,
} from './commerce-tx.js';
import { cashDifference } from './domain/cash-expected.js';
import {
  cashMovementPayload,
  cashSessionClosePayload,
  cashSessionOpenPayload,
  commerceHash,
} from './domain/request-hash.js';
import type {
  CashMovementDto,
  CashSessionsQuery,
  CloseCashSessionDto,
  OpenCashSessionDto,
} from './dto/cash.dto.js';
import {
  cashRegisterBusy,
  cashRegisterInactive,
  cashSessionAlreadyOpen,
  cashSessionClosed,
  cashSessionNotFound,
  cashSessionNotOwner,
  insufficientCash,
  invalidCashRegister,
  invalidWarehouse,
  permissionDenied,
  validationFailed,
} from './sales-errors.js';
import {
  SESSION_INCLUDE,
  USER_REF,
  money,
  toMovementView,
  toSessionView,
} from './sales-mappers.js';
import { expectedCashOf, sessionStats } from './sales-queries.js';
import type {
  CashMovementView,
  CashSessionView,
  CommerceOutcome,
  Page,
} from './sales.types.js';

type Client = Pick<Tx, 'cashSession' | '$queryRaw'>;

interface LockedSession {
  id: string;
  status: 'open' | 'closed';
  cashier_id: string;
}

const d = (value: string) => new Prisma.Decimal(value);

/**
 * Sesiones de caja y movimientos de efectivo (design §8.2). Orden en todos
 * los comandos: bloqueo → clave → permisos sobre el documento →
 * validaciones del documento → estado. Así una repetición legítima responde
 * lo mismo aunque el estado cambie, y quien no tiene permiso recibe 403
 * antes que un 409 que revele el estado.
 */
@Injectable()
export class CashSessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
    private readonly operations: CommerceOperationsService,
    private readonly audit: AuditService,
  ) {}

  open(
    actor: AuthUser,
    dto: OpenCashSessionDto,
    operationId: string,
    context: RequestContext,
  ): Promise<CommerceOutcome<CashSessionView>> {
    const organizationId = actor.organizationId;
    const openingFloat = d(dto.openingFloat);
    const key: CommerceOperationKey = {
      organizationId,
      operationId,
      kind: 'cash_session_open',
      requestHash: commerceHash(
        'cash_session_open',
        cashSessionOpenPayload({
          actorId: actor.id,
          cashRegisterId: dto.cashRegisterId,
          openingFloat,
        }),
      ),
    };
    return this.commerceTx.write(async (tx) => {
      // 1. Caja FOR UPDATE (serializa dos aperturas de la misma caja).
      const [register] = await tx.$queryRaw<
        {
          id: string;
          is_active: boolean;
          branch_id: string;
          warehouse_id: string;
        }[]
      >`
        SELECT id, is_active, branch_id, warehouse_id FROM cash_registers
        WHERE organization_id = ${organizationId}::uuid AND id = ${dto.cashRegisterId}::uuid
        FOR UPDATE`;
      if (!register) {
        throw invalidCashRegister();
      }
      // 2. Clave.
      const replay = await this.operations.check(tx, key);
      if (replay) {
        return {
          result: await this.view(tx, organizationId, replay.cashSessionId!),
          replayed: true,
        };
      }
      // 3. Estado.
      if (!register.is_active) {
        throw cashRegisterInactive();
      }
      const busy = await tx.cashSession.findFirst({
        where: { cashRegisterId: register.id, status: 'open' },
        select: { id: true },
      });
      if (busy) {
        throw cashRegisterBusy();
      }
      const mine = await tx.cashSession.findFirst({
        where: { organizationId, cashierId: actor.id, status: 'open' },
        select: { id: true },
      });
      if (mine) {
        throw cashSessionAlreadyOpen();
      }
      const [warehouse] = await tx.$queryRaw<{ is_active: boolean }[]>`
        SELECT is_active FROM warehouses
        WHERE organization_id = ${organizationId}::uuid AND id = ${register.warehouse_id}::uuid
        FOR SHARE`;
      if (!warehouse?.is_active) {
        throw invalidWarehouse(409);
      }
      // 4. Inserción (los índices parciales cubren la carrera del mismo
      //    usuario en dos cajas: P2002 → 409 cash_session_already_open).
      const session = await tx.cashSession.create({
        data: {
          organizationId,
          cashRegisterId: register.id,
          branchId: register.branch_id,
          warehouseId: register.warehouse_id,
          cashierId: actor.id,
          openingFloat,
        },
        select: { id: true },
      });
      await this.operations.insert(
        tx,
        key,
        { cashSessionId: session.id },
        actor.id,
      );
      await this.record(
        tx,
        actor,
        context,
        'cash_sessions.opened',
        session.id,
        {
          cashRegisterId: register.id,
          openingFloat: money(openingFloat),
        },
      );
      return {
        result: await this.view(tx, organizationId, session.id),
        replayed: false,
      };
    });
  }

  /** Sesión abierta del usuario; 404 `cash_session_not_found` si no hay. */
  async current(actor: AuthUser): Promise<CashSessionView> {
    const session = await this.prisma.cashSession.findFirst({
      where: {
        organizationId: actor.organizationId,
        cashierId: actor.id,
        status: 'open',
      },
      select: { id: true },
    });
    if (!session) {
      throw cashSessionNotFound();
    }
    return this.view(this.prisma, actor.organizationId, session.id);
  }

  /** Sin `reports.cash`, solo las propias (el filtro `cashierId` se ignora). */
  async list(
    actor: AuthUser,
    query: CashSessionsQuery,
  ): Promise<Page<CashSessionView>> {
    const organizationId = actor.organizationId;
    const where: Prisma.CashSessionWhereInput = {
      organizationId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.cashRegisterId ? { cashRegisterId: query.cashRegisterId } : {}),
    };
    if (!actor.permissions.has(PERMISSIONS.REPORTS_CASH)) {
      where.cashierId = actor.id;
    } else if (query.cashierId) {
      where.cashierId = query.cashierId;
    }
    const openedAt = instantRange(query.from, query.to);
    if (openedAt) {
      where.openedAt = openedAt;
    }
    const rows = await this.prisma.cashSession.findMany({
      where,
      include: SESSION_INCLUDE,
      orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    const total = await this.prisma.cashSession.count({ where });
    const stats = await sessionStats(
      this.prisma,
      organizationId,
      rows.map((row) => row.id),
    );
    return {
      items: rows.map((row) => toSessionView(row, stats.get(row.id)!)),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  }

  /** Detalle; ajena sin `reports.cash` → 403 `permission_denied`. */
  async get(actor: AuthUser, id: string): Promise<CashSessionView> {
    await this.findReadable(this.prisma, actor, id);
    return this.view(this.prisma, actor.organizationId, id);
  }

  /**
   * Comprueba que la sesión exista en la organización (404) y que el actor
   * pueda leerla: propia, o ajena con `reports.cash` (403).
   */
  async findReadable(
    client: Pick<Tx, 'cashSession'>,
    actor: AuthUser,
    id: string,
  ): Promise<{ id: string; cashierId: string; branchId: string }> {
    const session = await client.cashSession.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
      select: { id: true, cashierId: true, branchId: true },
    });
    if (!session) {
      throw cashSessionNotFound();
    }
    if (
      session.cashierId !== actor.id &&
      !actor.permissions.has(PERMISSIONS.REPORTS_CASH)
    ) {
      throw permissionDenied();
    }
    return session;
  }

  addMovement(
    actor: AuthUser,
    sessionId: string,
    dto: CashMovementDto,
    operationId: string,
    context: RequestContext,
  ): Promise<CommerceOutcome<CashMovementView>> {
    const organizationId = actor.organizationId;
    const amount = d(dto.amount);
    const key: CommerceOperationKey = {
      organizationId,
      operationId,
      kind: 'cash_movement',
      requestHash: commerceHash(
        'cash_movement',
        cashMovementPayload({
          actorId: actor.id,
          sessionId,
          type: dto.type,
          amount,
          reason: dto.reason,
        }),
      ),
    };
    return this.commerceTx.write(async (tx) => {
      const session = await this.lock(tx, organizationId, sessionId);
      const replay = await this.operations.check(tx, key);
      if (replay) {
        return {
          result: await this.movementView(tx, replay.cashMovementId!),
          replayed: true,
        };
      }
      if (session.cashier_id !== actor.id) {
        throw cashSessionNotOwner();
      }
      if (session.status !== 'open') {
        throw cashSessionClosed();
      }
      if (dto.type === 'out') {
        const expected = await expectedCashOf(tx, organizationId, session.id);
        if (amount.greaterThan(expected)) {
          throw insufficientCash(money(expected));
        }
      }
      const movement = await tx.cashMovement.create({
        data: {
          organizationId,
          cashSessionId: session.id,
          type: dto.type === 'in' ? 'deposit' : 'withdrawal',
          amount: dto.type === 'in' ? amount : amount.negated(),
          reason: dto.reason,
          createdById: actor.id,
        },
        select: { id: true },
      });
      await this.operations.insert(
        tx,
        key,
        { cashMovementId: movement.id },
        actor.id,
      );
      await this.record(
        tx,
        actor,
        context,
        'cash_movements.created',
        session.id,
        {
          cashMovementId: movement.id,
          type: dto.type,
          amount: money(amount),
          reason: dto.reason,
        },
      );
      return {
        result: await this.movementView(tx, movement.id),
        replayed: false,
      };
    });
  }

  close(
    actor: AuthUser,
    sessionId: string,
    dto: CloseCashSessionDto,
    operationId: string,
    context: RequestContext,
  ): Promise<CommerceOutcome<CashSessionView>> {
    const organizationId = actor.organizationId;
    const countedCash = d(dto.countedCash);
    const key: CommerceOperationKey = {
      organizationId,
      operationId,
      kind: 'cash_session_close',
      requestHash: commerceHash(
        'cash_session_close',
        cashSessionClosePayload({
          actorId: actor.id,
          sessionId,
          countedCash,
          notes: dto.notes ?? null,
          reason: dto.reason ?? null,
        }),
      ),
    };
    return this.commerceTx.write(async (tx) => {
      const session = await this.lock(tx, organizationId, sessionId);
      const replay = await this.operations.check(tx, key);
      if (replay) {
        return {
          result: await this.view(tx, organizationId, replay.cashSessionId!),
          replayed: true,
        };
      }
      const own = session.cashier_id === actor.id;
      if (
        !actor.permissions.has(
          own ? PERMISSIONS.CASH_CLOSE : PERMISSIONS.CASH_CLOSE_ANY,
        )
      ) {
        throw permissionDenied();
      }
      if (!own && !dto.reason) {
        throw validationFailed(
          'Indica el motivo para cerrar la caja de otro cajero',
        );
      }
      if (session.status !== 'open') {
        throw cashSessionClosed();
      }
      const expectedCash = await expectedCashOf(tx, organizationId, session.id);
      const difference = cashDifference(countedCash, expectedCash);
      await tx.cashSession.update({
        where: { id: session.id },
        data: {
          status: 'closed',
          closedAt: new Date(),
          closedById: actor.id,
          expectedCash,
          countedCash,
          difference,
          closeReason: dto.reason ?? null,
          closeNotes: dto.notes ?? null,
        },
      });
      await this.operations.insert(
        tx,
        key,
        { cashSessionId: session.id },
        actor.id,
      );
      await this.record(
        tx,
        actor,
        context,
        'cash_sessions.closed',
        session.id,
        {
          expectedCash: money(expectedCash),
          countedCash: money(countedCash),
          difference: money(difference),
          closedByOther: !own,
          reason: dto.reason ?? null,
        },
      );
      return {
        result: await this.view(tx, organizationId, session.id),
        replayed: false,
      };
    });
  }

  /** Sesión con sus cifras en vivo (§5.5); la usan la respuesta y la repetición. */
  async view(
    client: Client,
    organizationId: string,
    id: string,
  ): Promise<CashSessionView> {
    const row = await client.cashSession.findUnique({
      where: { organizationId_id: { organizationId, id } },
      include: SESSION_INCLUDE,
    });
    if (!row) {
      throw cashSessionNotFound();
    }
    const stats = await sessionStats(client, organizationId, [row.id]);
    return toSessionView(row, stats.get(row.id)!);
  }

  private async movementView(tx: Tx, id: string): Promise<CashMovementView> {
    const row = await tx.cashMovement.findUniqueOrThrow({
      where: { id },
      include: { createdBy: USER_REF },
    });
    return toMovementView(row);
  }

  /** Sesión `FOR UPDATE`; de otra organización o inexistente → 404. */
  private async lock(
    tx: Tx,
    organizationId: string,
    id: string,
  ): Promise<LockedSession> {
    const [row] = await tx.$queryRaw<LockedSession[]>`
      SELECT id, status::text AS status, cashier_id FROM cash_sessions
      WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
    if (!row) {
      throw cashSessionNotFound();
    }
    return row;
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
      commerceAuditEntry(actor, context, action, 'cash_session', id, metadata),
      tx,
    );
  }
}
