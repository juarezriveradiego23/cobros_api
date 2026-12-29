import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';

type Decimal = Prisma.Decimal;

export const TAX_PROFILES = [
  'IVA_16',
  'IVA_8',
  'IVA_0',
  'EXENTO',
] as const satisfies readonly TaxProfile[];

/** Tasa de cada perfil. 0 % y exento valen lo mismo pero se guardan distintos (CFDI). */
export const TAX_RATES: Record<TaxProfile, string> = {
  IVA_16: '0.16',
  IVA_8: '0.08',
  IVA_0: '0.00',
  EXENTO: '0.00',
};

export interface PriceBreakdown {
  price: Decimal;
  base: Decimal;
  tax: Decimal;
  taxProfile: TaxProfile;
  taxRate: Decimal;
}

/**
 * Desglose de un precio público con IVA incluido:
 * `base = price / (1 + tasa)` redondeada a 2 decimales (mitad hacia arriba) e
 * `IVA = price - base`, así `base + IVA = price` siempre.
 *
 * Precondición: `price` ya validado (≥ 0, a lo sumo 2 decimales). El
 * catálogo solo pasa precios > 0; el cálculo de la venta también pasa el
 * importe 0 de una partida con descuento del 100 % (base 0, IVA 0).
 */
export function computeBreakdown(
  price: Decimal,
  profile: TaxProfile,
): PriceBreakdown {
  const taxRate = new Prisma.Decimal(TAX_RATES[profile]);
  if (taxRate.isZero()) {
    return {
      price,
      base: price,
      tax: new Prisma.Decimal(0),
      taxProfile: profile,
      taxRate,
    };
  }
  const base = price
    .div(taxRate.plus(1))
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  return {
    price,
    base,
    tax: price.minus(base),
    taxProfile: profile,
    taxRate,
  };
}
