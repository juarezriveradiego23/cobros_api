import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';
import { TAX_PROFILES, computeBreakdown } from '../../catalog/domain/tax.js';

type Decimal = Prisma.Decimal;

export type DiscountType = 'percent' | 'amount';

export interface DiscountInput {
  type: DiscountType;
  /** Porcentaje (0 < p ≤ 100) o monto (> 0), ambos con a lo sumo 2 decimales. */
  value: Decimal;
}

export interface CalcLineInput {
  /** 1..n en el orden de la petición. */
  line: number;
  /** Precio vigente con IVA (> 0, 2 decimales). */
  unitPrice: Decimal;
  /** Ya validada contra la precisión de la unidad (a lo sumo 3 decimales). */
  quantity: Decimal;
  taxProfile: TaxProfile;
  discount?: DiscountInput;
}

export interface CalcInput {
  lines: readonly CalcLineInput[];
  globalDiscount?: DiscountInput;
  /** `organizations.discount_limit_percent` (0.00 a 100.00). */
  limitPercent: Decimal;
}

export interface CalcLine {
  line: number;
  taxProfile: TaxProfile;
  taxRate: Decimal;
  gross: Decimal;
  lineDiscountAmount: Decimal;
  net: Decimal;
  globalShare: Decimal;
  total: Decimal;
  base: Decimal;
  tax: Decimal;
  /** El descuento pedido de la partida rebasa el límite (y guarda algo > 0). */
  exceedsLimit: boolean;
  /** `round2((lineDiscount + globalShare) × 100 / gross)`; 0 con bruto 0. */
  effectivePercent: Decimal;
}

export interface CalcTaxDetail {
  taxProfile: TaxProfile;
  taxRate: Decimal;
  base: Decimal;
  tax: Decimal;
}

export type CalcResult =
  | {
      ok: true;
      lines: CalcLine[];
      subtotal: Decimal;
      lineDiscountTotal: Decimal;
      globalDiscountAmount: Decimal;
      discountTotal: Decimal;
      taxTotal: Decimal;
      total: Decimal;
      taxDetails: CalcTaxDetail[];
      maxDiscountPercent: Decimal;
      requiresAuthorization: boolean;
    }
  | { ok: false; problem: 'invalid_discount'; line?: number; message: string }
  | { ok: false; problem: 'invalid_sale_total'; message: string };

/** Mayor importe de una venta, de su subtotal y de cada pago (`numeric(14,2)` acotado). */
export const MAX_SALE_AMOUNT = new Prisma.Decimal('9999999.99');
const MAX_SALE_CENTS = 999_999_999n;

export const SALE_AMOUNT_TOO_LARGE =
  'El importe de la venta supera el máximo permitido';
export const SALE_TOTAL_NOT_POSITIVE =
  'El total de la venta debe ser mayor que cero';
const LINE_PERCENT_INVALID =
  'El descuento de la partida debe ser mayor que 0 % y a lo sumo 100 %';
const LINE_AMOUNT_INVALID =
  'El descuento de la partida debe ser mayor que 0 y no puede superar su importe';
const GLOBAL_PERCENT_INVALID =
  'El descuento global debe ser mayor que 0 % y a lo sumo 100 %';
const GLOBAL_AMOUNT_INVALID =
  'El descuento global debe ser mayor que 0 y no puede superar la suma de las partidas';
const GLOBAL_WITHOUT_AMOUNT =
  'No hay importe sobre el cual aplicar el descuento global';

/**
 * `x × 10^places` como entero. Los importes y porcentajes llegan con a lo
 * sumo 2 decimales y las cantidades con a lo sumo 3; más decimales es un bug
 * del llamador.
 */
function scaled(value: Decimal, places: number): bigint {
  const shifted = value.times(new Prisma.Decimal(10).pow(places));
  if (!shifted.isInteger()) {
    throw new Error(
      `calculateSale: ${value.toFixed()} tiene más de ${places} decimales`,
    );
  }
  return BigInt(shifted.toFixed(0));
}

/** División entera con redondeo de la mitad hacia arriba (`a ≥ 0`, `b > 0`). */
const divHalfUp = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n);

/** Centavos (≥ 0) → importe con 2 decimales. */
function money(cents: bigint): Decimal {
  const whole = cents / 100n;
  const fraction = (cents % 100n).toString().padStart(2, '0');
  return new Prisma.Decimal(`${whole}.${fraction}`);
}

interface WorkLine {
  input: CalcLineInput;
  gc: bigint;
  lineDiscountC: bigint;
  netC: bigint;
  shareC: bigint;
  remainder: bigint;
}

/**
 * Cálculo de una venta con IVA incluido (design §3.1–§3.2, RF-17 a RF-24).
 * Pura: sin BD ni Nest. La aritmética es entera y exacta: importes en
 * centavos y porcentajes en centésimas (`BigInt`), con redondeo de la mitad
 * hacia arriba, que con importes ≥ 0 es `round2` con `ROUND_HALF_UP`. Base e
 * IVA salen de `computeBreakdown`. El mismo algoritmo corre en Dart
 * (`sale_calculator.dart`) con los casos compartidos de `sale-cases.json`.
 */
export function calculateSale(input: CalcInput): CalcResult {
  // 1. Brutos y subtotal (se comprueba primero: acota cada bruto).
  const work: WorkLine[] = input.lines.map((line) => ({
    input: line,
    gc: divHalfUp(scaled(line.unitPrice, 2) * scaled(line.quantity, 3), 1000n),
    lineDiscountC: 0n,
    netC: 0n,
    shareC: 0n,
    remainder: 0n,
  }));
  const subtotalC = work.reduce((sum, l) => sum + l.gc, 0n);
  if (subtotalC > MAX_SALE_CENTS) {
    return {
      ok: false,
      problem: 'invalid_sale_total',
      message: SALE_AMOUNT_TOO_LARGE,
    };
  }

  // 2. Descuento de partida y neto.
  for (const l of work) {
    const discount = l.input.discount;
    if (discount?.type === 'percent') {
      const ph = scaled(discount.value, 2);
      if (ph <= 0n || ph > 10_000n) {
        return invalidDiscount(LINE_PERCENT_INVALID, l.input.line);
      }
      l.lineDiscountC = divHalfUp(l.gc * ph, 10_000n);
    } else if (discount) {
      const mc = scaled(discount.value, 2);
      if (mc <= 0n || mc > l.gc) {
        return invalidDiscount(LINE_AMOUNT_INVALID, l.input.line);
      }
      l.lineDiscountC = mc;
    }
    l.netC = l.gc - l.lineDiscountC;
  }

  // 3. Descuento global sobre la suma de netos.
  const sc = work.reduce((sum, l) => sum + l.netC, 0n);
  const global = input.globalDiscount;
  let globalC = 0n;
  if (global) {
    if (sc === 0n) {
      return invalidDiscount(GLOBAL_WITHOUT_AMOUNT);
    }
    if (global.type === 'percent') {
      const phG = scaled(global.value, 2);
      if (phG <= 0n || phG > 10_000n) {
        return invalidDiscount(GLOBAL_PERCENT_INVALID);
      }
      globalC = divHalfUp(sc * phG, 10_000n);
    } else {
      const mGc = scaled(global.value, 2);
      if (mGc <= 0n || mGc > sc) {
        return invalidDiscount(GLOBAL_AMOUNT_INVALID);
      }
      globalC = mGc;
    }
  }

  // 4. Prorrateo en centavos: piso y los centavos que faltan, de uno en uno,
  //    por residuo descendente y, en empate, por partida ascendente.
  if (globalC > 0n) {
    for (const l of work) {
      l.shareC = (globalC * l.netC) / sc;
      l.remainder = (globalC * l.netC) % sc;
    }
    let missing = globalC - work.reduce((sum, l) => sum + l.shareC, 0n);
    const order = work
      .filter((l) => l.netC > 0n)
      .sort((a, b) =>
        a.remainder === b.remainder
          ? a.input.line - b.input.line
          : a.remainder > b.remainder
            ? -1
            : 1,
      );
    for (const l of order) {
      if (missing === 0n) {
        break;
      }
      l.shareC += 1n;
      missing -= 1n;
    }
  }

  // 5–6. Total, base e IVA por partida; 9. límite con los descuentos pedidos.
  const lh = scaled(input.limitPercent, 2);
  const greq = !global
    ? 0n
    : global.type === 'percent'
      ? sc * scaled(global.value, 2)
      : scaled(global.value, 2) * 10_000n;
  const lines: CalcLine[] = work.map((l) => {
    const discount = l.input.discount;
    const lineReq = !discount
      ? 0n
      : discount.type === 'percent'
        ? l.gc * scaled(discount.value, 2)
        : scaled(discount.value, 2) * 10_000n;
    const combinedC = l.lineDiscountC + l.shareC;
    const exceedsLimit =
      combinedC > 0n &&
      (sc > 0n
        ? lineReq * sc + greq * l.netC > l.gc * lh * sc
        : lineReq > l.gc * lh);
    const totalC = l.netC - l.shareC;
    const breakdown = computeBreakdown(money(totalC), l.input.taxProfile);
    return {
      line: l.input.line,
      taxProfile: l.input.taxProfile,
      taxRate: breakdown.taxRate,
      gross: money(l.gc),
      lineDiscountAmount: money(l.lineDiscountC),
      net: money(l.netC),
      globalShare: money(l.shareC),
      total: breakdown.price,
      base: breakdown.base,
      tax: breakdown.tax,
      exceedsLimit,
      effectivePercent:
        l.gc === 0n ? money(0n) : money(divHalfUp(combinedC * 10_000n, l.gc)),
    };
  });

  // 7–8. Totales, desglose y comprobación del total.
  const sum = (values: Decimal[]) =>
    values.reduce((acc, v) => acc.plus(v), new Prisma.Decimal(0));
  const total = sum(lines.map((l) => l.total));
  if (!total.greaterThan(0)) {
    return {
      ok: false,
      problem: 'invalid_sale_total',
      message: SALE_TOTAL_NOT_POSITIVE,
    };
  }
  if (total.greaterThan(MAX_SALE_AMOUNT)) {
    return {
      ok: false,
      problem: 'invalid_sale_total',
      message: SALE_AMOUNT_TOO_LARGE,
    };
  }
  const lineDiscountC = work.reduce((acc, l) => acc + l.lineDiscountC, 0n);
  const taxDetails: CalcTaxDetail[] = TAX_PROFILES.flatMap((profile) => {
    const ofProfile = lines.filter((l) => l.taxProfile === profile);
    return ofProfile.length === 0
      ? []
      : [
          {
            taxProfile: profile,
            taxRate: ofProfile[0].taxRate,
            base: sum(ofProfile.map((l) => l.base)),
            tax: sum(ofProfile.map((l) => l.tax)),
          },
        ];
  });
  const maxDiscountPercent = lines.reduce(
    (max, l) =>
      l.effectivePercent.greaterThan(max) ? l.effectivePercent : max,
    money(0n),
  );
  return {
    ok: true,
    lines,
    subtotal: money(subtotalC),
    lineDiscountTotal: money(lineDiscountC),
    globalDiscountAmount: money(globalC),
    discountTotal: money(lineDiscountC + globalC),
    taxTotal: sum(lines.map((l) => l.tax)),
    total,
    taxDetails,
    maxDiscountPercent,
    requiresAuthorization: lines.some((l) => l.exceedsLimit),
  };
}

function invalidDiscount(message: string, line?: number): CalcResult {
  return {
    ok: false,
    problem: 'invalid_discount',
    ...(line === undefined ? {} : { line }),
    message,
  };
}
