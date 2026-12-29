import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SupervisorAuthService } from '../auth/supervisor-auth.service.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { InventoryLedgerService } from '../inventory/inventory-ledger.service.js';
import {
  CommerceOperationsService,
  type CommerceOperationKey,
} from './commerce-operations.service.js';
import {
  CommerceTx,
  SALE_COMMAND_TIMEOUT,
  commerceAuditEntry,
  type RequestContext,
} from './commerce-tx.js';
import { commerceHash, saleCancelPayload } from './domain/request-hash.js';
import type { CancelSaleDto } from './dto/sales.dto.js';
import {
  cancelAuthorizationRequired,
  cashSessionClosed,
  saleAlreadyCancelled,
  saleNotFound,
} from './sales-errors.js';
import { money } from './sales-mappers.js';
import { SalesService } from './sales.service.js';
import type { CommerceOutcome, SaleDetail, UserRef } from './sales.types.js';

type Decimal = Prisma.Decimal;

interface LockedPayment {
  id: string;
  method_code: 'cash' | 'card' | 'transfer';
  amount: Decimal;
  status: string;
}

/**
 * Cancelación de una venta (design §6.2, §9.2): restaura existencias con
 * `sale_cancellation` al costo de la salida original, devuelve el efectivo
 * (movimiento negativo y reembolso), anula tarjetas y cancela o marca para
 * reembolso las transferencias. El folio no se libera.
 */
@Injectable()
export class SaleCancellationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
    private readonly operations: CommerceOperationsService,
    private readonly ledger: InventoryLedgerService,
    private readonly supervisors: SupervisorAuthService,
    private readonly sales: SalesService,
    private readonly audit: AuditService,
  ) {}

  async cancel(
    actor: AuthUser,
    id: string,
    dto: CancelSaleDto,
    operationId: string,
    context: RequestContext,
  ): Promise<CommerceOutcome<SaleDetail>> {
    const organizationId = actor.organizationId;
    // Fuera de la transacción. 1. Venta visible.
    const visible = await this.prisma.sale.findUnique({
      where: { organizationId_id: { organizationId, id } },
      select: { id: true, cashierId: true, cashSessionId: true },
    });
    if (!visible || !this.sales.canSee(actor, visible.cashierId)) {
      throw saleNotFound();
    }
    // 2. Comprobación previa de idempotencia.
    const key: CommerceOperationKey = {
      organizationId,
      operationId,
      kind: 'sale_cancel',
      requestHash: commerceHash(
        'sale_cancel',
        saleCancelPayload({
          actorId: actor.id,
          saleId: visible.id,
          reason: dto.reason,
        }),
      ),
    };
    const previous = await this.operations.check(this.prisma, key);
    if (previous) {
      return {
        result: await this.sales.detail(this.prisma, actor, previous.saleId!),
        replayed: true,
      };
    }
    // 3. Autorización: el permiso propio o un supervisor con `sales.cancel`.
    let authorizer: UserRef;
    if (actor.permissions.has(PERMISSIONS.SALES_CANCEL)) {
      authorizer = { id: actor.id, username: actor.username };
    } else if (dto.supervisor) {
      authorizer = await this.supervisors.verify({
        organizationId,
        operator: actor,
        username: dto.supervisor.username,
        pin: dto.supervisor.pin,
        permission: PERMISSIONS.SALES_CANCEL,
        context,
      });
    } else {
      throw cancelAuthorizationRequired();
    }

    return this.commerceTx.write(
      async (tx) => {
        // 1. Sesión de la venta y la venta FOR UPDATE.
        const [session] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status::text AS status FROM cash_sessions
          WHERE organization_id = ${organizationId}::uuid AND id = ${visible.cashSessionId}::uuid
          FOR UPDATE`;
        const [sale] = await tx.$queryRaw<
          {
            id: string;
            status: string;
            folio: string;
            total: Decimal;
            warehouse_id: string;
            cash_session_id: string;
          }[]
        >`
          SELECT id, status::text AS status, folio, total, warehouse_id, cash_session_id FROM sales
          WHERE organization_id = ${organizationId}::uuid AND id = ${visible.id}::uuid
          FOR UPDATE`;
        // 2. Clave.
        const replay = await this.operations.check(tx, key);
        if (replay) {
          return {
            result: await this.sales.detail(tx, actor, replay.saleId!),
            replayed: true,
          };
        }
        // 3. Estado.
        if (session.status !== 'open') {
          throw cashSessionClosed();
        }
        if (sale.status === 'cancelled') {
          throw saleAlreadyCancelled();
        }
        // 4. Pagos FOR UPDATE.
        const payments = (
          await tx.$queryRaw<LockedPayment[]>`
            SELECT id, method_code::text AS method_code, amount, status::text AS status
            FROM payments
            WHERE organization_id = ${organizationId}::uuid AND sale_id = ${sale.id}::uuid
            ORDER BY id FOR UPDATE`
        ).map((p) => ({ ...p, amount: new Prisma.Decimal(p.amount) }));
        // 5. Existencias de vuelta, al costo de la salida original.
        const items = await tx.saleItem.findMany({
          where: { organizationId, saleId: sale.id },
          select: {
            lineNumber: true,
            variantId: true,
            quantity: true,
            unitCost: true,
          },
          orderBy: { lineNumber: 'asc' },
        });
        await this.ledger.record(tx, {
          organizationId,
          actorId: actor.id,
          source: { saleId: sale.id },
          lines: items.map((item) => ({
            direction: 'inbound',
            type: 'sale_cancellation',
            variantId: item.variantId,
            warehouseId: sale.warehouse_id,
            quantity: item.quantity,
            unitCost: item.unitCost ?? null,
            line: item.lineNumber,
          })),
        });
        // 6 y 7. Efectivo, tarjetas y transferencias.
        const now = new Date();
        const reason = dto.reason;
        const cashMovement = await tx.cashMovement.findFirst({
          where: { organizationId, saleId: sale.id, type: 'sale' },
          select: { amount: true },
        });
        let cashRefunded = new Prisma.Decimal(0);
        let voidedCards = 0;
        let refundPendingTransfers = 0;
        const transition = async (
          payment: LockedPayment,
          status: 'refunded' | 'voided' | 'cancelled' | 'refund_pending',
          type: 'refunded' | 'voided' | 'cancelled' | 'refund_requested',
        ) => {
          await tx.payment.update({
            where: { id: payment.id },
            data: { status, statusChangedAt: now },
          });
          await tx.paymentTransaction.create({
            data: {
              organizationId,
              paymentId: payment.id,
              type,
              statusAfter: status,
              amount: payment.amount,
              reason,
              createdById: actor.id,
            },
          });
        };
        for (const payment of payments) {
          if (payment.method_code === 'cash') {
            const applied = cashMovement?.amount ?? payment.amount;
            await tx.cashMovement.create({
              data: {
                organizationId,
                cashSessionId: sale.cash_session_id,
                type: 'sale_cancellation',
                amount: applied.negated(),
                saleId: sale.id,
                createdById: actor.id,
              },
            });
            await tx.refund.create({
              data: {
                organizationId,
                saleId: sale.id,
                paymentId: payment.id,
                methodCode: 'cash',
                amount: applied,
                status: 'completed',
                reason,
                createdById: actor.id,
                completedAt: now,
                completedById: actor.id,
              },
            });
            await transition(payment, 'refunded', 'refunded');
            cashRefunded = applied;
          } else if (
            payment.method_code === 'card' &&
            payment.status === 'completed'
          ) {
            await transition(payment, 'voided', 'voided');
            voidedCards += 1;
          } else if (payment.method_code === 'transfer') {
            if (payment.status === 'pending_verification') {
              await transition(payment, 'cancelled', 'cancelled');
            } else if (payment.status === 'verified') {
              await tx.refund.create({
                data: {
                  organizationId,
                  saleId: sale.id,
                  paymentId: payment.id,
                  methodCode: 'transfer',
                  amount: payment.amount,
                  status: 'pending',
                  reason,
                  createdById: actor.id,
                },
              });
              await transition(payment, 'refund_pending', 'refund_requested');
              refundPendingTransfers += 1;
            }
          }
        }
        // 8. Venta cancelada.
        await tx.sale.update({
          where: { id: sale.id },
          data: {
            status: 'cancelled',
            cancelledAt: now,
            cancelledById: actor.id,
            cancelAuthorizedById: authorizer.id,
            cancelReason: reason,
          },
        });
        // 9. Clave y auditoría.
        await this.operations.insert(tx, key, { saleId: sale.id }, actor.id);
        await this.audit.record(
          commerceAuditEntry(
            actor,
            context,
            'sales.cancelled',
            'sale',
            sale.id,
            {
              folio: sale.folio,
              reason,
              total: money(new Prisma.Decimal(sale.total)),
              operatorId: actor.id,
              authorizedById: authorizer.id,
              viaSupervisor: authorizer.id !== actor.id,
              cashRefunded: money(cashRefunded),
              voidedCards,
              refundPendingTransfers,
            },
          ),
          tx,
        );
        // 10. Respuesta.
        return {
          result: await this.sales.detail(tx, actor, sale.id),
          replayed: false,
        };
      },
      { timeout: SALE_COMMAND_TIMEOUT },
    );
  }
}
