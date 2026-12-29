import { Prisma } from '../../../generated/prisma/client.js';
import { cashDifference, expectedCash } from './cash-expected.js';

const d = (value: string) => new Prisma.Decimal(value);

describe('expectedCash (design §8.3, RF-11)', () => {
  it('fondo 500.00, ventas, entrada, retiro y cancelación → 600.00; contado 590.00 → −10.00', () => {
    const expected = expectedCash(d('500.00'), [
      d('252.40'), // venta A: efectivo 300.00 − cambio 47.60
      d('50.00'), // venta B: tarjeta 100.00 + efectivo 50.00
      d('200.00'), // entrada
      d('-150.00'), // retiro
      d('-252.40'), // cancelación de A
    ]);
    expect(expected.toFixed(2)).toBe('600.00');
    expect(cashDifference(d('590.00'), expected).toFixed(2)).toBe('-10.00');
  });

  it('sin movimientos el esperado es el fondo', () => {
    expect(expectedCash(d('0.00'), []).toFixed(2)).toBe('0.00');
    expect(expectedCash(d('350.50'), []).toFixed(2)).toBe('350.50');
  });
});
