import { Prisma } from '../../../generated/prisma/client.js';
import { MONEY_PATTERN, formatMoney, parseMoney } from './money.js';

describe('parseMoney', () => {
  it.each(['100', '99.9', '99.90', '9999999.99', '0.01'])(
    'acepta %j (0 a 2 decimales)',
    (value) => {
      expect(MONEY_PATTERN.test(value)).toBe(true);
      expect(parseMoney(value)?.equals(new Prisma.Decimal(value))).toBe(true);
    },
  );

  it.each([
    '0',
    '0.00',
    '-1.00',
    '10.001',
    'abc',
    '10000000.00',
    '01.00',
    '',
    ' 1.00',
    '1.',
    '.50',
    '1e3',
  ])('rechaza %j', (value) => {
    expect(parseMoney(value)).toBeUndefined();
  });

  it('rechaza números y otros tipos', () => {
    expect(parseMoney(99.9)).toBeUndefined();
    expect(parseMoney(100)).toBeUndefined();
    expect(parseMoney(null)).toBeUndefined();
    expect(parseMoney(undefined)).toBeUndefined();
  });
});

describe('formatMoney', () => {
  it('siempre da 2 decimales', () => {
    expect(formatMoney(parseMoney('100')!)).toBe('100.00');
    expect(formatMoney(parseMoney('99.9')!)).toBe('99.90');
    expect(formatMoney(parseMoney('99.90')!)).toBe('99.90');
    expect(formatMoney(new Prisma.Decimal('0.16'))).toBe('0.16');
    expect(formatMoney(new Prisma.Decimal(0))).toBe('0.00');
  });
});
