import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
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
import { maskReference } from './domain/reference.js';
import {
  commerceHash,
  refundCompletePayload,
  refundRejectPayload,
} from './domain/request-hash.js';
import type { RefundMethod, RefundsQuery } from './dto/refunds.dto.js';
import { invalidRefundState, refundNotFound } from './sales-errors.js';
import { USER_REF, iso, isoOrNull, money, toUserRef } from './sales-mappers.js';
import type {
  CommerceOutcome,
  Page,
  RefundView,
  SaleRefundView,
} from './sales.types.js';

export type RefundDecision =
  | {
      decision: 'complete';
      method: RefundMethod;
      reference?: string | null;
      notes?: string | null;
    }
  | { decision: 'reject'; reason: string };

const REFUND_INCLUDE = {
  payment: {
    select: {
      lineNumber: true,
      reference: true,
      sale: {
        select: {
          id: true,
          folio: true,
          cashSession: {
            select: {
              cashRegister: { select: { id: true, name: true } },
              warehouse: {
                select: { branch: { select: { id: true, name: true } } },
              },
            },
          },
        },
      },
    },
  },
  createdBy: USER_REF,
  completedBy: USER_REF,
  rejectedBy: USER_REF,
} as const satisfies Prisma.RefundInclude;

type RefundRow = Prisma.RefundGetPayload<{ include: typeof REFUND_INCLUDE }>;

/** Reembolso de una venta (detalle de la venta y `RefundView`). */
export function toSaleRefund(row: {
  id: string;
  paymentId: string;
  methodCode: string;
  amount: Prisma.Decimal;
  status: SaleRefundView['status'];
  completionMethod: SaleRefundView['completionMethod'];
  completionReference: string | null;
  completedAt: Date | null;
  rejectedAt: Date | null;
  rejectionReason: string | null;
  payment: { lineNumber: number };
}): SaleRefundView {
  return {
    id: row.id,
    paymentId: row.paymentId,
    paymentLine: row.payment.lineNumber,
    method: row.methodCode,
    amount: money(row.amount),
    status: row.status,
    completionMethod: row.completionMethod,
    completionReference: row.completionReference,
    completedAt: isoOrNull(row.completedAt),
    rejectedAt: isoOrNull(row.rejectedAt),
    rejectionReason: row.rejectionReason,
  };
}

function toRefundView(row: RefundRow): RefundView {
  const sale = row.payment.sale;
  return {
    ...toSaleRefund(row),
    saleId: sale.id,
    folio: sale.folio,
    reason: row.reason,
    createdAt: iso(row.createdAt),
    createdBy: toUserRef(row.createdBy),
    branch: { ...sale.cashSession.warehouse.branch },
    cashRegister: { ...sale.cashSession.cashRegister },
    paymentReference: row.payment.reference,
    completionNotes: row.completionNotes,
    completedBy: row.completedBy ? toUserRef(row.completedBy) : null,
    rejectedBy: row.rejectedBy ? toUserRef(row.rejectedBy) : null,
  };
}

/**
 * Reembolsos (docs/04-business-rules/ventas.md, "Reembolsos"): listado y la
 * decisión sobre uno pendiente (completar con la forma y la referencia de la
 * devolución, o "no procede" con motivo). No mueve la caja ni depende de que
 * la sesión siga abierta. Orden de bloqueos: venta → pago → reembolso, el de
 * la cancelación (sesión → venta → pagos) y el de verificar (venta → pago).
 */
@Injectable()
export class RefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
    private readonly operations: CommerceOperationsService,
    private readonly audit: AuditService,
  ) {}

  /** Pendientes, los más viejos primero; completados y rechazados, los más nuevos primero. */
  async list(actor: AuthUser, query: RefundsQuery): Promise<Page<RefundView>> {
    const where: Prisma.RefundWhereInput = {
      organizationId: actor.organizationId,
      status: query.status,
      ...(query.method ? { methodCode: query.method } : {}),
    };
    const createdAt = instantRange(query.from, query.to);
    if (createdAt) {
      where.createdAt = createdAt;
    }
    const order = query.status === 'pending' ? 'asc' : 'desc';
    const [rows, total] = await Promise.all([
      this.prisma.refund.findMany({
        where,
        include: REFUND_INCLUDE,
        orderBy: [{ createdAt: order }, { id: order }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.refund.count({ where }),
    ]);
    return {
      items: rows.map(toRefundView),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  }

  decide(
    actor: AuthUser,
    refundId: string,
    input: RefundDecision,
    operationId: string,
    context: RequestContext,
  ): Promise<CommerceOutcome<RefundView>> {
    const organizationId = actor.organizationId;
    const kind =
      input.decision === 'complete' ? 'refund_complete' : 'refund_reject';
    const payload =
      input.decision === 'complete'
        ? refundCompletePayload({
            actorId: actor.id,
            refundId,
            method: input.method,
            reference: input.reference,
            notes: input.notes,
          })
        : refundRejectPayload({
            actorId: actor.id,
            refundId,
            reason: input.reason,
          });
    const key: CommerceOperationKey = {
      organizationId,
      operationId,
      kind,
      requestHash: commerceHash(kind, payload),
    };
    return this.commerceTx.write(async (tx) => {
      // 1. El reembolso, sin bloqueo (404 si es de otra organización).
      const found = await tx.refund.findUnique({
        where: { organizationId_id: { organizationId, id: refundId } },
        select: { id: true, saleId: true, paymentId: true },
      });
      if (!found) {
        throw refundNotFound();
      }
      // 2. Venta, pago y reembolso FOR UPDATE.
      await tx.$queryRaw`
        SELECT id FROM sales
        WHERE organization_id = ${organizationId}::uuid AND id = ${found.saleId}::uuid
        FOR UPDATE`;
      await tx.$queryRaw`
        SELECT id FROM payments
        WHERE organization_id = ${organizationId}::uuid AND id = ${found.paymentId}::uuid
        FOR UPDATE`;
      const [refund] = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status::text AS status FROM refunds
        WHERE organization_id = ${organizationId}::uuid AND id = ${found.id}::uuid
        FOR UPDATE`;
      // 3. Clave.
      const replay = await this.operations.check(tx, key);
      if (replay) {
        return {
          result: await this.view(tx, replay.refundId!),
          replayed: true,
        };
      }
      // 4. Estado.
      if (refund.status !== 'pending') {
        throw invalidRefundState(refund.status);
      }
      // 5. Cambios, evento, clave y auditoría.
      const now = new Date();
      const updated = await tx.refund.update({
        where: { id: refund.id },
        data:
          input.decision === 'complete'
            ? {
                status: 'completed',
                completedAt: now,
                completedById: actor.id,
                completionMethod: input.method,
                completionReference: input.reference ?? null,
                completionNotes: input.notes ?? null,
              }
            : {
                status: 'rejected',
                rejectedAt: now,
                rejectedById: actor.id,
                rejectionReason: input.reason,
              },
        select: {
          amount: true,
          methodCode: true,
          payment: { select: { sale: { select: { id: true, folio: true } } } },
        },
      });
      const paymentStatus =
        input.decision === 'complete' ? 'refunded' : 'refund_rejected';
      await tx.payment.update({
        where: { id: found.paymentId },
        data: { status: paymentStatus, statusChangedAt: now },
      });
      await tx.paymentTransaction.create({
        data: {
          organizationId,
          paymentId: found.paymentId,
          type: paymentStatus,
          statusAfter: paymentStatus,
          amount: updated.amount,
          reason: input.decision === 'reject' ? input.reason : null,
          createdById: actor.id,
        },
      });
      await this.operations.insert(tx, key, { refundId: refund.id }, actor.id);
      await this.audit.record(
        commerceAuditEntry(
          actor,
          context,
          input.decision === 'complete'
            ? 'refunds.completed'
            : 'refunds.rejected',
          'refund',
          refund.id,
          {
            saleId: updated.payment.sale.id,
            folio: updated.payment.sale.folio,
            amount: money(updated.amount),
            paymentMethod: updated.methodCode,
            ...(input.decision === 'complete'
              ? {
                  method: input.method,
                  reference: input.reference
                    ? maskReference(input.reference)
                    : null,
                }
              : { reason: input.reason }),
          },
        ),
        tx,
      );
      return { result: await this.view(tx, refund.id), replayed: false };
    });
  }

  private async view(tx: Tx, id: string): Promise<RefundView> {
    return toRefundView(
      await tx.refund.findUniqueOrThrow({
        where: { id },
        include: REFUND_INCLUDE,
      }),
    );
  }
}
