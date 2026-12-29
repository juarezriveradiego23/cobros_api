import { Prisma } from '../../../generated/prisma/client.js';
import {
  allocateCostResolution,
  parseUnitCost,
  resolvedUnitCost,
  planInbound,
  planInboundWithoutCost,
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

describe('existencias negativas y costo (tabla N1–N11 de design §12.2)', () => {
  const POS = {
    limit: 'on_hand',
    allowNegative: true,
    organizationAllowsNegative: true,
  } as const;
  /** Salida (venta o ajuste) como texto: existencia 3 decimales, costos 4 o null. */
  function outbound(
    before: CostBalance,
    quantity: string,
    options: Parameters<typeof planOutbound>[2] = POS,
  ) {
    const plan = planOutbound(before, d(quantity), options);
    if ('problem' in plan) {
      return { problem: plan.problem, available: plan.available.toFixed(3) };
    }
    return {
      onHand: plan.onHandAfter.toFixed(3),
      cost: plan.unitCost?.toFixed(4) ?? null,
      average: plan.averageCostAfter?.toFixed(4) ?? null,
    };
  }

  it('N1: 0 sin promedio, venta 2 → −2; costo null; promedio null', () => {
    expect(outbound(balance('0', null), '2')).toEqual({
      onHand: '-2.000',
      cost: null,
      average: null,
    });
  });

  it('N2: 10 a 12.0000, venta 12 → −2; costo 12.0000; promedio 12.0000', () => {
    expect(outbound(balance('10', '12.0000'), '12')).toEqual({
      onHand: '-2.000',
      cost: '12.0000',
      average: '12.0000',
    });
  });

  it('N3: −2 a 12.0000, entrada 5 a 15.0000 → 3; promedio 15.0000', () => {
    expect(inbound(balance('-2', '12.0000'), '5', '15.0000')).toEqual({
      onHand: '3.000',
      cost: '15.0000',
      average: '15.0000',
    });
  });

  it('N4: −2 sin promedio, entrada 5 a 12.0000 → 3; promedio 12.0000', () => {
    expect(inbound(balance('-2', null), '5', '12.0000')).toEqual({
      onHand: '3.000',
      cost: '12.0000',
      average: '12.0000',
    });
  });

  it('N5: −2 a 12.0000, entrada 5 sin costo → 3; costo 12.0000; promedio 12.0000', () => {
    expect(inbound(balance('-2', '12.0000'), '5', null)).toEqual({
      onHand: '3.000',
      cost: '12.0000',
      average: '12.0000',
    });
  });

  it('N6: −2 sin promedio, entrada 5 sin costo → unit_cost_required', () => {
    expect(planInbound(balance('-2', null), d('5'), null)).toEqual({
      problem: 'unit_cost_required',
    });
  });

  it('N7: −2 a 12.0000, conteo con contada 3 → diferencia +5 y entrada a 12.0000', () => {
    const before = balance('-2', '12.0000');
    const difference = d('3').minus(before.onHand);
    expect(difference.toFixed(3)).toBe('5.000');
    expect(inbound(before, difference.toFixed(), null)).toEqual({
      onHand: '3.000',
      cost: '12.0000',
      average: '12.0000',
    });
  });

  it('N8: −2 a 12.0000, ajuste de salida 1 → insufficient_stock (disponible −2)', () => {
    expect(outbound(balance('-2', '12.0000'), '1', NO_NEGATIVE)).toEqual({
      problem: 'insufficient_stock',
      available: '-2.000',
    });
  });

  it('N9: 8 a 12.0000, cancelación de 2 a 12.0000 → 10; promedio 12.0000', () => {
    expect(inbound(balance('8', '12.0000'), '2', '12.0000')).toEqual({
      onHand: '10.000',
      cost: '12.0000',
      average: '12.0000',
    });
  });

  it('N10: 3 a 15.0000, cancelación de N1 (2 sin costo) → 5; sin costo; promedio 15.0000', () => {
    const plan = planInboundWithoutCost(balance('3', '15.0000'), d('2'));
    expect({
      onHand: plan.onHandAfter.toFixed(3),
      cost: plan.unitCost,
      average: plan.averageCostAfter?.toFixed(4) ?? null,
    }).toEqual({ onHand: '5.000', cost: null, average: '15.0000' });
  });

  it('N10 sin promedio: la cancelación sin costo deja el promedio en null', () => {
    const plan = planInboundWithoutCost(balance('-2', null), d('2'));
    expect(plan.onHandAfter.toFixed(3)).toBe('0.000');
    expect(plan.averageCostAfter).toBeNull();
  });

  it('N11: −5 a 12.0000, cancelación de 2 a 10.0000 → −3; promedio 10.0000', () => {
    expect(inbound(balance('-5', '12.0000'), '2', '10.0000')).toEqual({
      onHand: '-3.000',
      cost: '10.0000',
      average: '10.0000',
    });
  });
});

describe('costo de lo vendido sin existencia (ejemplos A–F)', () => {
  const pending = (
    ...rows: [movementId: string, sequence: number, quantity: string][]
  ) =>
    rows.map(([movementId, sequence, quantity]) => ({
      movementId,
      sequence,
      pendingQuantity: d(quantity),
    }));
  /** Tramos como texto: cantidad 3 decimales, costo 4, importe 2. */
  function allocate(
    onHandBefore: string,
    quantity: string,
    unitCost: string,
    rows: ReturnType<typeof pending>,
  ) {
    return allocateCostResolution({
      onHandBefore: d(onHandBefore),
      quantity: d(quantity),
      unitCost: d(unitCost),
      pending: rows,
    }).map((a) => [
      a.movementId,
      a.quantity.toFixed(3),
      a.unitCost.toFixed(4),
      a.amount.toFixed(2),
    ]);
  }

  it('A: venta 3 → existencia inicial 10 a 12 → 3 a 12 (36.00); saldo 7 a 12, valor 84.00', () => {
    expect(allocate('-3', '10', '12.0000', pending(['v', 1, '3']))).toEqual([
      ['v', '3.000', '12.0000', '36.00'],
    ]);
    const after = inbound(balance('-3', null), '10', '12.0000');
    expect(after).toEqual({
      onHand: '7.000',
      cost: '12.0000',
      average: '12.0000',
    });
    expect(stockValue(d('7'), d('12.0000')).toFixed(2)).toBe('84.00');
    // Igualdad de valor: entradas − costo de lo vendido = saldo × promedio.
    expect(d('120.00').minus(d('36.00')).toFixed(2)).toBe('84.00');
  });

  it('B: venta 5 → 2 a 10 → 6 a 12: tramos 20.00 y 36.00; 11.2000 c/u', () => {
    const first = allocate('-5', '2', '10.0000', pending(['v', 1, '5']));
    expect(first).toEqual([['v', '2.000', '10.0000', '20.00']]);
    expect(inbound(balance('-5', null), '2', '10.0000')).toMatchObject({
      onHand: '-3.000',
      average: '10.0000',
    });
    const second = allocate('-3', '6', '12.0000', pending(['v', 1, '3']));
    expect(second).toEqual([['v', '3.000', '12.0000', '36.00']]);
    expect(inbound(balance('-3', '10.0000'), '6', '12.0000')).toMatchObject({
      onHand: '3.000',
      average: '12.0000',
    });
    expect(
      resolvedUnitCost([
        { quantity: d('2'), unitCost: d('10.0000') },
        { quantity: d('3'), unitCost: d('12.0000') },
      ])?.toFixed(4),
    ).toBe('11.2000');
    // 20 + 72 − 56 = 36.00 = 3 × 12.
    expect(d('92.00').minus(d('56.00')).toFixed(2)).toBe('36.00');
  });

  it('C: la corrección sin costo no resuelve: queda 1 a 10, pendiente 3', () => {
    expect(allocate('-5', '2', '10.0000', pending(['v', 1, '5']))).toEqual([
      ['v', '2.000', '10.0000', '20.00'],
    ]);
    // La entrada sin costo sale al promedio (no es costo del documento).
    expect(inbound(balance('-3', '10.0000'), '4', null)).toEqual({
      onHand: '1.000',
      cost: '10.0000',
      average: '10.0000',
    });
  });

  it('D: venta A 2, venta B 3 → entrada 4 a 12: A 2 y B 2 (FIFO), B pendiente 1', () => {
    expect(
      allocate('-5', '4', '12.0000', pending(['b', 2, '3'], ['a', 1, '2'])),
    ).toEqual([
      ['a', '2.000', '12.0000', '24.00'],
      ['b', '2.000', '12.0000', '24.00'],
    ]);
    expect(inbound(balance('-5', null), '4', '12.0000')).toMatchObject({
      onHand: '-1.000',
      average: '12.0000',
    });
  });

  it('E: A cancelada no cuenta: la entrada 10 a 12 costea solo B (3)', () => {
    // La cancelación de A entra sin costo: −5 + 2 = −3.
    const cancelled = planInboundWithoutCost(balance('-5', null), d('2'));
    expect(cancelled.onHandAfter.toFixed(3)).toBe('-3.000');
    expect(allocate('-3', '10', '12.0000', pending(['b', 2, '3']))).toEqual([
      ['b', '3.000', '12.0000', '36.00'],
    ]);
    expect(inbound(balance('-3', null), '10', '12.0000')).toMatchObject({
      onHand: '7.000',
      average: '12.0000',
    });
  });

  it('F: venta 3 → entrada 10 a 12 → cancelar: entra a 12; saldo 10 a 12', () => {
    const cost = resolvedUnitCost([{ quantity: d('3'), unitCost: d('12') }]);
    expect(cost?.toFixed(4)).toBe('12.0000');
    expect(inbound(balance('7', '12.0000'), '3', cost!.toFixed())).toEqual({
      onHand: '10.000',
      cost: '12.0000',
      average: '12.0000',
    });
  });

  it('la cobertura se limita por −Q0, por la cantidad y por el pendiente', () => {
    // −Q0 = 2 (otras 3 salieron con promedio, N2): solo 2.
    expect(allocate('-2', '10', '5.0000', pending(['v', 1, '5']))).toEqual([
      ['v', '2.000', '5.0000', '10.00'],
    ]);
    // q = 1.
    expect(allocate('-5', '1', '5.0000', pending(['v', 1, '5']))).toEqual([
      ['v', '1.000', '5.0000', '5.00'],
    ]);
    // Pendiente 2 de un negativo de 5.
    expect(allocate('-5', '10', '5.0000', pending(['v', 1, '2']))).toEqual([
      ['v', '2.000', '5.0000', '10.00'],
    ]);
  });

  it('sobre existencia ≥ 0 o sin pendientes no hay tramos', () => {
    expect(allocate('3', '10', '5.0000', pending(['v', 1, '2']))).toEqual([]);
    expect(allocate('0', '10', '5.0000', pending(['v', 1, '2']))).toEqual([]);
    expect(allocate('-3', '10', '5.0000', [])).toEqual([]);
    expect(
      allocate('-3', '10', '5.0000', pending(['v', 1, '0'], ['w', 2, '3'])),
    ).toEqual([['w', '3.000', '5.0000', '15.00']]);
  });

  it('importes a 2 decimales (ROUND_HALF_UP) y kg con 3 decimales', () => {
    expect(
      allocate('-1.255', '2', '10.0100', pending(['v', 1, '1.255'])),
    ).toEqual([['v', '1.255', '10.0100', '12.56']]);
  });

  it('resolvedUnitCost: 4 decimales y null sin tramos', () => {
    expect(resolvedUnitCost([])).toBeNull();
    expect(
      resolvedUnitCost([
        { quantity: d('1'), unitCost: d('10') },
        { quantity: d('2'), unitCost: d('10.01') },
      ])?.toFixed(4),
    ).toBe('10.0067');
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
