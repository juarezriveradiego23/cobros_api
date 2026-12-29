import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';
import {
  calculateSale,
  type CalcInput,
  type CalcResult,
  type DiscountType,
} from './sale-calculator.js';

const d = (value: string) => new Prisma.Decimal(value);

interface CaseDiscount {
  type: DiscountType;
  value: string;
}

interface SaleCase {
  name: string;
  limitPercent: string;
  lines: {
    unitPrice: string;
    quantity: string;
    taxProfile: TaxProfile;
    discount?: CaseDiscount;
  }[];
  globalDiscount?: CaseDiscount;
  expected: {
    lines: {
      gross: string;
      lineDiscount: string;
      net: string;
      globalShare: string;
      total: string;
      base: string;
      tax: string;
    }[];
    subtotal: string;
    globalDiscount: string;
    discountTotal: string;
    taxTotal: string;
    total: string;
    taxDetails: { taxProfile: TaxProfile; base: string; tax: string }[];
    maxDiscountPercent: string;
    requiresAuthorization: boolean;
  };
}

// Casos compartidos con Flutter (test/fixtures/sale_cases.json, bytes idénticos).
const CASES = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, 'sale-cases.json'), 'utf8'),
  ) as { version: number; cases: SaleCase[] }
).cases;

const discountOf = (discount: CaseDiscount | undefined) =>
  discount ? { type: discount.type, value: d(discount.value) } : undefined;

function inputOf(c: SaleCase): CalcInput {
  return {
    limitPercent: d(c.limitPercent),
    globalDiscount: discountOf(c.globalDiscount),
    lines: c.lines.map((line, i) => ({
      line: i + 1,
      unitPrice: d(line.unitPrice),
      quantity: d(line.quantity),
      taxProfile: line.taxProfile,
      discount: discountOf(line.discount),
    })),
  };
}

function ok(result: CalcResult) {
  if (!result.ok) {
    throw new Error(`${result.problem}: ${result.message}`);
  }
  return result;
}

/** Una partida IVA_16 de `gross` × 1 con descuentos en porcentaje y límite 10 %. */
function single(
  gross: string,
  linePercent: string | null,
  globalPercent: string | null,
) {
  return calculateSale({
    limitPercent: d('10.00'),
    lines: [
      {
        line: 1,
        unitPrice: d(gross),
        quantity: d('1'),
        taxProfile: 'IVA_16',
        ...(linePercent === null
          ? {}
          : { discount: { type: 'percent' as const, value: d(linePercent) } }),
      },
    ],
    ...(globalPercent === null
      ? {}
      : { globalDiscount: { type: 'percent', value: d(globalPercent) } }),
  });
}

/** `requiresAuthorization ⇒ discountTotal > 0` (design §3.2 paso 9). */
function expectAuthorizationImpliesDiscount(result: CalcResult) {
  if (result.ok && result.requiresAuthorization) {
    expect(result.discountTotal.greaterThan(0)).toBe(true);
  }
}

describe('calculateSale: casos A a L de sale-cases.json (design §3.3)', () => {
  it('el archivo trae los doce casos', () => {
    expect(CASES.map((c) => c.name)).toEqual([
      'A',
      'B',
      'C',
      'D',
      'E',
      'F',
      'G',
      'H',
      'I',
      'J',
      'K',
      'L',
    ]);
  });

  it.each(CASES.map((c) => [c.name, c] as const))(
    'caso %s: todas las cadenas de expected',
    (_name, c) => {
      const result = ok(calculateSale(inputOf(c)));
      expect({
        lines: result.lines.map((l) => ({
          gross: l.gross.toFixed(2),
          lineDiscount: l.lineDiscountAmount.toFixed(2),
          net: l.net.toFixed(2),
          globalShare: l.globalShare.toFixed(2),
          total: l.total.toFixed(2),
          base: l.base.toFixed(2),
          tax: l.tax.toFixed(2),
        })),
        subtotal: result.subtotal.toFixed(2),
        globalDiscount: result.globalDiscountAmount.toFixed(2),
        discountTotal: result.discountTotal.toFixed(2),
        taxTotal: result.taxTotal.toFixed(2),
        total: result.total.toFixed(2),
        taxDetails: result.taxDetails.map((t) => ({
          taxProfile: t.taxProfile,
          base: t.base.toFixed(2),
          tax: t.tax.toFixed(2),
        })),
        maxDiscountPercent: result.maxDiscountPercent.toFixed(2),
        requiresAuthorization: result.requiresAuthorization,
      }).toEqual(c.expected);
      expectAuthorizationImpliesDiscount(result);
      // Invariantes por construcción.
      const sumBaseTax = result.taxDetails.reduce(
        (acc, t) => acc.plus(t.base).plus(t.tax),
        d('0'),
      );
      expect(sumBaseTax.equals(result.total)).toBe(true);
      expect(
        result.subtotal.minus(result.discountTotal).equals(result.total),
      ).toBe(true);
    },
  );

  it('A, D, G y L exigen autorización; B, C, E, F, H, I, J y K no', () => {
    const byName = Object.fromEntries(
      CASES.map((c) => [c.name, ok(calculateSale(inputOf(c)))]),
    );
    for (const name of ['A', 'D', 'G', 'L']) {
      expect(byName[name].requiresAuthorization, name).toBe(true);
    }
    for (const name of ['B', 'C', 'E', 'F', 'H', 'I', 'J', 'K']) {
      expect(byName[name].requiresAuthorization, name).toBe(false);
    }
  });

  it('exceedsLimit por partida: I (false, false), D (true), K (false)', () => {
    const exceeds = (name: string) =>
      ok(calculateSale(inputOf(CASES.find((c) => c.name === name)!))).lines.map(
        (l) => l.exceedsLimit,
      );
    expect(exceeds('I')).toEqual([false, false]);
    expect(exceeds('D')).toEqual([true]);
    expect(exceeds('K')).toEqual([false]);
  });
});

describe('calculateSale: límite de descuento (design §3.2 paso 9)', () => {
  it('K con global: IVA_16 0.04 × 1 y global 11 % guarda 0.00 y no exige autorización', () => {
    const result = ok(single('0.04', null, '11'));
    expect(result.discountTotal.toFixed(2)).toBe('0.00');
    expect(result.requiresAuthorization).toBe(false);
  });

  it('K en kg: IVA_16 10.00 × 0.004 con partida 12 % guarda 0.00 y no exige autorización', () => {
    const result = ok(
      calculateSale({
        limitPercent: d('10.00'),
        lines: [
          {
            line: 1,
            unitPrice: d('10.00'),
            quantity: d('0.004'),
            taxProfile: 'IVA_16',
            discount: { type: 'percent', value: d('12') },
          },
        ],
      }),
    );
    expect(result.lines[0].gross.toFixed(2)).toBe('0.04');
    expect(result.discountTotal.toFixed(2)).toBe('0.00');
    expect(result.requiresAuthorization).toBe(false);
  });

  it('L: el límite en monto no se redondea (10.00 sobre 99.95 → true)', () => {
    const result = ok(
      calculateSale({
        limitPercent: d('10.00'),
        lines: [
          {
            line: 1,
            unitPrice: d('99.95'),
            quantity: d('1'),
            taxProfile: 'IVA_16',
            discount: { type: 'amount', value: d('10.00') },
          },
        ],
      }),
    );
    expect(result.requiresAuthorization).toBe(true);
    expect(result.lines[0].exceedsLimit).toBe(true);
  });

  it('barrido 0.01 a 20.00: ninguna división entera del 10 % entre partida y global exige autorización', () => {
    for (let cents = 1; cents <= 2000; cents++) {
      const gross = (cents / 100).toFixed(2);
      for (let linePart = 0; linePart <= 10; linePart++) {
        const globalPart = 10 - linePart;
        const result = single(
          gross,
          linePart === 0 ? null : String(linePart),
          globalPart === 0 ? null : String(globalPart),
        );
        if (!result.ok) {
          // Con 0.01 y 10 % de partida el total sigue siendo > 0; nada aquí falla.
          throw new Error(
            `${gross} ${linePart}+${globalPart}: ${result.problem}`,
          );
        }
        if (result.requiresAuthorization) {
          throw new Error(
            `${gross} ${linePart}+${globalPart}: exige autorización`,
          );
        }
      }
    }
  });

  it('barrido con 10.01 % de partida: requiresAuthorization = descuento guardado > 0 (falso de 0.01 a 0.04)', () => {
    for (let cents = 1; cents <= 2000; cents++) {
      const gross = (cents / 100).toFixed(2);
      const result = ok(single(gross, '10.01', null));
      const saved = result.discountTotal.greaterThan(0);
      expect(result.requiresAuthorization, gross).toBe(saved);
      expect(saved, gross).toBe(cents >= 5);
      expectAuthorizationImpliesDiscount(result);
    }
  });
});

describe('calculateSale: errores', () => {
  const line = (
    unitPrice: string,
    discount?: { type: DiscountType; value: string },
  ) => ({
    line: 1,
    unitPrice: d(unitPrice),
    quantity: d('1'),
    taxProfile: 'IVA_16' as const,
    ...(discount ? { discount: discountOf(discount) } : {}),
  });

  it('invalid_discount: monto de partida mayor que el bruto (con su line)', () => {
    expect(
      calculateSale({
        limitPercent: d('10'),
        lines: [
          line('10.00'),
          { ...line('5.00', { type: 'amount', value: '5.01' }), line: 2 },
        ],
      }),
    ).toMatchObject({ ok: false, problem: 'invalid_discount', line: 2 });
  });

  it('invalid_discount: porcentaje fuera de (0, 100]', () => {
    expect(
      calculateSale({
        limitPercent: d('10'),
        lines: [line('10.00', { type: 'percent', value: '100.01' })],
      }),
    ).toMatchObject({ ok: false, problem: 'invalid_discount', line: 1 });
  });

  it('invalid_discount: global mayor que la suma de netos, sin line', () => {
    const result = calculateSale({
      limitPercent: d('10'),
      lines: [line('10.00', { type: 'amount', value: '4.00' })],
      globalDiscount: { type: 'amount', value: d('6.01') },
    });
    expect(result).toMatchObject({ ok: false, problem: 'invalid_discount' });
    expect(result).not.toHaveProperty('line');
  });

  it('invalid_discount: global con suma de netos 0', () => {
    expect(
      calculateSale({
        limitPercent: d('10'),
        lines: [line('10.00', { type: 'percent', value: '100' })],
        globalDiscount: { type: 'percent', value: d('5') },
      }),
    ).toMatchObject({ ok: false, problem: 'invalid_discount' });
  });

  it('invalid_sale_total: total 0 con descuento del 100 %', () => {
    expect(
      calculateSale({
        limitPercent: d('10'),
        lines: [line('10.00', { type: 'percent', value: '100' })],
      }),
    ).toEqual({
      ok: false,
      problem: 'invalid_sale_total',
      message: 'El total de la venta debe ser mayor que cero',
    });
  });

  it('invalid_sale_total: subtotal 9999999.99 × 9999999.999 con descuento del 100 % (se comprueba primero)', () => {
    expect(
      calculateSale({
        limitPercent: d('10'),
        lines: [
          {
            line: 1,
            unitPrice: d('9999999.99'),
            quantity: d('9999999.999'),
            taxProfile: 'IVA_16',
            discount: { type: 'percent', value: d('100') },
          },
        ],
      }),
    ).toEqual({
      ok: false,
      problem: 'invalid_sale_total',
      message: 'El importe de la venta supera el máximo permitido',
    });
  });

  it('invalid_sale_total: total mayor que 9999999.99', () => {
    expect(
      calculateSale({
        limitPercent: d('10'),
        lines: [
          {
            line: 1,
            unitPrice: d('5000000.00'),
            quantity: d('2'),
            taxProfile: 'IVA_16',
          },
        ],
      }),
    ).toMatchObject({ ok: false, problem: 'invalid_sale_total' });
    expect(
      ok(
        calculateSale({
          limitPercent: d('10'),
          lines: [{ ...line('9999999.99'), taxProfile: 'EXENTO' }],
        }),
      ).total.toFixed(2),
    ).toBe('9999999.99');
  });
});
