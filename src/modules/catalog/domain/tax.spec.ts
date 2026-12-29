import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';
import { TAX_PROFILES, TAX_RATES, computeBreakdown } from './tax.js';

const d = (value: string) => new Prisma.Decimal(value);

// Contrato compartido con el front (tax_test.dart) y las e2e (§5.1).
const ROWS: [TaxProfile, string, string, string][] = [
  ['IVA_16', '116.00', '100.00', '16.00'],
  ['IVA_16', '99.90', '86.12', '13.78'],
  ['IVA_16', '10.00', '8.62', '1.38'],
  ['IVA_16', '1.00', '0.86', '0.14'],
  ['IVA_16', '0.05', '0.04', '0.01'],
  ['IVA_16', '0.01', '0.01', '0.00'],
  ['IVA_16', '9999999.99', '8620689.65', '1379310.34'],
  ['IVA_8', '108.00', '100.00', '8.00'],
  ['IVA_8', '99.90', '92.50', '7.40'],
  ['IVA_8', '10.00', '9.26', '0.74'],
  ['IVA_8', '33.33', '30.86', '2.47'],
  ['IVA_8', '0.05', '0.05', '0.00'],
  ['IVA_0', '99.90', '99.90', '0.00'],
  ['EXENTO', '99.90', '99.90', '0.00'],
];

describe('computeBreakdown', () => {
  it.each(ROWS)('%s %s → base %s, IVA %s', (profile, price, base, tax) => {
    const result = computeBreakdown(d(price), profile);
    expect(result.base.toFixed(2)).toBe(base);
    expect(result.tax.toFixed(2)).toBe(tax);
    expect(result.price.toFixed(2)).toBe(price);
    expect(result.base.plus(result.tax).equals(result.price)).toBe(true);
    expect(result.taxProfile).toBe(profile);
    expect(result.taxRate.toFixed(2)).toBe(TAX_RATES[profile]);
  });

  it('importe 0 (partida con descuento del 100 %): base 0 e IVA 0', () => {
    for (const profile of TAX_PROFILES) {
      const { base, tax } = computeBreakdown(d('0.00'), profile);
      expect(base.toFixed(2)).toBe('0.00');
      expect(tax.toFixed(2)).toBe('0.00');
    }
  });
  it('tasas por perfil', () => {
    expect(TAX_PROFILES).toEqual(['IVA_16', 'IVA_8', 'IVA_0', 'EXENTO']);
    expect(computeBreakdown(d('1'), 'IVA_16').taxRate.toFixed(2)).toBe('0.16');
    expect(computeBreakdown(d('1'), 'IVA_8').taxRate.toFixed(2)).toBe('0.08');
    expect(computeBreakdown(d('1'), 'IVA_0').taxRate.toFixed(2)).toBe('0.00');
    expect(computeBreakdown(d('1'), 'EXENTO').taxRate.toFixed(2)).toBe('0.00');
  });

  it('base + IVA = precio para todo precio de 0.01 a 999.99', () => {
    for (let cents = 1; cents <= 99_999; cents++) {
      const price = new Prisma.Decimal(cents).div(100);
      for (const profile of TAX_PROFILES) {
        const { base, tax } = computeBreakdown(price, profile);
        if (
          !base.plus(tax).equals(price) ||
          base.isNegative() ||
          tax.isNegative() ||
          base.decimalPlaces() > 2
        ) {
          throw new Error(
            `${profile} ${price.toFixed(2)}: ${base.toFixed()} + ${tax.toFixed()}`,
          );
        }
      }
    }
  });
});
