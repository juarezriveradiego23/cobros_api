import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';
import {
  calculatePurchase,
  type PurchaseCalc,
  type PurchaseDiscountType,
  type PurchaseLineInput,
} from './purchase-calculator.js';

const d = (value: string) => new Prisma.Decimal(value);

/** PRNG determinista (mulberry32): la misma semilla da la misma secuencia. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface CaseLine {
  quantity: string;
  unitCost: string;
  taxProfile: TaxProfile;
  discount?: { type: PurchaseDiscountType; value: string };
}
interface OrderCase {
  name: string;
  lines: CaseLine[];
  expected?: {
    lines: {
      gross: string;
      discount: string;
      net: string;
      tax: string;
      total: string;
      inventoryUnitCost: string;
    }[];
    subtotal: string;
    discountTotal: string;
    taxTotal: string;
    total: string;
    taxDetails: { taxProfile: TaxProfile; base: string; tax: string }[];
  };
  expectedError?: string;
  expectedErrorLine?: number;
}

// Casos compartidos con Flutter (test/fixtures/purchase_cases.json, bytes idénticos).
const ORDERS = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, 'purchase-cases.json'), 'utf8'),
  ) as { version: number; orders: OrderCase[] }
).orders;

const inputOf = (lines: CaseLine[]): PurchaseLineInput[] =>
  lines.map((line, i) => ({
    line: i + 1,
    quantity: d(line.quantity),
    unitCost: d(line.unitCost),
    taxProfile: line.taxProfile,
    discount: line.discount
      ? { type: line.discount.type, value: d(line.discount.value) }
      : undefined,
  }));

function ok(result: PurchaseCalc) {
  if (!result.ok) {
    throw new Error(`${result.problem}: ${result.message}`);
  }
  return result;
}

describe('calculatePurchase (design de compras §7)', () => {
  it('el JSON trae los casos de requirements y del diseño', () => {
    expect(ORDERS.map((c) => c.name)).toEqual([
      'P-A',
      'P-B',
      'P-C',
      'P-D',
      'P-G',
      'P-I',
      'P-I-descuento',
      'P-J',
      'P-J-monto',
    ]);
  });

  for (const c of ORDERS.filter((o) => o.expected)) {
    it(`${c.name}: cadenas exactas`, () => {
      const result = ok(calculatePurchase(inputOf(c.lines)));
      const expected = c.expected!;
      expect(
        result.lines.map((l) => ({
          gross: l.grossAmount.toFixed(2),
          discount: l.discountAmount.toFixed(2),
          net: l.netAmount.toFixed(2),
          tax: l.taxAmount.toFixed(2),
          total: l.totalAmount.toFixed(2),
          inventoryUnitCost: l.inventoryUnitCost.toFixed(4),
        })),
      ).toEqual(expected.lines);
      expect({
        subtotal: result.subtotal.toFixed(2),
        discountTotal: result.discountTotal.toFixed(2),
        taxTotal: result.taxTotal.toFixed(2),
        total: result.total.toFixed(2),
        taxDetails: result.taxDetails.map((t) => ({
          taxProfile: t.taxProfile,
          base: t.base.toFixed(2),
          tax: t.tax.toFixed(2),
        })),
      }).toEqual({
        subtotal: expected.subtotal,
        discountTotal: expected.discountTotal,
        taxTotal: expected.taxTotal,
        total: expected.total,
        taxDetails: expected.taxDetails,
      });
      // Por construcción: subtotal − descuento + IVA = total.
      expect(
        result.subtotal
          .minus(result.discountTotal)
          .plus(result.taxTotal)
          .toFixed(2),
      ).toBe(expected.total);
    });
  }

  for (const c of ORDERS.filter((o) => o.expectedError)) {
    it(`${c.name}: ${c.expectedError}`, () => {
      const result = calculatePurchase(inputOf(c.lines));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.problem).toBe(c.expectedError);
        expect('line' in result ? result.line : undefined).toBe(
          c.expectedErrorLine,
        );
        expect(result.message).toBeTruthy();
      }
    });
  }

  it('tasas por perfil: IVA_0 y EXENTO separados, con tasa 0', () => {
    const result = ok(
      calculatePurchase(inputOf(ORDERS.find((c) => c.name === 'P-A')!.lines)),
    );
    expect(result.lines.map((l) => l.taxRate.toFixed(2))).toEqual([
      '0.16',
      '0.00',
      '0.08',
      '0.00',
    ]);
    expect(result.taxDetails.map((t) => t.taxProfile)).toEqual([
      'IVA_16',
      'IVA_8',
      'IVA_0',
      'EXENTO',
    ]);
  });

  it('descuento en % fuera de rango e importe negativo o cero → invalid_discount con line', () => {
    for (const discount of [
      { type: 'percent' as const, value: d('100.01') },
      { type: 'percent' as const, value: d('0') },
      { type: 'amount' as const, value: d('0') },
    ]) {
      const result = calculatePurchase([
        { line: 1, quantity: d('1'), unitCost: d('5'), taxProfile: 'IVA_16' },
        {
          line: 2,
          quantity: d('1'),
          unitCost: d('5'),
          taxProfile: 'IVA_16',
          discount,
        },
      ]);
      expect(result).toMatchObject({
        ok: false,
        problem: 'invalid_discount',
        line: 2,
      });
    }
  });

  it('total del documento > 9 999 999.99 → purchase_amount_out_of_range sin line', () => {
    const result = calculatePurchase([
      {
        line: 1,
        quantity: d('1'),
        unitCost: d('9000000'),
        taxProfile: 'EXENTO',
      },
      {
        line: 2,
        quantity: d('1'),
        unitCost: d('1000000'),
        taxProfile: 'EXENTO',
      },
    ]);
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ problem: 'purchase_amount_out_of_range' });
    expect('line' in result && result.line).toBeFalsy();
  });

  it('T de una partida > 9 999 999.99 → purchase_amount_out_of_range con line', () => {
    const result = calculatePurchase([
      {
        line: 1,
        quantity: d('1'),
        unitCost: d('9000000'),
        taxProfile: 'IVA_16',
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      problem: 'purchase_amount_out_of_range',
      line: 1,
    });
  });

  it('sin descuento u = c exacto', () => {
    const result = ok(
      calculatePurchase([
        {
          line: 1,
          quantity: d('0.007'),
          unitCost: d('1234.5678'),
          taxProfile: 'IVA_8',
        },
      ]),
    );
    expect(result.lines[0].inventoryUnitCost.toFixed(4)).toBe('1234.5678');
  });

  it('propiedad (500 partidas, semilla fija): u ≥ 0, u ≤ c y u = 0.0000 siempre que N = 0.00 (D9, RN-12)', () => {
    const random = mulberry32(20261229);
    const int = (min: number, max: number) =>
      min + Math.floor(random() * (max - min + 1));
    const profiles: TaxProfile[] = ['IVA_16', 'IVA_8', 'IVA_0', 'EXENTO'];
    let bonuses = 0;
    for (let i = 0; i < 500; i++) {
      const precision = int(0, 3);
      // ≤ 5 000 × 999.9999 con IVA: dentro de los límites de importe.
      const quantity = d(String(int(1, 5_000))).div(10 ** precision);
      // La mitad con costos de milésimas, donde S redondea más.
      const unitCost =
        random() < 0.5
          ? d(String(int(1, 200))).div(10_000)
          : d(String(int(1, 9_999_999))).div(10_000);
      const gc = BigInt(
        quantity.times(unitCost).toDecimalPlaces(2, 4).times(100).toFixed(0),
      );
      const kind = int(0, 3);
      const discount =
        kind === 1
          ? {
              type: 'percent' as const,
              value: d(String(int(1, 10_000))).div(100),
            }
          : kind === 2 && gc > 0n
            ? {
                type: 'amount' as const,
                value: d(String(int(1, Number(gc)))).div(100),
              }
            : kind === 3
              ? { type: 'percent' as const, value: d('100') }
              : undefined;
      const line: PurchaseLineInput = {
        line: 1,
        quantity,
        unitCost,
        taxProfile: profiles[int(0, 3)],
        discount,
      };
      // Una segunda partida fija evita invalid_purchase_total con N = 0.
      const result = calculatePurchase([
        line,
        { line: 2, quantity: d('1'), unitCost: d('1'), taxProfile: 'IVA_16' },
      ]);
      expect(result.ok, JSON.stringify(line)).toBe(true);
      if (!result.ok) {
        continue;
      }
      const calc = result.lines[0];
      expect(calc.inventoryUnitCost.isNegative()).toBe(false);
      expect(calc.inventoryUnitCost.lessThanOrEqualTo(unitCost)).toBe(true);
      if (calc.netAmount.isZero()) {
        bonuses += 1;
        expect(calc.inventoryUnitCost.toFixed(4)).toBe('0.0000');
      } else {
        expect(calc.inventoryUnitCost.toFixed(4)).toBe(
          quantity
            .times(unitCost)
            .minus(calc.discountAmount)
            .div(quantity)
            .toDecimalPlaces(4, 4)
            .toFixed(4),
        );
      }
    }
    expect(bonuses).toBeGreaterThan(0);
  });
});
