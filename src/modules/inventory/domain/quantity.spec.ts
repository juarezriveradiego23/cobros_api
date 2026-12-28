import { Prisma } from '../../../generated/prisma/client.js';
import {
  MAX_QUANTITY,
  fitsPrecision,
  formatQuantity,
  parseQuantity,
} from './quantity.js';

const d = (value: string) => new Prisma.Decimal(value);

describe('parseQuantity', () => {
  it.each(['5', '5.0', '1.25', '1.250', '1.2500', '1.2505', '9999999.999'])(
    'acepta %j',
    (value) => {
      expect(parseQuantity(value)?.equals(d(value))).toBe(true);
    },
  );

  it.each([
    5,
    1.5,
    'abc',
    '-1',
    '01',
    '10000000',
    '9999999.9991',
    '1.1234567',
    '.5',
    '1.',
    '',
    ' 1',
    null,
    undefined,
  ])('rechaza %j (validation_failed)', (value) => {
    expect(parseQuantity(value)).toBeUndefined();
    expect(parseQuantity(value, { allowZero: true })).toBeUndefined();
  });

  it('"0" solo con allowZero (contada, recibida, mínimo)', () => {
    expect(parseQuantity('0')).toBeUndefined();
    expect(parseQuantity('0.000')).toBeUndefined();
    expect(parseQuantity('0', { allowZero: true })?.isZero()).toBe(true);
    expect(parseQuantity('0.000', { allowZero: true })?.isZero()).toBe(true);
  });

  it('MAX_QUANTITY es 9999999.999', () => {
    expect(MAX_QUANTITY.toFixed()).toBe('9999999.999');
  });
});

describe('fitsPrecision (tabla de §5.1)', () => {
  it.each([
    ['5', 0, true],
    ['5.0', 0, true],
    ['1.5', 0, false],
    ['1.25', 3, true],
    ['1.250', 3, true],
    ['1.2500', 3, true],
    ['1.2505', 3, false],
  ] as const)('%s con precisión %i → %s', (value, precision, expected) => {
    const parsed = parseQuantity(value);
    expect(parsed).toBeDefined();
    expect(fitsPrecision(parsed!, precision)).toBe(expected);
  });
});

describe('formatQuantity', () => {
  it.each([
    ['5', 0, '5'],
    ['5.0', 0, '5'],
    ['1.25', 3, '1.250'],
    ['1.250', 3, '1.250'],
    ['1.2500', 3, '1.250'],
    ['-2', 3, '-2.000'],
    ['0', 3, '0.000'],
    // Valor guardado con más decimales que la unidad vigente: no se redondea.
    ['1.5', 0, '1.5'],
    ['1.2505', 3, '1.2505'],
  ] as const)('%s con precisión %i → %j', (value, precision, expected) => {
    expect(formatQuantity(d(value), precision)).toBe(expected);
  });
});
