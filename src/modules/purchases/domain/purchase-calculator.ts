import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';
import { TAX_PROFILES, TAX_RATES } from '../../catalog/domain/tax.js';

type Decimal = Prisma.Decimal;

export type PurchaseDiscountType = 'percent' | 'amount';

export interface PurchaseDiscountInput {
  type: PurchaseDiscountType;
  /** Porcentaje (0 < p ≤ 100) o monto (> 0), ambos con a lo sumo 2 decimales. */
  value: Decimal;
}

export interface PurchaseLineInput {
  /** 1..n en el orden de la petición. */
  line: number;
  /** > 0, ya validada contra la precisión de la unidad (a lo sumo 3 decimales). */
  quantity: Decimal;
  /** c: costo unitario sin IVA (> 0, a lo sumo 4 decimales). */
  unitCost: Decimal;
  taxProfile: TaxProfile;
  discount?: PurchaseDiscountInput | null;
}

export interface PurchaseLineCalc {
  line: number;
  taxProfile: TaxProfile;
  taxRate: Decimal;
  /** S = redondear(q × c, 2). */
  grossAmount: Decimal;
  /** D. */
  discountAmount: Decimal;
  /** N = S − D. */
  netAmount: Decimal;
  /** IVA acreditable = redondear(N × tasa, 2). */
  taxAmount: Decimal;
  /** T = N + IVA. */
  totalAmount: Decimal;
  /** u: 0 si N = 0; si no, redondear((G − D) / q, 4) (D9). */
  inventoryUnitCost: Decimal;
}

export interface PurchaseTaxDetail {
  taxProfile: TaxProfile;
  taxRate: Decimal;
  /** Σ N de las partidas del perfil. */
  base: Decimal;
  /** Σ IVA de las partidas del perfil. */
  tax: Decimal;
}

export interface PurchaseCalcOk {
  ok: true;
  lines: PurchaseLineCalc[];
  subtotal: Decimal;
  discountTotal: Decimal;
  taxTotal: Decimal;
  total: Decimal;
  /** Un renglón por perfil presente, en el orden de `TAX_PROFILES`. */
  taxDetails: PurchaseTaxDetail[];
}

export type PurchaseCalc =
  | PurchaseCalcOk
  | { ok: false; problem: 'invalid_discount'; line: number; message: string }
  | {
      ok: false;
      problem: 'invalid_purchase_total' | 'purchase_amount_out_of_range';
      line?: number;
      message: string;
    };

/** Mayor importe de una partida (S y T) y del total de la orden (`numeric(14,2)` acotado). */
export const MAX_PURCHASE_AMOUNT = new Prisma.Decimal('9999999.99');
const MAX_PURCHASE_CENTS = 999_999_999n;

export const PURCHASE_TOTAL_NOT_POSITIVE =
  'El total de la orden de compra debe ser mayor que cero';
export const PURCHASE_TOTAL_TOO_LARGE =
  'El total de la orden de compra supera el máximo permitido';
const lineTooLarge = (line: number) =>
  `El importe de la partida ${line} supera el máximo permitido`;
const linePercentInvalid = (line: number) =>
  `El descuento de la partida ${line} debe ser mayor que 0 % y a lo sumo 100 %`;
const lineAmountInvalid = (line: number) =>
  `El descuento de la partida ${line} debe ser mayor que 0 y no puede superar su importe`;

/**
 * `x × 10^places` como entero. Más decimales de los que admite la entrada es
 * un bug del llamador (el DTO ya los validó).
 */
export function scaled(value: Decimal, places: number): bigint {
  const shifted = value.times(new Prisma.Decimal(10).pow(places));
  if (!shifted.isInteger()) {
    throw new Error(
      `calculatePurchase: ${value.toFixed()} tiene más de ${places} decimales`,
    );
  }
  return BigInt(shifted.toFixed(0));
}

/** División entera con redondeo de la mitad hacia arriba (`a ≥ 0`, `b > 0`): ROUND_HALF_UP. */
export const divHalfUp = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n);

/** Centavos (≥ 0) → importe con 2 decimales. */
export function money(cents: bigint): Decimal {
  const whole = cents / 100n;
  const fraction = (cents % 100n).toString().padStart(2, '0');
  return new Prisma.Decimal(`${whole}.${fraction}`);
}

/** Diezmilésimas (≥ 0) → costo con 4 decimales. */
export function cost(tenThousandths: bigint): Decimal {
  const whole = tenThousandths / 10_000n;
  const fraction = (tenThousandths % 10_000n).toString().padStart(4, '0');
  return new Prisma.Decimal(`${whole}.${fraction}`);
}

/** Tasa del perfil en puntos base (1600, 800, 0, 0). */
export const taxBasisPoints = (profile: TaxProfile) =>
  scaled(new Prisma.Decimal(TAX_RATES[profile]), 4);

interface WorkLine {
  input: PurchaseLineInput;
  sc: bigint;
  dc: bigint;
  nc: bigint;
  ivac: bigint;
  tc: bigint;
  u4: bigint;
}

/**
 * Cálculo de una orden de compra (design de compras §7.1, RN-07 a RN-12, D9).
 * Pura: sin BD ni Nest. Aritmética entera exacta (`BigInt`): costo en
 * diezmilésimas, cantidad en milésimas, importes en centavos, porcentaje en
 * centésimas y tasa en puntos base, con redondeo de la mitad hacia arriba. El
 * IVA se suma sobre la base sin IVA (no aplica `computeBreakdown`). El mismo
 * algoritmo corre en Dart (`purchase_calculator.dart`) con los casos de
 * `purchase-cases.json`.
 */
export function calculatePurchase(
  lines: readonly PurchaseLineInput[],
): PurchaseCalc {
  const work: WorkLine[] = [];
  for (const input of lines) {
    const q3 = scaled(input.quantity, 3);
    const c4 = scaled(input.unitCost, 4);
    if (q3 <= 0n || c4 <= 0n) {
      throw new Error(
        `calculatePurchase: cantidad y costo deben ser > 0 (partida ${input.line})`,
      );
    }
    const g = q3 * c4;
    const sc = divHalfUp(g, 100_000n);
    if (sc > MAX_PURCHASE_CENTS) {
      return outOfRange(lineTooLarge(input.line), input.line);
    }
    let dc = 0n;
    const discount = input.discount;
    if (discount?.type === 'percent') {
      const ph = scaled(discount.value, 2);
      if (ph <= 0n || ph > 10_000n) {
        return invalidDiscount(linePercentInvalid(input.line), input.line);
      }
      dc = divHalfUp(sc * ph, 10_000n);
    } else if (discount) {
      dc = scaled(discount.value, 2);
      if (dc <= 0n || dc > sc) {
        return invalidDiscount(lineAmountInvalid(input.line), input.line);
      }
    }
    const nc = sc - dc;
    const ivac = divHalfUp(nc * taxBasisPoints(input.taxProfile), 10_000n);
    const tc = nc + ivac;
    if (tc > MAX_PURCHASE_CENTS) {
      return outOfRange(lineTooLarge(input.line), input.line);
    }
    // D9: con N = 0 (bonificación) u = 0. Con N > 0, G − D ≥ 0.005 (§7.1).
    const num = g - dc * 100_000n;
    if (nc > 0n && num <= 0n) {
      throw new Error(
        `calculatePurchase: G − D ≤ 0 con neto > 0 (partida ${input.line})`,
      );
    }
    const u4 = nc === 0n ? 0n : divHalfUp(num, q3);
    work.push({ input, sc, dc, nc, ivac, tc, u4 });
  }

  const totalC = work.reduce((sum, l) => sum + l.tc, 0n);
  if (totalC <= 0n) {
    return {
      ok: false,
      problem: 'invalid_purchase_total',
      message: PURCHASE_TOTAL_NOT_POSITIVE,
    };
  }
  if (totalC > MAX_PURCHASE_CENTS) {
    return {
      ok: false,
      problem: 'purchase_amount_out_of_range',
      message: PURCHASE_TOTAL_TOO_LARGE,
    };
  }

  const taxDetails: PurchaseTaxDetail[] = TAX_PROFILES.flatMap((profile) => {
    const ofProfile = work.filter((l) => l.input.taxProfile === profile);
    return ofProfile.length === 0
      ? []
      : [
          {
            taxProfile: profile,
            taxRate: new Prisma.Decimal(TAX_RATES[profile]),
            base: money(ofProfile.reduce((sum, l) => sum + l.nc, 0n)),
            tax: money(ofProfile.reduce((sum, l) => sum + l.ivac, 0n)),
          },
        ];
  });
  return {
    ok: true,
    lines: work.map((l) => ({
      line: l.input.line,
      taxProfile: l.input.taxProfile,
      taxRate: new Prisma.Decimal(TAX_RATES[l.input.taxProfile]),
      grossAmount: money(l.sc),
      discountAmount: money(l.dc),
      netAmount: money(l.nc),
      taxAmount: money(l.ivac),
      totalAmount: money(l.tc),
      inventoryUnitCost: cost(l.u4),
    })),
    subtotal: money(work.reduce((sum, l) => sum + l.sc, 0n)),
    discountTotal: money(work.reduce((sum, l) => sum + l.dc, 0n)),
    taxTotal: money(work.reduce((sum, l) => sum + l.ivac, 0n)),
    total: money(totalC),
    taxDetails,
  };
}

function invalidDiscount(message: string, line: number): PurchaseCalc {
  return { ok: false, problem: 'invalid_discount', line, message };
}

function outOfRange(message: string, line: number): PurchaseCalc {
  return { ok: false, problem: 'purchase_amount_out_of_range', line, message };
}
