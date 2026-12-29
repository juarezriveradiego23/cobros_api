import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { fitsPrecision, formatQuantity } from '../inventory/domain/quantity.js';
import { CommerceTx, type Tx } from './commerce-tx.js';
import {
  calculateSale,
  type CalcLine,
  type CalcResult,
  type DiscountInput,
} from './domain/sale-calculator.js';
import type { PosVariantsQuery, QuoteDto } from './dto/pos.dto.js';
import {
  cashSessionRequired,
  invalidDiscount,
  invalidPaymentMethod,
  invalidQuantityPrecision,
  invalidSaleTotal,
  invalidVariant,
  variantNotFound,
  variantWithoutPrice,
} from './sales-errors.js';
import { money } from './sales-mappers.js';
import {
  findPosVariantByCode,
  listPosVariants,
  loadSaleCatalog,
  type SaleCatalogRow,
} from './sales-queries.js';
import type {
  DiscountView,
  Page,
  PosSettings,
  PosVariant,
  SaleQuote,
} from './sales.types.js';

type Decimal = Prisma.Decimal;

/** Código de barras o SKU de `GET /pos/variants/by-code/:code` (= `SKU_PATTERN`). */
export const POS_LOOKUP_CODE = /^[A-Za-z0-9._-]{1,40}$/;

/** Lo que `priceSale` necesita del cliente (el raíz, una instantánea o una transacción). */
type PriceClient = Pick<Tx, '$queryRaw' | 'organization' | 'paymentMethod'>;

export interface PriceSaleInput {
  warehouseId: string;
  items: QuoteDto['items'];
  globalDiscount?: QuoteDto['globalDiscount'] | null;
  /** Confirmar: existencias ya bloqueadas por el ledger (clave: variantId en minúsculas). */
  onHand?: ReadonlyMap<string, Decimal>;
  /** Confirmar: formas de pago pedidas (paso 5 de §6.1, antes del cálculo). */
  payments?: readonly { method: string }[];
}

/** Partida con su catálogo vigente, en el orden de la petición. */
export interface PricedLine {
  line: number;
  catalog: SaleCatalogRow & {
    price: Decimal;
    taxProfile: NonNullable<SaleCatalogRow['taxProfile']>;
  };
  quantity: Decimal;
  discount: DiscountInput | null;
  onHand: Decimal;
  calc: CalcLine;
}

export interface PricedSale {
  lines: PricedLine[];
  calc: Extract<CalcResult, { ok: true }>;
  globalDiscount: DiscountInput | null;
  discountLimitPercent: Decimal;
  allowNegativeStock: boolean;
  /** Forma de §5.5 (cotización y cuerpo `quote` del 409 `total_mismatch`). */
  quote: SaleQuote;
}

const d = (value: string) => new Prisma.Decimal(value);

const toDiscount = (
  discount: { type: 'percent' | 'amount'; value: string } | null | undefined,
): DiscountInput | null =>
  discount ? { type: discount.type, value: d(discount.value) } : null;

const discountView = (
  discount: DiscountInput | null,
  amount: Decimal,
): DiscountView | null =>
  discount
    ? {
        type: discount.type,
        value: discount.value.toFixed(2),
        amount: money(amount),
      }
    : null;

/**
 * Pasos 4 a 6 de la confirmación (design §6.1), compartidos con la
 * cotización (§15.1): catálogo vigente por partida (variante de la
 * organización, activa, con precio y cantidad dentro de la precisión),
 * límite de descuento y bandera de negativos de la organización, formas de
 * pago activas (solo si se pasan `payments`) y `calculateSale`. Devuelve la
 * cotización de §5.5; `total_mismatch` y la autorización (pasos 7 y 8) los
 * decide quien llama. Sin bloqueos propios: la confirmación llama antes a
 * `ledger.lock` y pasa `onHand`; la cotización lee `inventories`.
 */
export async function priceSale(
  client: PriceClient,
  actor: AuthUser,
  input: PriceSaleInput,
): Promise<PricedSale> {
  const organizationId = actor.organizationId;
  // 4. Catálogo vigente.
  const catalog = await loadSaleCatalog(
    client,
    organizationId,
    input.warehouseId,
    input.items.map((item) => item.variantId),
  );
  const priced: Omit<PricedLine, 'calc'>[] = [];
  for (const [index, item] of input.items.entries()) {
    const line = index + 1;
    const row = catalog.get(item.variantId.toLowerCase());
    if (!row || !row.variantActive || !row.productActive) {
      throw invalidVariant(line);
    }
    if (row.price === null || row.taxProfile === null) {
      throw variantWithoutPrice(line, row.sku);
    }
    const quantity = d(item.quantity);
    if (!fitsPrecision(quantity, row.unit.precision)) {
      throw invalidQuantityPrecision(
        line,
        row.sku,
        row.unit.symbol,
        row.unit.precision,
      );
    }
    priced.push({
      line,
      catalog: { ...row, price: row.price, taxProfile: row.taxProfile },
      quantity,
      discount: toDiscount(item.discount),
      onHand: input.onHand?.get(row.variantId) ?? row.onHand,
    });
  }

  // 5. Organización y formas de pago.
  const organization = await client.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { discountLimitPercent: true, allowNegativeStock: true },
  });
  if (input.payments) {
    const active = await client.paymentMethod.findMany({
      where: { organizationId, isActive: true },
      select: { code: true },
    });
    const codes = new Set<string>(active.map((method) => method.code));
    const index = input.payments.findIndex(
      (payment) => !codes.has(payment.method),
    );
    if (index >= 0) {
      throw invalidPaymentMethod(index + 1);
    }
  }

  // 6. Cálculo.
  const globalDiscount = toDiscount(input.globalDiscount);
  const calc = calculateSale({
    lines: priced.map((p) => ({
      line: p.line,
      unitPrice: p.catalog.price,
      quantity: p.quantity,
      taxProfile: p.catalog.taxProfile,
      ...(p.discount ? { discount: p.discount } : {}),
    })),
    ...(globalDiscount ? { globalDiscount } : {}),
    limitPercent: organization.discountLimitPercent,
  });
  if (!calc.ok) {
    throw calc.problem === 'invalid_discount'
      ? invalidDiscount(calc.message, calc.line)
      : invalidSaleTotal(calc.message);
  }
  const lines: PricedLine[] = priced.map((p, i) => ({
    ...p,
    calc: calc.lines[i],
  }));
  const quote: SaleQuote = {
    lines: lines.map((p) => ({
      line: p.line,
      variantId: p.catalog.variantId,
      sku: p.catalog.sku,
      productName: p.catalog.productName,
      variantName: p.catalog.variantName,
      unit: { ...p.catalog.unit },
      quantity: formatQuantity(p.quantity, p.catalog.unit.precision),
      unitPrice: money(p.catalog.price),
      taxProfile: p.calc.taxProfile,
      taxRate: p.calc.taxRate.toFixed(2),
      grossAmount: money(p.calc.gross),
      lineDiscount: discountView(p.discount, p.calc.lineDiscountAmount),
      globalDiscountAmount: money(p.calc.globalShare),
      totalAmount: money(p.calc.total),
      baseAmount: money(p.calc.base),
      taxAmount: money(p.calc.tax),
      onHand: formatQuantity(p.onHand, p.catalog.unit.precision),
      stockWarning: p.quantity.greaterThan(p.onHand),
    })),
    subtotal: money(calc.subtotal),
    globalDiscount: discountView(globalDiscount, calc.globalDiscountAmount),
    discountTotal: money(calc.discountTotal),
    taxTotal: money(calc.taxTotal),
    total: money(calc.total),
    taxDetails: calc.taxDetails.map((detail) => ({
      taxProfile: detail.taxProfile,
      taxRate: detail.taxRate.toFixed(2),
      baseAmount: money(detail.base),
      taxAmount: money(detail.tax),
    })),
    maxDiscountPercent: calc.maxDiscountPercent.toFixed(2),
    discountLimitPercent: organization.discountLimitPercent.toFixed(2),
    requiresAuthorization:
      calc.requiresAuthorization &&
      !actor.permissions.has(PERMISSIONS.SALES_AUTHORIZE_DISCOUNT),
    allowNegativeStock: organization.allowNegativeStock,
  };
  return {
    lines,
    calc,
    globalDiscount,
    discountLimitPercent: organization.discountLimitPercent,
    allowNegativeStock: organization.allowNegativeStock,
    quote,
  };
}

/** Sesión abierta del usuario; si no hay, 409 `cash_session_required`. */
export async function requireOpenSession(
  client: Pick<Tx, 'cashSession'>,
  actor: AuthUser,
): Promise<{ id: string; warehouseId: string; branchId: string }> {
  const session = await client.cashSession.findFirst({
    where: {
      organizationId: actor.organizationId,
      cashierId: actor.id,
      status: 'open',
    },
    select: { id: true, warehouseId: true, branchId: true },
  });
  if (!session) {
    throw cashSessionRequired();
  }
  return session;
}

/** POS: ajustes, formas de pago, búsqueda, por código y cotización (design §15.1). */
@Injectable()
export class PosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commerceTx: CommerceTx,
  ) {}

  async settings(actor: AuthUser): Promise<PosSettings> {
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { allowNegativeStock: true, discountLimitPercent: true },
    });
    return {
      allowNegativeStock: organization.allowNegativeStock,
      discountLimitPercent: organization.discountLimitPercent.toFixed(2),
      canAuthorizeDiscount: actor.permissions.has(
        PERMISSIONS.SALES_AUTHORIZE_DISCOUNT,
      ),
    };
  }

  /** Formas de pago activas, por `sort_order`. */
  async paymentMethods(
    actor: AuthUser,
  ): Promise<{ code: string; name: string }[]> {
    return this.prisma.paymentMethod.findMany({
      where: { organizationId: actor.organizationId, isActive: true },
      select: { code: true, name: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  async search(
    actor: AuthUser,
    query: PosVariantsQuery,
  ): Promise<Page<PosVariant>> {
    const session = await requireOpenSession(this.prisma, actor);
    const { rows, total } = await listPosVariants(this.prisma, {
      organizationId: actor.organizationId,
      warehouseId: session.warehouseId,
      search: query.search,
      page: query.page,
      pageSize: query.pageSize,
    });
    return { items: rows, page: query.page, pageSize: query.pageSize, total };
  }

  /**
   * Código de barras exacto o SKU exacto. Un código fuera de
   * `POS_LOOKUP_CODE` responde 404 sin buscar (nunca 400), después de la
   * comprobación de sesión.
   */
  async byCode(actor: AuthUser, raw: string): Promise<PosVariant> {
    const session = await requireOpenSession(this.prisma, actor);
    const code = raw.trim();
    if (!POS_LOOKUP_CODE.test(code)) {
      throw variantNotFound();
    }
    const variant = await findPosVariantByCode(this.prisma, {
      organizationId: actor.organizationId,
      warehouseId: session.warehouseId,
      code,
    });
    if (!variant) {
      throw variantNotFound();
    }
    return variant;
  }

  /** Cotización sin bloqueos ni escrituras, en una instantánea. */
  quote(actor: AuthUser, dto: QuoteDto): Promise<SaleQuote> {
    return this.commerceTx.snapshot(async (tx) => {
      const session = await requireOpenSession(tx, actor);
      const priced = await priceSale(tx, actor, {
        warehouseId: session.warehouseId,
        items: dto.items,
        globalDiscount: dto.globalDiscount ?? null,
      });
      return priced.quote;
    });
  }
}
