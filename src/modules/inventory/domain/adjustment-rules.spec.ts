import { Prisma } from '../../../generated/prisma/client.js';
import {
  adjustmentItemProblem,
  adjustmentMovement,
  admitsUnitCost,
  keepPreviousCosts,
  planCount,
} from './adjustment-rules.js';

const d = (value: string) => new Prisma.Decimal(value);

describe('adjustmentItemProblem (tabla de motivos de §5.5)', () => {
  describe('physical_count', () => {
    it('acepta countedQuantity, con o sin unitCost', () => {
      expect(
        adjustmentItemProblem('physical_count', { countedQuantity: '8' }, 1),
      ).toBeNull();
      expect(
        adjustmentItemProblem(
          'physical_count',
          { countedQuantity: '0', unitCost: '10' },
          1,
        ),
      ).toBeNull();
    });

    it('exige countedQuantity', () => {
      expect(adjustmentItemProblem('physical_count', {}, 3)).toBe(
        'Partida 3: el motivo conteo físico requiere countedQuantity',
      );
    });

    it.each(['quantity', 'direction'] as const)('prohíbe %s', (field) => {
      expect(
        adjustmentItemProblem(
          'physical_count',
          {
            countedQuantity: '1',
            [field]: field === 'direction' ? 'inbound' : '1',
          },
          2,
        ),
      ).toBe(`Partida 2: el motivo conteo físico no admite ${field}`);
    });
  });

  describe.each([
    ['shrinkage', 'merma'],
    ['damage', 'daño'],
    ['expiry', 'caducidad'],
  ] as const)('%s', (reason, label) => {
    it('acepta solo quantity', () => {
      expect(adjustmentItemProblem(reason, { quantity: '2' }, 1)).toBeNull();
    });

    it('exige quantity', () => {
      expect(adjustmentItemProblem(reason, { quantity: null }, 4)).toBe(
        `Partida 4: el motivo ${label} requiere quantity`,
      );
    });

    it.each([
      ['direction', 'outbound'],
      ['countedQuantity', '1'],
      ['unitCost', '10'],
    ] as const)('prohíbe %s', (field, value) => {
      expect(
        adjustmentItemProblem(reason, { quantity: '1', [field]: value }, 1),
      ).toBe(`Partida 1: el motivo ${label} no admite ${field}`);
    });
  });

  describe('initial_stock', () => {
    it('acepta quantity + unitCost', () => {
      expect(
        adjustmentItemProblem(
          'initial_stock',
          { quantity: '5', unitCost: '12.0000' },
          1,
        ),
      ).toBeNull();
    });

    it.each(['quantity', 'unitCost'] as const)('exige %s', (field) => {
      const item = { quantity: '5', unitCost: '12', [field]: undefined };
      expect(adjustmentItemProblem('initial_stock', item, 1)).toBe(
        `Partida 1: el motivo existencia inicial requiere ${field}`,
      );
    });

    it.each([
      ['direction', 'inbound'],
      ['countedQuantity', '5'],
    ] as const)('prohíbe %s', (field, value) => {
      expect(
        adjustmentItemProblem(
          'initial_stock',
          { quantity: '5', unitCost: '1', [field]: value },
          1,
        ),
      ).toBe(`Partida 1: el motivo existencia inicial no admite ${field}`);
    });
  });

  describe('correction', () => {
    it('acepta entrada con o sin costo y salida sin costo', () => {
      expect(
        adjustmentItemProblem(
          'correction',
          { quantity: '1', direction: 'inbound' },
          1,
        ),
      ).toBeNull();
      expect(
        adjustmentItemProblem(
          'correction',
          { quantity: '1', direction: 'inbound', unitCost: '3' },
          1,
        ),
      ).toBeNull();
      expect(
        adjustmentItemProblem(
          'correction',
          { quantity: '1', direction: 'outbound' },
          1,
        ),
      ).toBeNull();
    });

    it.each(['quantity', 'direction'] as const)('exige %s', (field) => {
      const item = { quantity: '1', direction: 'inbound', [field]: undefined };
      expect(adjustmentItemProblem('correction', item, 5)).toBe(
        `Partida 5: el motivo corrección requiere ${field}`,
      );
    });

    it('prohíbe countedQuantity', () => {
      expect(
        adjustmentItemProblem(
          'correction',
          { quantity: '1', direction: 'inbound', countedQuantity: '1' },
          1,
        ),
      ).toBe('Partida 1: el motivo corrección no admite countedQuantity');
    });

    it('prohíbe unitCost en una salida', () => {
      expect(
        adjustmentItemProblem(
          'correction',
          { quantity: '1', direction: 'outbound', unitCost: '3' },
          6,
        ),
      ).toBe('Partida 6: una corrección de salida no admite unitCost');
    });
  });
});

describe('admitsUnitCost', () => {
  it.each([
    ['physical_count', undefined, true],
    ['initial_stock', undefined, true],
    ['correction', 'inbound', true],
    ['correction', 'outbound', false],
    ['shrinkage', undefined, false],
    ['damage', undefined, false],
    ['expiry', undefined, false],
  ] as const)('%s %s → %s', (reason, direction, expected) => {
    expect(admitsUnitCost(reason, direction)).toBe(expected);
  });
});

describe('keepPreviousCosts (NIT-1)', () => {
  const A = '0190d0c0-0000-7000-8000-00000000000a';
  const B = '0190d0c0-0000-7000-8000-00000000000b';
  const previous = new Map([[A, '12.5']]);

  it('la partida sin unitCost conserva el costo previo de su variante (sin importar mayúsculas)', () => {
    expect(
      keepPreviousCosts(
        'physical_count',
        [
          { variantId: A.toUpperCase(), countedQuantity: '8' },
          { variantId: B, countedQuantity: '1' },
        ],
        previous,
      ),
    ).toEqual([
      { variantId: A.toUpperCase(), countedQuantity: '8', unitCost: '12.5' },
      { variantId: B, countedQuantity: '1' },
    ]);
  });

  it('cubre initial_stock y la corrección de entrada; null cuenta como ausente', () => {
    expect(
      keepPreviousCosts(
        'initial_stock',
        [{ variantId: A, quantity: '1', unitCost: null }],
        previous,
      ),
    ).toEqual([{ variantId: A, quantity: '1', unitCost: '12.5' }]);
    expect(
      keepPreviousCosts(
        'correction',
        [{ variantId: A, quantity: '1', direction: 'inbound' }],
        previous,
      ),
    ).toEqual([
      { variantId: A, quantity: '1', direction: 'inbound', unitCost: '12.5' },
    ]);
  });

  it('descarta el costo si el motivo o la dirección nuevos no lo admiten', () => {
    const outbound = { variantId: A, quantity: '1', direction: 'outbound' };
    expect(keepPreviousCosts('correction', [outbound], previous)).toEqual([
      outbound,
    ]);
    const damage = { variantId: A, quantity: '1' };
    expect(keepPreviousCosts('damage', [damage], previous)).toEqual([damage]);
  });

  it('no reemplaza un unitCost que ya trae la partida', () => {
    const item = { variantId: A, quantity: '1', unitCost: '3' };
    expect(keepPreviousCosts('initial_stock', [item], previous)).toEqual([
      item,
    ]);
  });
});

describe('adjustmentMovement', () => {
  it.each([
    ['shrinkage', undefined, 'outbound', 'adjustment_out'],
    ['damage', undefined, 'outbound', 'adjustment_out'],
    ['expiry', undefined, 'outbound', 'adjustment_out'],
    ['initial_stock', undefined, 'inbound', 'initial_stock'],
    ['correction', 'inbound', 'inbound', 'adjustment_in'],
    ['correction', 'outbound', 'outbound', 'adjustment_out'],
  ] as const)('%s %s → %s %s', (reason, direction, expectedDirection, type) => {
    expect(adjustmentMovement(reason, direction)).toEqual({
      direction: expectedDirection,
      type,
    });
  });
});

describe('planCount', () => {
  it('10 → 8: salida de 2', () => {
    const plan = planCount(d('10'), d('8'), 1);
    expect(plan).toEqual({
      difference: d('-2'),
      direction: 'outbound',
      quantity: d('2'),
    });
  });

  it('10 → 12: entrada de 2', () => {
    expect(planCount(d('10'), d('12'), 1)).toEqual({
      difference: d('2'),
      direction: 'inbound',
      quantity: d('2'),
    });
  });

  it('10 → 10: sin línea', () => {
    const plan = planCount(d('10'), d('10'), 1);
    expect(plan).toEqual({
      difference: d('0'),
      direction: null,
      quantity: null,
    });
  });

  it('esperada 10000000.000 y contada 0: la baja supera el máximo', () => {
    expect(planCount(d('10000000.000'), d('0'), 7)).toEqual({
      problem:
        'Partida 7: la diferencia supera 9,999,999.999; registra la baja con varios ajustes de salida',
    });
  });

  it('esperada 10000000.000 y contada 1: baja de 9,999,999.000 válida', () => {
    const plan = planCount(d('10000000.000'), d('1'), 1);
    if ('problem' in plan) throw new Error(plan.problem);
    expect(plan.direction).toBe('outbound');
    expect(plan.quantity?.toFixed(3)).toBe('9999999.000');
  });
});
