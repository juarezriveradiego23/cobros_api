import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';
import {
  calculatePurchase,
  type PurchaseDiscountType,
} from './purchase-calculator.js';
import { receiptAmounts, type ReceiptLineInput } from './receipt-amounts.js';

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
interface ReceiptCase {
  name: string;
  line: CaseLine;
  received: string[];
  expected: {
    gross: string;
    discount: string;
    net: string;
    tax: string;
    total: string;
  }[];
}

// Casos compartidos con Flutter (test/fixtures/purchase_cases.json, bytes idénticos).
const RECEIPTS = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, 'purchase-cases.json'), 'utf8'),
  ) as { version: number; receipts: ReceiptCase[] }
).receipts;

/** La partida de la orden como queda guardada (S y D de la calculadora). */
function orderLine(line: {
  quantity: Prisma.Decimal;
  unitCost: Prisma.Decimal;
  taxProfile: TaxProfile;
  discount?: { type: PurchaseDiscountType; value: Prisma.Decimal };
}): ReceiptLineInput {
  // Una partida fija evita invalid_purchase_total con bonificaciones.
  const result = calculatePurchase([
    { line: 1, ...line },
    { line: 2, quantity: d('1'), unitCost: d('1'), taxProfile: 'IVA_16' },
  ]);
  if (!result.ok) {
    throw new Error(`${result.problem}: ${result.message}`);
  }
  return {
    quantity: line.quantity,
    unitCost: line.unitCost,
    taxProfile: line.taxProfile,
    discountType: line.discount?.type ?? null,
    discountValue: line.discount?.value ?? null,
    grossAmount: result.lines[0].grossAmount,
    discountAmount: result.lines[0].discountAmount,
  };
}

describe('receiptAmounts (design de compras §7.4, D8)', () => {
  it('el JSON trae P-E, P-F y P-H', () => {
    expect(RECEIPTS.map((c) => c.name)).toEqual(['P-E', 'P-F', 'P-H']);
  });

  for (const c of RECEIPTS) {
    it(`${c.name}: cadenas exactas por recepción`, () => {
      const line = orderLine({
        quantity: d(c.line.quantity),
        unitCost: d(c.line.unitCost),
        taxProfile: c.line.taxProfile,
        discount: c.line.discount
          ? { type: c.line.discount.type, value: d(c.line.discount.value) }
          : undefined,
      });
      let before = d('0');
      const actual = c.received.map((q) => {
        const amounts = receiptAmounts(line, before, d(q));
        before = before.plus(q);
        return {
          gross: amounts.grossAmount.toFixed(2),
          discount: amounts.discountAmount.toFixed(2),
          net: amounts.netAmount.toFixed(2),
          tax: amounts.taxAmount.toFixed(2),
          total: amounts.totalAmount.toFixed(2),
        };
      });
      expect(actual).toEqual(c.expected);
    });
  }

  it('cantidades fuera de rango (0, más de lo pedido) son un bug: Error', () => {
    const line = orderLine({
      quantity: d('2'),
      unitCost: d('10'),
      taxProfile: 'IVA_16',
    });
    expect(() => receiptAmounts(line, d('0'), d('0'))).toThrow(Error);
    expect(() => receiptAmounts(line, d('1'), d('2'))).toThrow(Error);
  });

  it('propiedad (200 secuencias, semilla fija): importes ≥ 0 y al completar Σ S = S y Σ D = D', () => {
    const random = mulberry32(7_2026);
    const int = (min: number, max: number) =>
      min + Math.floor(random() * (max - min + 1));
    const profiles: TaxProfile[] = ['IVA_16', 'IVA_8', 'IVA_0', 'EXENTO'];
    for (let i = 0; i < 200; i++) {
      const precision = int(0, 3);
      const units = int(1, 5_000);
      const step = 10 ** (3 - precision);
      const quantity = d(String(units)).div(10 ** precision);
      const unitCost =
        random() < 0.5
          ? d(String(int(1, 200))).div(10_000)
          : d(String(int(1, 9_999_999))).div(10_000);
      const kind = int(0, 2);
      let discount:
        { type: PurchaseDiscountType; value: Prisma.Decimal } | undefined;
      if (kind === 1) {
        discount = {
          type: 'percent',
          value: d(String(int(1, 10_000))).div(100),
        };
      } else if (kind === 2) {
        const gross = quantity.times(unitCost).toDecimalPlaces(2, 4);
        if (gross.greaterThan(0)) {
          discount = {
            type: 'amount',
            value: d(String(int(1, Number(gross.times(100).toFixed(0))))).div(
              100,
            ),
          };
        }
      }
      const line = orderLine({
        quantity,
        unitCost,
        taxProfile: profiles[int(0, 3)],
        discount,
      });
      // Parte la cantidad (en milésimas) en recepciones al azar.
      let remaining = units * step;
      let before = d('0');
      let gross = d('0');
      let disc = d('0');
      while (remaining > 0) {
        const take = Math.min(remaining, step * int(1, Math.max(1, units / 3)));
        remaining -= take;
        const received = d(String(take)).div(1000);
        const amounts = receiptAmounts(line, before, received);
        before = before.plus(received);
        for (const value of [
          amounts.grossAmount,
          amounts.discountAmount,
          amounts.netAmount,
          amounts.taxAmount,
          amounts.totalAmount,
        ]) {
          expect(value.isNegative(), JSON.stringify(line)).toBe(false);
        }
        gross = gross.plus(amounts.grossAmount);
        disc = disc.plus(amounts.discountAmount);
      }
      expect(gross.toFixed(2)).toBe(line.grossAmount.toFixed(2));
      expect(disc.toFixed(2)).toBe(line.discountAmount.toFixed(2));
    }
  });
});
