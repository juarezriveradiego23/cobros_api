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
import { commerceHash, paymentDecisionPayload } from './domain/request-hash.js';
import type { PendingTransfersQuery } from './dto/payments.dto.js';
import { invalidPaymentState, paymentNotFound } from './sales-errors.js';
import { USER_REF, iso, money, toUserRef } from './sales-mappers.js';
import type {
  CommerceOutcome,
  Page,
  PaymentView,
  PendingTransferRow,
} from './sales.types.js';

export type PaymentDecision = 'verify' | 'reject';

/**
 * Transferencias por verificar, verificar y rechazar (design §6.3). No
 * depende de que la sesión siga abierta. Orden de bloqueos: la venta y
 * después el pago (el mismo que la cancelación).
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
    private readonly operations: CommerceOperationsService,
    private readonly audit: AuditService,
  ) {}

  /** Transferencias `pending_verification`, las más viejas primero. */
  async pendingTransfers(
    actor: AuthUser,
    query: PendingTransfersQuery,
  ): Promise<Page<PendingTransferRow>> {
    const where: Prisma.PaymentWhereInput = {
      organizationId: actor.organizationId,
      methodCode: 'transfer',
      status: 'pending_verification',
      ...(query.branchId || query.cashRegisterId
        ? {
            sale: {
              ...(query.branchId ? { branchId: query.branchId } : {}),
              ...(query.cashRegisterId
                ? { cashRegisterId: query.cashRegisterId }
                : {}),
            },
          }
        : {}),
    };
    const createdAt = instantRange(query.from, query.to);
    if (createdAt) {
      where.createdAt = createdAt;
    }
    const rows = await this.prisma.payment.findMany({
      where,
      include: {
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
                cashier: USER_REF,
              },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    const total = await this.prisma.payment.count({ where });
    return {
      items: rows.map((row) => ({
        id: row.id,
        saleId: row.sale.id,
        folio: row.sale.folio,
        createdAt: iso(row.createdAt),
        branch: { ...row.sale.cashSession.warehouse.branch },
        cashRegister: { ...row.sale.cashSession.cashRegister },
        cashier: toUserRef(row.sale.cashSession.cashier),
        amount: money(row.amount),
        reference: row.reference,
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  }

  decide(
    actor: AuthUser,
    paymentId: string,
    decision: PaymentDecision,
    reason: string | null,
    operationId: string,
    context: RequestContext,
  ): Promise<CommerceOutcome<PaymentView>> {
    const organizationId = actor.organizationId;
    const kind = decision === 'verify' ? 'payment_verify' : 'payment_reject';
    const key: CommerceOperationKey = {
      organizationId,
      operationId,
      kind,
      requestHash: commerceHash(
        kind,
        paymentDecisionPayload({ actorId: actor.id, paymentId, reason }),
      ),
    };
    return this.commerceTx.write(async (tx) => {
      // 1. El pago, sin bloqueo (404 si es de otra organización).
      const found = await tx.payment.findUnique({
        where: { organizationId_id: { organizationId, id: paymentId } },
        select: { id: true, saleId: true },
      });
      if (!found) {
        throw paymentNotFound();
      }
      // 2. Venta y pago FOR UPDATE.
      await tx.$queryRaw`
        SELECT id FROM sales
        WHERE organization_id = ${organizationId}::uuid AND id = ${found.saleId}::uuid
        FOR UPDATE`;
      const [payment] = await tx.$queryRaw<
        { id: string; method_code: string; status: string }[]
      >`
        SELECT id, method_code::text AS method_code, status::text AS status FROM payments
        WHERE organization_id = ${organizationId}::uuid AND id = ${found.id}::uuid
        FOR UPDATE`;
      // 3. Clave.
      const replay = await this.operations.check(tx, key);
      if (replay) {
        return {
          result: await this.view(tx, replay.paymentId!),
          replayed: true,
        };
      }
      // 4. Estado.
      if (
        payment.method_code !== 'transfer' ||
        payment.status !== 'pending_verification'
      ) {
        throw invalidPaymentState(payment.status);
      }
      // 5. Cambio, evento, clave y auditoría.
      const status = decision === 'verify' ? 'verified' : 'rejected';
      const updated = await tx.payment.update({
        where: { id: payment.id },
        data: { status, statusChangedAt: new Date() },
        select: {
          amount: true,
          reference: true,
          sale: { select: { id: true, folio: true } },
        },
      });
      await tx.paymentTransaction.create({
        data: {
          organizationId,
          paymentId: payment.id,
          type: status,
          statusAfter: status,
          amount: updated.amount,
          reason,
          createdById: actor.id,
        },
      });
      await this.operations.insert(
        tx,
        key,
        { paymentId: payment.id },
        actor.id,
      );
      await this.audit.record(
        commerceAuditEntry(
          actor,
          context,
          decision === 'verify' ? 'payments.verified' : 'payments.rejected',
          'payment',
          payment.id,
          {
            saleId: updated.sale.id,
            folio: updated.sale.folio,
            amount: money(updated.amount),
            reference: updated.reference
              ? maskReference(updated.reference)
              : null,
            reason,
          },
        ),
        tx,
      );
      return { result: await this.view(tx, payment.id), replayed: false };
    });
  }

  private async view(tx: Tx, id: string): Promise<PaymentView> {
    const row = await tx.payment.findUniqueOrThrow({
      where: { id },
      include: {
        method: { select: { name: true } },
        sale: { select: { folio: true } },
      },
    });
    return {
      id: row.id,
      saleId: row.saleId,
      folio: row.sale.folio,
      line: row.lineNumber,
      method: row.methodCode,
      methodName: row.method.name,
      amount: money(row.amount),
      tendered: money(row.tendered),
      changeAmount: money(row.changeAmount),
      reference: row.reference,
      status: row.status,
      statusChangedAt: iso(row.statusChangedAt),
    };
  }
}
