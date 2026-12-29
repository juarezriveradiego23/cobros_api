import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { escapeLike } from '../../common/escape-like.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SupervisorAuthService } from '../auth/supervisor-auth.service.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { TAX_PROFILES } from '../catalog/domain/tax.js';
import { SequencesService } from '../catalog/sequences.service.js';
import { resolvedUnitCost } from '../inventory/domain/costing.js';
import { formatQuantity } from '../inventory/domain/quantity.js';
import { instantRange } from '../inventory/dto/stock.dto.js';
import {
  InventoryLedgerService,
  stockKey,
} from '../inventory/inventory-ledger.service.js';
import { formatCost, showCosts } from '../inventory/inventory-mappers.js';
import {
  CommerceOperationsService,
  type CommerceOperationKey,
} from './commerce-operations.service.js';
import {
  CommerceTx,
  SALE_COMMAND_TIMEOUT,
  commerceAuditEntry,
  type RequestContext,
  type Tx,
} from './commerce-tx.js';
import {
  applyPayments,
  validatePaymentShape,
  type PaymentInput,
} from './domain/payment-rules.js';
import { maskReference } from './domain/reference.js';
import { commerceHash, saleConfirmPayload } from './domain/request-hash.js';
import { formatSaleFolio, saleSequenceCode } from './domain/sale-folio.js';
import type { ConfirmSaleDto, SalesQuery } from './dto/sales.dto.js';
import { priceSale } from './pos.service.js';
import {
  cardDataNotAllowed,
  cashNotNeeded,
  cashSessionClosed,
  cashSessionRequired,
  discountAuthorizationRequired,
  insufficientPayment,
  insufficientStock,
  nonCashOverpayment,
  saleNotFound,
  totalMismatch,
} from './sales-errors.js';
import {
  CASHIER_SELECT,
  NAMED_REF,
  USER_REF,
  iso,
  isoOrNull,
  money,
  toCashierRef,
  toNamedRef,
  toUserRef,
} from './sales-mappers.js';
import { toSaleRefund } from './refunds.service.js';
import { ticketBlock } from './sales-queries.js';
import type {
  CommerceOutcome,
  DiscountView,
  Page,
  SaleDetail,
  SaleFlags,
  SaleLineCostStatus,
  SaleListRow,
  UserRef,
} from './sales.types.js';

type Decimal = Prisma.Decimal;

/** Lo que `detail` lee: el cliente raíz o una transacción. */
type DetailClient = Pick<Tx, 'sale' | '$queryRaw'>;

export const SALE_DETAIL_INCLUDE = {
  cashSession: {
    select: {
      id: true,
      status: true,
      cashRegister: NAMED_REF,
      warehouse: {
        select: { id: true, code: true, name: true, branch: NAMED_REF },
      },
      cashier: CASHIER_SELECT,
    },
  },
  items: { orderBy: { lineNumber: 'asc' }, include: { discounts: true } },
  discounts: { where: { scope: 'sale' } },
  taxDetails: true,
  payments: {
    orderBy: { lineNumber: 'asc' },
    include: {
      method: { select: { name: true } },
      refunds: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
  },
  discountAuthorizedBy: USER_REF,
  cancelledBy: USER_REF,
  cancelAuthorizedBy: USER_REF,
  inventoryMovements: {
    where: { type: 'sale' },
    select: {
      variantId: true,
      onHandAfter: true,
      costSources: { select: { quantity: true, unitCost: true } },
    },
  },
} as const satisfies Prisma.SaleInclude;

type SaleDetailRow = Prisma.SaleGetPayload<{
  include: typeof SALE_DETAIL_INCLUDE;
}>;

const d = (value: string) => new Prisma.Decimal(value);
const zero = () => new Prisma.Decimal(0);

/** Banderas de una venta a partir de sus pagos (§5.5). */
export function saleFlags(
  payments: readonly { methodCode: string; status: string }[],
): SaleFlags {
  return {
    hasRejectedPayment: payments.some((p) => p.status === 'rejected'),
    hasPendingTransfer: payments.some(
      (p) => p.methodCode === 'transfer' && p.status === 'pending_verification',
    ),
    hasPendingRefund: payments.some((p) => p.status === 'refund_pending'),
  };
}

const discountView = (
  row:
    { type: 'percent' | 'amount'; value: Decimal; amount: Decimal } | undefined,
): DiscountView | null =>
  row
    ? { type: row.type, value: money(row.value), amount: money(row.amount) }
    : null;

/**
 * Costo efectivo de una partida (inventario.md, "Costo de lo vendido sin
 * existencia"): el de la salida; si salió sin costo, el resuelto cuando las
 * entradas cubrieron toda la cantidad; si no, `null` (nunca 0). Una venta
 * cancelada que salió sin costo ya no está pendiente: `cancelled` (como en el
 * kardex).
 */
export function lineCost(
  unitCost: Decimal | null,
  quantity: Decimal,
  sources: readonly { quantity: Decimal; unitCost: Decimal }[],
  saleCancelled = false,
): { unitCost: Decimal | null; costStatus: SaleLineCostStatus } {
  if (unitCost !== null) {
    return { unitCost, costStatus: 'costed' };
  }
  if (saleCancelled) {
    return { unitCost: null, costStatus: 'cancelled' };
  }
  const resolved = sources.reduce<Decimal>(
    (sum, s) => sum.plus(s.quantity),
    zero(),
  );
  if (resolved.isZero()) {
    return { unitCost: null, costStatus: 'pending' };
  }
  if (resolved.lessThan(quantity)) {
    return { unitCost: null, costStatus: 'partial' };
  }
  return { unitCost: resolvedUnitCost(sources), costStatus: 'resolved' };
}

function toSaleDetail(
  row: SaleDetailRow,
  ticket: SaleDetail['ticket'],
  withCosts: boolean,
): SaleDetail {
  const session = row.cashSession;
  const onHandAfter = new Map(
    row.inventoryMovements.map((m) => [m.variantId, m.onHandAfter]),
  );
  const costSources = new Map(
    row.inventoryMovements.map((m) => [m.variantId, m.costSources]),
  );
  const cashPayment = row.payments.find((p) => p.methodCode === 'cash');
  const balanceDue = row.payments
    .filter((p) => p.status === 'rejected')
    .reduce((acc, p) => acc.plus(p.amount), zero());
  const profileOrder = (profile: string) =>
    TAX_PROFILES.indexOf(profile as (typeof TAX_PROFILES)[number]);
  return {
    id: row.id,
    folio: row.folio,
    status: row.status,
    origin: row.origin,
    createdAt: iso(row.createdAt),
    clientCreatedAt: isoOrNull(row.clientCreatedAt),
    deviceId: row.deviceId,
    branch: toNamedRef(session.warehouse.branch),
    cashRegister: toNamedRef(session.cashRegister),
    cashSession: { id: session.id, isOpen: session.status === 'open' },
    warehouse: toNamedRef(session.warehouse),
    cashier: toCashierRef(session.cashier),
    customer: null,
    lines: row.items.map((item) => {
      const after = onHandAfter.get(item.variantId);
      const cost = withCosts
        ? lineCost(
            item.unitCost,
            item.quantity,
            costSources.get(item.variantId) ?? [],
            row.status === 'cancelled',
          )
        : null;
      return {
        line: item.lineNumber,
        variantId: item.variantId,
        sku: item.sku,
        productName: item.productName,
        variantName: item.variantName,
        unit: {
          code: item.unitCode,
          symbol: item.unitSymbol,
          precision: item.unitPrecision,
        },
        quantity: formatQuantity(item.quantity, item.unitPrecision),
        unitPrice: money(item.unitPrice),
        taxProfile: item.taxProfile,
        taxRate: item.taxRate.toFixed(2),
        grossAmount: money(item.grossAmount),
        lineDiscount: discountView(item.discounts[0]),
        globalDiscountAmount: money(item.globalDiscountAmount),
        totalAmount: money(item.totalAmount),
        baseAmount: money(item.baseAmount),
        taxAmount: money(item.taxAmount),
        stockWarning: after !== undefined && after.lessThan(0),
        ...(cost
          ? { unitCost: formatCost(cost.unitCost), costStatus: cost.costStatus }
          : {}),
      };
    }),
    globalDiscount: discountView(row.discounts[0]),
    subtotal: money(row.subtotal),
    discountTotal: money(row.discountTotal),
    taxTotal: money(row.taxTotal),
    total: money(row.total),
    cashReceived: money(cashPayment ? cashPayment.tendered : zero()),
    changeAmount: money(row.changeAmount),
    taxDetails: [...row.taxDetails]
      .sort((a, b) => profileOrder(a.taxProfile) - profileOrder(b.taxProfile))
      .map((t) => ({
        taxProfile: t.taxProfile,
        taxRate: t.taxRate.toFixed(2),
        baseAmount: money(t.baseAmount),
        taxAmount: money(t.taxAmount),
      })),
    payments: row.payments.map((p) => ({
      id: p.id,
      line: p.lineNumber,
      method: p.methodCode,
      methodName: p.method.name,
      amount: money(p.amount),
      tendered: money(p.tendered),
      changeAmount: money(p.changeAmount),
      reference: p.reference,
      status: p.status,
      statusChangedAt: iso(p.statusChangedAt),
    })),
    refunds: row.payments.flatMap((p) =>
      p.refunds.map((r) =>
        toSaleRefund({ ...r, payment: { lineNumber: p.lineNumber } }),
      ),
    ),
    balanceDue: money(balanceDue),
    flags: saleFlags(row.payments),
    discountAuthorization: row.discountAuthorizedBy
      ? {
          authorizedBy: toUserRef(row.discountAuthorizedBy),
          maxDiscountPercent: row.maxDiscountPercent.toFixed(2),
          limitPercent: row.discountLimitPercent.toFixed(2),
        }
      : null,
    cancellation:
      row.cancelledAt && row.cancelledBy && row.cancelAuthorizedBy
        ? {
            cancelledAt: iso(row.cancelledAt),
            cancelledBy: toUserRef(row.cancelledBy),
            authorizedBy: toUserRef(row.cancelAuthorizedBy),
            reason: row.cancelReason ?? '',
          }
        : null,
    ticket,
  };
}

/** Pagos de la petición como los recibe el dominio. */
export function paymentInputs(dto: ConfirmSaleDto): PaymentInput[] {
  return dto.payments.map((p) => ({
    method: p.method,
    amount: d(p.amount),
    reference: p.reference ?? null,
  }));
}

/**
 * Venta: confirmar (design §6.1), listar (§5.4.1) y detalle (§5.5). El
 * detalle es el mismo para la respuesta de confirmar, la repetición, la
 * cancelación y `GET /sales/:id`.
 */
@Injectable()
export class SalesService {
  private readonly logger = new Logger(SalesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
    private readonly operations: CommerceOperationsService,
    private readonly ledger: InventoryLedgerService,
    private readonly sequences: SequencesService,
    private readonly supervisors: SupervisorAuthService,
    private readonly audit: AuditService,
  ) {}

  async confirm(
    actor: AuthUser,
    dto: ConfirmSaleDto,
    operationId: string,
    context: RequestContext,
  ): Promise<CommerceOutcome<SaleDetail>> {
    const organizationId = actor.organizationId;
    // Fuera de la transacción. 1. Forma de los pagos.
    const payments = paymentInputs(dto);
    const shape = validatePaymentShape(payments);
    if (shape) {
      throw shape.problem === 'card_data_not_allowed'
        ? cardDataNotAllowed(shape.paymentLine)
        : new BadRequestException({
            message: [shape.message],
            errorCode: 'validation_failed',
            ...(shape.paymentLine === undefined
              ? {}
              : { paymentLine: shape.paymentLine }),
          });
    }
    const expectedTotal = d(dto.expectedTotal);
    const key: CommerceOperationKey = {
      organizationId,
      operationId,
      kind: 'sale_confirm',
      requestHash: commerceHash(
        'sale_confirm',
        saleConfirmPayload({
          actorId: actor.id,
          items: dto.items.map((item) => ({
            variantId: item.variantId,
            quantity: d(item.quantity),
            discount: item.discount
              ? { type: item.discount.type, value: d(item.discount.value) }
              : null,
          })),
          globalDiscount: dto.globalDiscount
            ? {
                type: dto.globalDiscount.type,
                value: d(dto.globalDiscount.value),
              }
            : null,
          payments,
          expectedTotal,
          clientCreatedAt: dto.clientCreatedAt ?? null,
          deviceId: dto.deviceId ?? null,
        }),
      ),
    };
    // 2. Comprobación previa de idempotencia (sin PIN, sesión ni permisos).
    const previous = await this.operations.check(this.prisma, key);
    if (previous) {
      return {
        result: await this.detail(this.prisma, actor, previous.saleId!),
        replayed: true,
      };
    }
    // 3. Supervisor, solo si lo trae y el operador no tiene el permiso.
    const canAuthorize = actor.permissions.has(
      PERMISSIONS.SALES_AUTHORIZE_DISCOUNT,
    );
    let supervisor: UserRef | null = null;
    if (dto.supervisor && !canAuthorize) {
      supervisor = await this.supervisors.verify({
        organizationId,
        operator: actor,
        username: dto.supervisor.username,
        pin: dto.supervisor.pin,
        permission: PERMISSIONS.SALES_AUTHORIZE_DISCOUNT,
        context,
      });
    }

    return this.commerceTx.write(
      async (tx) => {
        const replayOr = async (error: Error) => {
          const twin = await this.operations.check(tx, key);
          if (twin) {
            return {
              result: await this.detail(tx, actor, twin.saleId!),
              replayed: true,
            };
          }
          throw error;
        };
        // 1. Sesión del operador, luego FOR UPDATE.
        const open = await tx.cashSession.findFirst({
          where: { organizationId, cashierId: actor.id, status: 'open' },
          select: { id: true },
        });
        if (!open) {
          return replayOr(cashSessionRequired());
        }
        const [session] = await tx.$queryRaw<
          {
            id: string;
            status: string;
            cash_register_id: string;
            branch_id: string;
            warehouse_id: string;
          }[]
        >`
          SELECT id, status::text AS status, cash_register_id, branch_id, warehouse_id
          FROM cash_sessions WHERE id = ${open.id}::uuid FOR UPDATE`;
        if (session.status !== 'open') {
          return replayOr(cashSessionClosed());
        }
        // 2. Clave.
        const replay = await this.operations.check(tx, key);
        if (replay) {
          return {
            result: await this.detail(tx, actor, replay.saleId!),
            replayed: true,
          };
        }
        // 3. Saldos bloqueados (crea en 0 los que falten).
        const warehouseId = session.warehouse_id;
        const locked = await this.ledger.lock(
          tx,
          organizationId,
          dto.items.map((item, index) => ({
            variantId: item.variantId,
            warehouseId,
            line: index + 1,
          })),
        );
        const onHand = new Map(
          dto.items.map((item) => {
            const variantId = item.variantId.toLowerCase();
            return [
              variantId,
              locked.get(stockKey(warehouseId, variantId))!.onHand,
            ];
          }),
        );
        // 4 a 6. Catálogo vigente, organización, formas de pago y cálculo.
        const priced = await priceSale(tx, actor, {
          warehouseId,
          items: dto.items,
          globalDiscount: dto.globalDiscount ?? null,
          onHand,
          payments: dto.payments,
        });
        const { calc } = priced;
        // 7. Total.
        if (!calc.total.equals(expectedTotal)) {
          this.logger.log({
            msg: 'total_mismatch',
            organizationId,
            expectedTotal: money(expectedTotal),
            total: money(calc.total),
          });
          throw totalMismatch(money(calc.total), priced.quote);
        }
        // 8. Autorización del descuento (§3.4).
        let authorizedBy: UserRef | null = null;
        if (calc.requiresAuthorization) {
          if (canAuthorize) {
            authorizedBy = { id: actor.id, username: actor.username };
          } else if (supervisor) {
            authorizedBy = supervisor;
          } else {
            throw discountAuthorizationRequired(
              calc.maxDiscountPercent.toFixed(2),
              priced.discountLimitPercent.toFixed(2),
            );
          }
        }
        // 9. Pagos.
        const plan = applyPayments(calc.total, payments);
        if (!plan.ok) {
          throw plan.problem === 'insufficient_payment'
            ? insufficientPayment(money(plan.missing))
            : plan.problem === 'non_cash_overpayment'
              ? nonCashOverpayment()
              : cashNotNeeded();
        }
        // 10. Existencia sin negativos (el ledger lo vuelve a comprobar).
        if (!priced.allowNegativeStock) {
          for (const line of priced.lines) {
            if (line.quantity.greaterThan(line.onHand)) {
              throw insufficientStock(
                line.line,
                line.catalog.sku,
                formatQuantity(line.onHand, line.catalog.unit.precision),
              );
            }
          }
        }
        // 11. Folio, después de todo lo que puede fallar sin tocar la BD.
        const branch = await tx.branch.findUniqueOrThrow({
          where: { id: session.branch_id },
          select: { code: true },
        });
        const folioNumber = await this.sequences.next(
          tx,
          organizationId,
          saleSequenceCode(session.branch_id),
        );
        const folio = formatSaleFolio(branch.code, folioNumber);
        // 12. Inserciones.
        const sale = await tx.sale.create({
          data: {
            organizationId,
            branchId: session.branch_id,
            warehouseId,
            cashRegisterId: session.cash_register_id,
            cashSessionId: session.id,
            cashierId: actor.id,
            folio,
            folioNumber,
            operationId: key.operationId,
            clientCreatedAt: dto.clientCreatedAt
              ? new Date(dto.clientCreatedAt)
              : null,
            deviceId: dto.deviceId?.toLowerCase() ?? null,
            lineCount: priced.lines.length,
            subtotal: calc.subtotal,
            discountTotal: calc.discountTotal,
            taxTotal: calc.taxTotal,
            total: calc.total,
            changeAmount: plan.change,
            discountLimitPercent: priced.discountLimitPercent,
            maxDiscountPercent: calc.maxDiscountPercent,
            discountAuthorizedById: authorizedBy?.id ?? null,
          },
          select: { id: true },
        });
        const { movements } = await this.ledger.record(tx, {
          organizationId,
          actorId: actor.id,
          source: { saleId: sale.id },
          lines: priced.lines.map((line) => ({
            direction: 'outbound',
            type: 'sale',
            variantId: line.catalog.variantId,
            warehouseId,
            quantity: line.quantity,
            line: line.line,
          })),
          limit: 'on_hand',
          allowNegative: true,
        });
        const movementByLine = new Map(movements.map((m) => [m.line, m]));
        const items = await tx.saleItem.createManyAndReturn({
          data: priced.lines.map((line) => ({
            organizationId,
            saleId: sale.id,
            lineNumber: line.line,
            variantId: line.catalog.variantId,
            productId: line.catalog.productId,
            sku: line.catalog.sku,
            productName: line.catalog.productName,
            variantName: line.catalog.variantName,
            unitCode: line.catalog.unit.code,
            unitSymbol: line.catalog.unit.symbol,
            unitPrecision: line.catalog.unit.precision,
            quantity: line.quantity,
            unitPrice: line.catalog.price,
            taxProfile: line.calc.taxProfile,
            taxRate: line.calc.taxRate,
            grossAmount: line.calc.gross,
            lineDiscountAmount: line.calc.lineDiscountAmount,
            globalDiscountAmount: line.calc.globalShare,
            totalAmount: line.calc.total,
            baseAmount: line.calc.base,
            taxAmount: line.calc.tax,
            unitCost: movementByLine.get(line.line)?.unitCost ?? null,
          })),
          select: { id: true, lineNumber: true },
        });
        const itemByLine = new Map(items.map((i) => [i.lineNumber, i.id]));
        const discounts: Prisma.SaleDiscountCreateManyInput[] = [];
        for (const line of priced.lines) {
          if (line.discount) {
            discounts.push({
              organizationId,
              saleId: sale.id,
              scope: 'line',
              saleItemId: itemByLine.get(line.line)!,
              type: line.discount.type,
              value: line.discount.value,
              amount: line.calc.lineDiscountAmount,
            });
          }
        }
        if (priced.globalDiscount) {
          discounts.push({
            organizationId,
            saleId: sale.id,
            scope: 'sale',
            type: priced.globalDiscount.type,
            value: priced.globalDiscount.value,
            amount: calc.globalDiscountAmount,
          });
        }
        if (discounts.length > 0) {
          await tx.saleDiscount.createMany({ data: discounts });
        }
        await tx.saleTaxDetail.createMany({
          data: calc.taxDetails.map((detail) => ({
            organizationId,
            saleId: sale.id,
            taxProfile: detail.taxProfile,
            taxRate: detail.taxRate,
            baseAmount: detail.base,
            taxAmount: detail.tax,
          })),
        });
        const now = new Date();
        const paymentRows = await tx.payment.createManyAndReturn({
          data: plan.lines.map((p) => ({
            organizationId,
            saleId: sale.id,
            lineNumber: p.line,
            methodCode: p.method,
            amount: p.amount,
            tendered: p.tendered,
            changeAmount: p.change,
            reference: payments[p.line - 1].reference ?? null,
            status:
              p.method === 'transfer' ? 'pending_verification' : 'completed',
            statusChangedAt: now,
            createdById: actor.id,
          })),
          select: { id: true, amount: true, status: true },
        });
        await tx.paymentTransaction.createMany({
          data: paymentRows.map((p) => ({
            organizationId,
            paymentId: p.id,
            type: 'captured',
            statusAfter: p.status,
            amount: p.amount,
            createdById: actor.id,
          })),
        });
        const cash = plan.lines.find((p) => p.method === 'cash');
        if (cash && cash.amount.greaterThan(0)) {
          await tx.cashMovement.create({
            data: {
              organizationId,
              cashSessionId: session.id,
              type: 'sale',
              amount: cash.amount,
              saleId: sale.id,
              createdById: actor.id,
            },
          });
        }
        await this.operations.insert(tx, key, { saleId: sale.id }, actor.id);
        // 13. Auditoría.
        await this.audit.record(
          commerceAuditEntry(
            actor,
            context,
            'sales.completed',
            'sale',
            sale.id,
            {
              folio,
              total: money(calc.total),
              lines: priced.lines.length,
              payments: plan.lines.map((p) => ({
                method: p.method,
                amount: money(p.amount),
                reference: payments[p.line - 1].reference
                  ? maskReference(payments[p.line - 1].reference!)
                  : null,
              })),
              cashSessionId: session.id,
              negativeStockLines: movements
                .filter((m) => m.onHandAfter.lessThan(0))
                .map((m) => m.line),
            },
          ),
          tx,
        );
        if (authorizedBy) {
          await this.audit.record(
            commerceAuditEntry(
              actor,
              context,
              'sales.discount_authorized',
              'sale',
              sale.id,
              {
                folio,
                operatorId: actor.id,
                authorizedById: authorizedBy.id,
                viaSupervisor: authorizedBy.id !== actor.id,
                maxDiscountPercent: calc.maxDiscountPercent.toFixed(2),
                limitPercent: priced.discountLimitPercent.toFixed(2),
                discountTotal: money(calc.discountTotal),
                lineDiscounts: priced.lines
                  .filter((line) => line.discount)
                  .map((line) => ({
                    line: line.line,
                    type: line.discount!.type,
                    value: line.discount!.value.toFixed(2),
                    amount: money(line.calc.lineDiscountAmount),
                  })),
                globalDiscount: priced.globalDiscount
                  ? {
                      type: priced.globalDiscount.type,
                      value: priced.globalDiscount.value.toFixed(2),
                      amount: money(calc.globalDiscountAmount),
                    }
                  : null,
              },
            ),
            tx,
          );
        }
        // 14. Respuesta.
        return {
          result: await this.detail(tx, actor, sale.id),
          replayed: false,
        };
      },
      { timeout: SALE_COMMAND_TIMEOUT },
    );
  }

  get(actor: AuthUser, id: string): Promise<SaleDetail> {
    return this.detail(this.prisma, actor, id);
  }

  /**
   * Detalle de una venta visible para el actor: de su organización y, sin
   * `sales.read_all`, solo las suyas (si no, 404 `sale_not_found`). El
   * bloque `ticket` lleva los datos vigentes; `unitCost` solo con
   * `inventory.read_costs`.
   */
  async detail(
    client: DetailClient,
    actor: AuthUser,
    id: string,
  ): Promise<SaleDetail> {
    const row = await client.sale.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
      include: SALE_DETAIL_INCLUDE,
    });
    if (!row || !this.canSee(actor, row.cashierId)) {
      throw saleNotFound();
    }
    const ticket = await ticketBlock(
      client,
      actor.organizationId,
      row.branchId,
    );
    return toSaleDetail(row, ticket, showCosts(actor));
  }

  /** ¿El actor ve las ventas de ese cajero? (RF-49, criterio 4). */
  canSee(actor: AuthUser, cashierId: string): boolean {
    return (
      cashierId === actor.id ||
      actor.permissions.has(PERMISSIONS.SALES_READ_ALL)
    );
  }

  async list(actor: AuthUser, query: SalesQuery): Promise<Page<SaleListRow>> {
    const and: Prisma.SaleWhereInput[] = [];
    if (query.paymentMethod) {
      and.push({ payments: { some: { methodCode: query.paymentMethod } } });
    }
    if (query.hasRejectedPayment !== undefined) {
      const rejected = { status: 'rejected' } as const;
      and.push({
        payments: query.hasRejectedPayment
          ? { some: rejected }
          : { none: rejected },
      });
    }
    if (query.hasPendingTransfer !== undefined) {
      const pending = {
        methodCode: 'transfer',
        status: 'pending_verification',
      } as const;
      and.push({
        payments: query.hasPendingTransfer
          ? { some: pending }
          : { none: pending },
      });
    }
    const where: Prisma.SaleWhereInput = {
      organizationId: actor.organizationId,
      ...(query.cashRegisterId ? { cashRegisterId: query.cashRegisterId } : {}),
      ...(query.cashSessionId ? { cashSessionId: query.cashSessionId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.folio
        ? { folio: { startsWith: escapeLike(query.folio.toUpperCase()) } }
        : {}),
      ...(and.length > 0 ? { AND: and } : {}),
    };
    if (!actor.permissions.has(PERMISSIONS.SALES_READ_ALL)) {
      where.cashierId = actor.id;
    }
    const createdAt = instantRange(query.from, query.to);
    if (createdAt) {
      where.createdAt = createdAt;
    }
    const rows = await this.prisma.sale.findMany({
      where,
      include: {
        cashSession: {
          select: {
            cashRegister: { select: { id: true, name: true } },
            cashier: USER_REF,
          },
        },
        payments: {
          select: { methodCode: true, status: true },
          orderBy: { lineNumber: 'asc' },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    const total = await this.prisma.sale.count({ where });
    return {
      items: rows.map((row) => ({
        id: row.id,
        folio: row.folio,
        createdAt: iso(row.createdAt),
        cashRegister: {
          id: row.cashSession.cashRegister.id,
          name: row.cashSession.cashRegister.name,
        },
        cashier: toUserRef(row.cashSession.cashier),
        total: money(row.total),
        status: row.status,
        paymentMethods: [...new Set(row.payments.map((p) => p.methodCode))],
        flags: saleFlags(row.payments),
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  }
}
