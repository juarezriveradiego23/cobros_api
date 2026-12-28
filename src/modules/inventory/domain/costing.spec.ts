import { Prisma } from '../../../generated/prisma/client.js';
import {
  parseUnitCost,
  planInbound,
  planOutbound,
  planRelease,
  planReserve,
  shortageValue,
  stockValue,
  type CostBalance,
} from './costing.js';

const d = (value: string) => new Prisma.Decimal(value);

function balance(
  onHand: string,
  averageCost: string | null,
  reservedQuantity = '0',
): CostBalance {
  return {
    onHand: d(onHand),
    reservedQuantity: d(reservedQuantity),
    averageCost: averageCost === null ? null : d(averageCost),
  };
}

/** Promedio y costo del movimiento como texto de 4 decimales. */
function inbound(
  before: CostBalance,
  quantity: string,
  cost: string | null,
): { average: string; cost: string; onHand: string } {
  const plan = planInbound(before, d(quantity), cost === null ? null : d(cost));
  if ('problem' in plan) {
    throw new Error(plan.problem);
  }
  return {
    average: plan.averageCostAfter.toFixed(4),
    cost: plan.unitCost.toFixed(4),
    onHand: plan.onHandAfter.toFixed(3),
  };
}

const NO_NEGATIVE = {
  limit: 'on_hand',
  allowNegative: false,
  organizationAllowsNegative: false,
} as const;

describe('costo promedio ponderado (tabla de §5.2)', () => {
  it('1: 10 pza a 12 + 5 a 15 → 13.0000', () => {
    expect(inbound(balance('10', '12.0000'), '5', '15.0000')).toEqual({
      average: '13.0000',
      cost: '15.0000',
      onHand: '15.000',
    });
  });

  it('2: 3 pza a 10 + 4 a 11 → 10.5714', () => {
    expect(inbound(balance('3', '10.0000'), '4', '11.0000')).toMatchObject({
      average: '10.5714',
      cost: '11.0000',
    });
  });

  it('3: 1 pza a 10 + 2 a 10.01 → 10.0067', () => {
    expect(inbound(balance('1', '10.0000'), '2', '10.0100')).toMatchObject({
      average: '10.0067',
      cost: '10.0100',
    });
  });

  it('4: 2.500 kg a 80 + 1.250 kg a 92 → 84.0000', () => {
    expect(inbound(balance('2.500', '80.0000'), '1.250', '92.0000')).toEqual({
      average: '84.0000',
      cost: '92.0000',
      onHand: '3.750',
    });
  });

  it('5: saldo en 0 con promedio 9 + 6 a 7.5 → 7.5000', () => {
    expect(inbound(balance('0', '9.0000'), '6', '7.5000')).toMatchObject({
      average: '7.5000',
      cost: '7.5000',
    });
  });

  it('6: 7 pza a 10.5714, salida 2 → promedio 10.5714 y costo 10.5714', () => {
    const plan = planOutbound(balance('7', '10.5714'), d('2'), NO_NEGATIVE);
    if ('problem' in plan) throw new Error(plan.problem);
    expect(plan.averageCostAfter?.toFixed(4)).toBe('10.5714');
    expect(plan.unitCost?.toFixed(4)).toBe('10.5714');
    expect(plan.onHandAfter.toFixed(3)).toBe('5.000');
  });

  it('7: destino 3 pza a 12 + transferencia 2 a 10.5714 → 11.4286', () => {
    expect(inbound(balance('3', '12.0000'), '2', '10.5714')).toMatchObject({
      average: '11.4286',
      cost: '10.5714',
    });
  });

  it('8: 10 pza a 12 + 2 sin costo → 12.0000 al promedio', () => {
    expect(inbound(balance('10', '12.0000'), '2', null)).toMatchObject({
      average: '12.0000',
      cost: '12.0000',
    });
  });

  it('9: sin promedio + 5 sin costo → unit_cost_required', () => {
    expect(planInbound(balance('0', null), d('5'), null)).toEqual({
      problem: 'unit_cost_required',
    });
  });

  it('10: empate 0.00015 → 0.0002 (ROUND_HALF_UP)', () => {
    expect(inbound(balance('3', '0.0001'), '3', '0.0002')).toMatchObject({
      average: '0.0002',
      cost: '0.0002',
    });
  });

  it('sin promedio y con costo: el promedio es el costo capturado', () => {
    expect(inbound(balance('0', null), '5', '12.3400')).toMatchObject({
      average: '12.3400',
      cost: '12.3400',
    });
  });

  it('saldos grandes sin pérdida (9999999999.999 × 9999999.9999)', () => {
    // Q·P = 99999999998990000.0000001: 24 dígitos significativos.
    expect(stockValue(d('9999999999.999'), d('9999999.9999')).toFixed(2)).toBe(
      '99999999998990000.00',
    );
    // Misma entrada al mismo costo: el promedio no se mueve.
    expect(
      inbound(
        balance('9999999999.999', '9999999.9999'),
        '0.001',
        '9999999.9999',
      ),
    ).toMatchObject({ average: '9999999.9999' });
    // (Q·P + 0) / (Q + 0.001) = 9999999.99989899999999… → 9999999.9999.
    expect(
      inbound(balance('9999999999.999', '9999999.9999'), '0.001', '0'),
    ).toMatchObject({ average: '9999999.9999', onHand: '10000000000.000' });
  });
});

describe('valores (2 decimales)', () => {
  it('1 × 10.5714 = 10.57; 6 × 10.5714 = 63.43; 12.500 × 28.3000 = 353.75', () => {
    expect(shortageValue(d('1'), d('10.5714')).toFixed(2)).toBe('10.57');
    expect(stockValue(d('6'), d('10.5714')).toFixed(2)).toBe('63.43');
    expect(stockValue(d('12.500'), d('28.3000')).toFixed(2)).toBe('353.75');
  });

  it('sin promedio el valor es 0.00', () => {
    expect(stockValue(d('5'), null).toFixed(2)).toBe('0.00');
  });
});

describe('planOutbound (§5.3)', () => {
  it("limit 'on_hand': rechaza si la existencia quedaría negativa", () => {
    expect(planOutbound(balance('5', '10'), d('6'), NO_NEGATIVE)).toEqual({
      problem: 'insufficient_stock',
      available: d('5'),
    });
    const ok = planOutbound(balance('5', '10', '4'), d('5'), NO_NEGATIVE);
    expect('problem' in ok).toBe(false);
  });

  it("limit 'available': rechaza si pasa de existencia − reservado", () => {
    const options = { ...NO_NEGATIVE, limit: 'available' } as const;
    const rejected = planOutbound(balance('10', '10', '7'), d('4'), options);
    expect(rejected).toEqual({
      problem: 'insufficient_stock',
      available: d('3'),
    });
    const ok = planOutbound(balance('10', '10', '7'), d('3'), options);
    expect('problem' in ok).toBe(false);
  });

  it.each([
    [false, false, true],
    [true, false, true],
    [false, true, true],
    [true, true, false],
  ] as const)(
    'allowNegative=%s × flag=%s → rechaza=%s',
    (allowNegative, organizationAllowsNegative, rejects) => {
      const plan = planOutbound(balance('2', '10.0000'), d('5'), {
        limit: 'on_hand',
        allowNegative,
        organizationAllowsNegative,
      });
      expect('problem' in plan).toBe(rejects);
      if (!('problem' in plan)) {
        expect(plan.onHandAfter.toFixed(3)).toBe('-3.000');
        expect(plan.unitCost?.toFixed(4)).toBe('10.0000');
      }
    },
  );

  it("con negativos permitidos, limit 'available' sigue rechazando", () => {
    const plan = planOutbound(balance('2', '10'), d('5'), {
      limit: 'available',
      allowNegative: true,
      organizationAllowsNegative: true,
    });
    expect('problem' in plan).toBe(true);
  });

  it('existencia en 0 conserva el promedio; sin promedio el costo es null', () => {
    const plan = planOutbound(balance('2', '9.0000'), d('2'), NO_NEGATIVE);
    if ('problem' in plan) throw new Error(plan.problem);
    expect(plan.onHandAfter.isZero()).toBe(true);
    expect(plan.averageCostAfter?.toFixed(4)).toBe('9.0000');
    const negative = planOutbound(balance('0', null), d('1'), {
      limit: 'on_hand',
      allowNegative: true,
      organizationAllowsNegative: true,
    });
    if ('problem' in negative) throw new Error(negative.problem);
    expect(negative.unitCost).toBeNull();
  });
});

describe('reservas (§5.4)', () => {
  it('reserve: hasta el disponible', () => {
    expect(planReserve(balance('10', null, '3'), d('7'))).toEqual({
      reservedQuantity: d('10'),
    });
    expect(planReserve(balance('10', null, '3'), d('8'))).toEqual({
      problem: 'insufficient_stock',
      available: d('7'),
    });
  });

  it('release: no baja de 0', () => {
    expect(planRelease(balance('10', null, '3'), d('2'))).toEqual({
      reservedQuantity: d('1'),
    });
    expect(
      planRelease(balance('10', null, '3'), d('5')).reservedQuantity.isZero(),
    ).toBe(true);
  });
});

describe('parseUnitCost', () => {
  it.each(['0', '12', '12.5', '12.5000', '9999999.9999'])('acepta %j', (v) => {
    expect(parseUnitCost(v)?.equals(d(v))).toBe(true);
  });

  it.each([12.5, '12.12345', '-1', '01', '10000000', 'abc', null])(
    'rechaza %j',
    (v) => {
      expect(parseUnitCost(v)).toBeUndefined();
    },
  );
});
