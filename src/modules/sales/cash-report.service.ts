import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { AuthUser } from '../auth/auth-user.js';
import { TAX_PROFILES } from '../catalog/domain/tax.js';
import { CashSessionsService } from './cash-sessions.service.js';
import { CommerceTx } from './commerce-tx.js';
import { USER_REF, money, toMovementView } from './sales-mappers.js';
import { ticketBlock } from './sales-queries.js';
import type { AmountCount, CashReport } from './sales.types.js';

type Decimal = Prisma.Decimal;

const decimal = (value: Decimal | string | number | null) =>
  new Prisma.Decimal(value ?? 0);

const DEFAULT_METHODS = [
  { code: 'cash', name: 'Efectivo' },
  { code: 'card', name: 'Tarjeta' },
  { code: 'transfer', name: 'Transferencia' },
];

/** Corte de caja (design §8.4): todas las cifras de una sola instantánea. */
@Injectable()
export class CashReportService {
  constructor(
    private readonly commerceTx: CommerceTx,
    private readonly sessions: CashSessionsService,
  ) {}

  report(actor: AuthUser, sessionId: string): Promise<CashReport> {
    const organizationId = actor.organizationId;
    return this.commerceTx.snapshot(async (tx) => {
      const found = await this.sessions.findReadable(tx, actor, sessionId);
      const session = await this.sessions.view(tx, organizationId, found.id);
      const org = Prisma.sql`${organizationId}::uuid`;
      const sid = Prisma.sql`${found.id}::uuid`;

      const [sales] = await tx.$queryRaw<
        {
          completed_count: number;
          completed_total: Decimal | null;
          cancelled_count: number;
          cancelled_total: Decimal | null;
          discount_total: Decimal | null;
        }[]
      >`
        SELECT count(*) FILTER (WHERE status = 'completed')::int AS completed_count,
               sum(total) FILTER (WHERE status = 'completed') AS completed_total,
               count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count,
               sum(total) FILTER (WHERE status = 'cancelled') AS cancelled_total,
               sum(discount_total) FILTER (WHERE status = 'completed') AS discount_total
        FROM sales WHERE organization_id = ${org} AND cash_session_id = ${sid}`;

      const paymentRows = await tx.$queryRaw<
        {
          method: string;
          sale_status: string;
          status: string;
          count: number;
          amount: Decimal;
          tendered: Decimal;
          change: Decimal;
        }[]
      >`
        SELECT p.method_code::text AS method, s.status::text AS sale_status,
               p.status::text AS status, count(*)::int AS count, sum(p.amount) AS amount,
               sum(p.tendered) AS tendered, sum(p.change_amount) AS change
        FROM payments p
        JOIN sales s ON s.organization_id = p.organization_id AND s.id = p.sale_id
        WHERE p.organization_id = ${org} AND s.cash_session_id = ${sid}
        GROUP BY 1, 2, 3`;

      const methods = await tx.paymentMethod.findMany({
        where: { organizationId },
        select: { code: true, name: true },
        orderBy: { sortOrder: 'asc' },
      });

      const taxRows = await tx.$queryRaw<
        {
          tax_profile: string;
          tax_rate: Decimal;
          base: Decimal;
          tax: Decimal;
        }[]
      >`
        SELECT d.tax_profile::text AS tax_profile, d.tax_rate,
               sum(d.base_amount) AS base, sum(d.tax_amount) AS tax
        FROM sale_tax_details d
        JOIN sales s ON s.organization_id = d.organization_id AND s.id = d.sale_id
        WHERE d.organization_id = ${org} AND s.cash_session_id = ${sid}
          AND s.status = 'completed'
        GROUP BY 1, 2`;

      const [cash] = await tx.$queryRaw<
        {
          sales: Decimal | null;
          refunds: Decimal | null;
          deposits: Decimal | null;
          withdrawals: Decimal | null;
        }[]
      >`
        SELECT sum(amount) FILTER (WHERE type = 'sale') AS sales,
               sum(-amount) FILTER (WHERE type = 'sale_cancellation') AS refunds,
               sum(amount) FILTER (WHERE type = 'deposit') AS deposits,
               sum(-amount) FILTER (WHERE type = 'withdrawal') AS withdrawals
        FROM cash_movements WHERE organization_id = ${org} AND cash_session_id = ${sid}`;

      const movements = await tx.cashMovement.findMany({
        where: {
          organizationId,
          cashSessionId: found.id,
          type: { in: ['deposit', 'withdrawal'] },
        },
        include: { createdBy: USER_REF },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

      const ticket = await ticketBlock(tx, organizationId, found.branchId);

      const sum = (
        rows: typeof paymentRows,
        keep: (row: (typeof paymentRows)[number]) => boolean,
        field: 'amount' | 'tendered' | 'change' = 'amount',
      ): AmountCount & { total: Decimal } => {
        const matching = rows.filter(keep);
        const total = matching.reduce(
          (acc, row) => acc.plus(decimal(row[field])),
          decimal(0),
        );
        return {
          count: matching.reduce((acc, row) => acc + Number(row.count), 0),
          amount: money(total),
          total,
        };
      };
      const amountCount = (value: AmountCount & { total: Decimal }) => ({
        count: value.count,
        amount: value.amount,
      });
      const completed = (row: (typeof paymentRows)[number]) =>
        row.sale_status === 'completed';
      const cancelled = (row: (typeof paymentRows)[number]) =>
        row.sale_status === 'cancelled';
      const cashPayments = (row: (typeof paymentRows)[number]) =>
        row.method === 'cash';

      const isOpen = session.status === 'open';
      return {
        session,
        preliminary: isOpen,
        ticket,
        sales: {
          completedCount: Number(sales.completed_count),
          completedTotal: money(decimal(sales.completed_total)),
          cancelledCount: Number(sales.cancelled_count),
          cancelledTotal: money(decimal(sales.cancelled_total)),
          discountTotal: money(decimal(sales.discount_total)),
        },
        payments: (methods.length > 0 ? methods : DEFAULT_METHODS).map(
          (method) => ({
            method: method.code,
            name: method.name,
            ...amountCount(
              sum(
                paymentRows,
                (row) =>
                  completed(row) &&
                  row.method === method.code &&
                  row.status !== 'rejected',
              ),
            ),
          }),
        ),
        transfers: {
          pending: amountCount(
            sum(
              paymentRows,
              (row) =>
                completed(row) &&
                row.method === 'transfer' &&
                row.status === 'pending_verification',
            ),
          ),
          verified: amountCount(
            sum(
              paymentRows,
              (row) =>
                completed(row) &&
                row.method === 'transfer' &&
                row.status === 'verified',
            ),
          ),
          rejected: amountCount(
            sum(
              paymentRows,
              (row) =>
                completed(row) &&
                row.method === 'transfer' &&
                row.status === 'rejected',
            ),
          ),
        },
        voided: {
          cards: amountCount(
            sum(
              paymentRows,
              (row) =>
                cancelled(row) &&
                row.method === 'card' &&
                row.status === 'voided',
            ),
          ),
          // Todos los estados de una transferencia de venta cancelada: decidir
          // el reembolso (refunded / refund_rejected) no cambia el corte.
          transfers: amountCount(
            sum(
              paymentRows,
              (row) =>
                cancelled(row) &&
                row.method === 'transfer' &&
                (row.status === 'cancelled' ||
                  row.status === 'refund_pending' ||
                  row.status === 'refunded' ||
                  row.status === 'refund_rejected'),
            ),
          ),
        },
        taxDetails: TAX_PROFILES.flatMap((profile) =>
          taxRows
            .filter((row) => row.tax_profile === profile)
            .map((row) => ({
              taxProfile: row.tax_profile,
              taxRate: decimal(row.tax_rate).toFixed(2),
              baseAmount: money(decimal(row.base)),
              taxAmount: money(decimal(row.tax)),
            })),
        ),
        cash: {
          openingFloat: session.openingFloat,
          cashReceived: sum(paymentRows, cashPayments, 'tendered').amount,
          changeGiven: sum(paymentRows, cashPayments, 'change').amount,
          cashSales: money(decimal(cash.sales)),
          cashRefunds: money(decimal(cash.refunds)),
          deposits: money(decimal(cash.deposits)),
          withdrawals: money(decimal(cash.withdrawals)),
          expectedCash: session.expectedCash,
        },
        movements: movements.map((row) => {
          const { cashSessionId: _omit, ...view } = toMovementView(row);
          return view;
        }),
        countedCash: isOpen ? null : session.countedCash,
        difference: isOpen ? null : session.difference,
      };
    });
  }
}
