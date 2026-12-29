import { Prisma } from '../../generated/prisma/client.js';
import {
  toAdjustmentDetail,
  toKardexEntry,
  toOperationResult,
  toStockEntry,
  toStockRow,
  toTransferDetail,
  type AdjustmentItemRow,
  type AdjustmentRow,
  type MovementRow,
  type TransferRow,
} from './inventory-mappers.js';

const d = (value: string) => new Prisma.Decimal(value);
const NOW = new Date('2026-12-23T18:00:00.000Z');

const variant = (precision: number, symbol = precision ? 'kg' : 'pza') => ({
  id: 'v1',
  name: 'Única',
  sku: 'REF-600',
  isActive: true,
  product: {
    id: 'p1',
    name: 'Refresco',
    isActive: true,
    unit: { symbol, precision },
  },
});

function item(overrides: Partial<AdjustmentItemRow> = {}): AdjustmentItemRow {
  return {
    id: 'i1',
    lineNumber: 1,
    variantId: 'v1',
    direction: 'outbound',
    quantity: d('1.5'),
    countedQuantity: null,
    expectedQuantity: null,
    difference: null,
    unitCost: null,
    variant: variant(0),
    ...overrides,
  };
}

function adjustment(overrides: Partial<AdjustmentRow> = {}): AdjustmentRow {
  return {
    id: 'a1',
    folio: 'AJ-000001',
    reason: 'shrinkage',
    status: 'draft',
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
    appliedAt: null,
    cancelledAt: null,
    warehouse: {
      id: 'w1',
      code: 'principal',
      name: 'Principal',
      isActive: true,
    },
    createdBy: { id: 'u1', username: 'admin' },
    appliedBy: null,
    cancelledBy: null,
    items: [item()],
    ...overrides,
  };
}

const movement = (overrides: Partial<MovementRow> = {}): MovementRow => ({
  id: 'm1',
  variantId: 'v1',
  warehouseId: 'w1',
  sequence: 3,
  type: 'adjustment_in',
  quantity: d('1.25'),
  unitCost: d('92'),
  onHandAfter: d('3.75'),
  averageCostAfter: d('84'),
  ...overrides,
});

const COST_KEYS = [
  'unitCost',
  'appliedUnitCost',
  'averageCostAfter',
  'averageCost',
  'costResolution',
  'resolves',
];
const noCostKeys = (value: object) =>
  expect(Object.keys(value).filter((k) => COST_KEYS.includes(k))).toEqual([]);

describe('inventory-mappers', () => {
  describe('costos ocultos (§9.7)', () => {
    const row = adjustment({
      reason: 'correction',
      status: 'applied',
      appliedAt: NOW,
      items: [
        item({
          direction: 'inbound',
          quantity: d('1.25'),
          unitCost: d('92'),
          variant: variant(3),
        }),
      ],
    });
    const movements = [movement()];

    it('sin inventory.read_costs no aparece ninguna clave †', () => {
      const detail = toAdjustmentDetail(row, {
        showCosts: false,
        movements,
        currentOnHand: new Map(),
      });
      noCostKeys(detail.items[0]);
      const result = toOperationResult(
        detail,
        movements,
        new Map([['v1', { line: 1, precision: 3 }]]),
        false,
      );
      noCostKeys(result.movements[0]);
      noCostKeys(result.balances[0]);
    });

    it('con el permiso aparecen con 4 decimales', () => {
      const detail = toAdjustmentDetail(row, {
        showCosts: true,
        movements,
        currentOnHand: new Map(),
      });
      expect(detail.items[0]).toMatchObject({
        unitCost: '92.0000',
        appliedUnitCost: '92.0000',
        quantity: '1.250',
        onHandAfter: '3.750',
        currentOnHand: null,
      });
      const result = toOperationResult(
        detail,
        movements,
        new Map([['v1', { line: 1, precision: 3 }]]),
        true,
      );
      expect(result.movements[0]).toMatchObject({
        quantity: '1.250',
        onHandAfter: '3.750',
        line: 1,
        unitCost: '92.0000',
        averageCostAfter: '84.0000',
      });
      expect(result.balances).toEqual([
        {
          variantId: 'v1',
          warehouseId: 'w1',
          onHand: '3.750',
          averageCost: '84.0000',
        },
      ]);
    });
  });

  describe('cantidades con más decimales que la unidad (§9.4)', () => {
    const options = {
      showCosts: false,
      movements: [],
      currentOnHand: new Map(),
    };

    it('"1.5" con precisión 0 sale "1.5" en un borrador y "5" sale "5"', () => {
      const detail = toAdjustmentDetail(
        adjustment({
          items: [item(), item({ id: 'i2', lineNumber: 2, quantity: d('5') })],
        }),
        options,
      );
      expect(detail.items.map((i) => i.quantity)).toEqual(['1.5', '5']);
      expect(detail.items[0].currentOnHand).toBe('0');
    });

    it('"1.5" sale "1.5" en un ajuste cancelado', () => {
      const detail = toAdjustmentDetail(
        adjustment({ status: 'cancelled', cancelledAt: NOW }),
        options,
      );
      expect(detail.items[0].quantity).toBe('1.5');
      expect(detail.items[0].currentOnHand).toBeNull();
    });

    it('"1.5" sale "1.5" en un conteo aplicado sin diferencias', () => {
      const detail = toAdjustmentDetail(
        adjustment({
          reason: 'physical_count',
          status: 'applied',
          appliedAt: NOW,
          items: [
            item({
              direction: null,
              quantity: null,
              countedQuantity: d('1.5'),
              expectedQuantity: d('1.5'),
              difference: d('0'),
            }),
          ],
        }),
        options,
      );
      expect(detail.items[0]).toMatchObject({
        quantity: null,
        countedQuantity: '1.5',
        expectedQuantity: '1.5',
        difference: '0',
        onHandAfter: null,
      });
    });

    it('con kg "1.25" sale "1.250" y la existencia actual del borrador con 3 decimales', () => {
      const detail = toAdjustmentDetail(
        adjustment({
          items: [item({ quantity: d('1.25'), variant: variant(3) })],
        }),
        { ...options, currentOnHand: new Map([['v1', d('2.5')]]) },
      );
      expect(detail.items[0]).toMatchObject({
        quantity: '1.250',
        currentOnHand: '2.500',
      });
    });
  });

  describe('transferencias', () => {
    const transfer = (overrides: Partial<TransferRow> = {}): TransferRow => ({
      id: 't1',
      folio: 'TR-000001',
      status: 'received',
      notes: null,
      createdAt: NOW,
      updatedAt: NOW,
      sentAt: NOW,
      receivedAt: NOW,
      cancelledAt: null,
      sourceWarehouse: {
        id: 'w1',
        code: 'principal',
        name: 'P',
        isActive: true,
      },
      destinationWarehouse: { id: 'w2', code: 'b', name: 'B', isActive: true },
      createdBy: null,
      sentBy: null,
      receivedBy: null,
      cancelledBy: null,
      items: [
        {
          id: 'ti1',
          lineNumber: 1,
          variantId: 'v1',
          quantity: d('4'),
          sentUnitCost: d('10.5714'),
          receivedQuantity: d('3'),
          shortageQuantity: d('1'),
          variant: variant(0),
        },
      ],
      ...overrides,
    });

    it('faltante con valor a 2 decimales solo con inventory.read_costs', () => {
      const withCosts = toTransferDetail(transfer(), { showCosts: true });
      expect(withCosts.items[0]).toMatchObject({
        quantity: '4',
        receivedQuantity: '3',
        shortageQuantity: '1',
        sentUnitCost: '10.5714',
        shortageValue: '10.57',
      });
      expect(withCosts.shortageValueTotal).toBe('10.57');
      const without = toTransferDetail(transfer(), { showCosts: false });
      expect(Object.keys(without)).not.toContain('shortageValueTotal');
      expect(Object.keys(without.items[0])).not.toContain('sentUnitCost');
      expect(Object.keys(without.items[0])).not.toContain('shortageValue');
    });

    it('"1.5" con precisión 0 sale "1.5" en una transferencia cancelada; total null antes de recibir', () => {
      const detail = toTransferDetail(
        transfer({
          status: 'cancelled',
          sentAt: null,
          receivedAt: null,
          cancelledAt: NOW,
          items: [
            {
              id: 'ti1',
              lineNumber: 1,
              variantId: 'v1',
              quantity: d('1.5'),
              sentUnitCost: null,
              receivedQuantity: null,
              shortageQuantity: null,
              variant: variant(0),
            },
          ],
        }),
        { showCosts: true },
      );
      expect(detail.items[0]).toMatchObject({
        quantity: '1.5',
        receivedQuantity: null,
        sentUnitCost: null,
        shortageValue: null,
      });
      expect(detail.shortageValueTotal).toBeNull();
    });
  });

  it('toOperationResult ordena por partida y da un balance por movimiento', () => {
    const lines = new Map([
      ['v1', { line: 2, precision: 0 }],
      ['v2', { line: 1, precision: 0 }],
    ]);
    const result = toOperationResult(
      {},
      [
        movement({
          id: 'm1',
          variantId: 'v1',
          quantity: d('-2'),
          onHandAfter: d('8'),
        }),
        movement({
          id: 'm2',
          variantId: 'v2',
          quantity: d('3'),
          onHandAfter: d('3'),
        }),
      ],
      lines,
      false,
    );
    expect(result.movements.map((m) => [m.id, m.line, m.quantity])).toEqual([
      ['m2', 1, '3'],
      ['m1', 2, '-2'],
    ]);
    expect(result.balances.map((b) => [b.variantId, b.onHand])).toEqual([
      ['v2', '3'],
      ['v1', '8'],
    ]);
  });

  describe('existencias y kardex', () => {
    const warehouse = {
      id: 'w1',
      code: 'principal',
      name: 'Principal',
      isActive: true,
    };
    const balance = {
      onHand: d('24'),
      reservedQuantity: d('0'),
      averageCost: d('11.5'),
      minimumQuantity: d('30'),
      updatedAt: NOW,
    };

    it('sin fila: ceros, minimum null y updatedAt null; stockValue "0.00" sin promedio', () => {
      expect(toStockEntry(warehouse, null, 3, true)).toEqual({
        warehouse,
        onHand: '0.000',
        reserved: '0.000',
        available: '0.000',
        minimum: null,
        belowMinimum: false,
        isNegative: false,
        updatedAt: null,
        averageCost: null,
        stockValue: '0.00',
      });
    });

    it('bajo mínimo estricto con el disponible; costos solo con el permiso', () => {
      const entry = toStockEntry(warehouse, balance, 0, true);
      expect(entry).toMatchObject({
        onHand: '24',
        available: '24',
        minimum: '30',
        belowMinimum: true,
        averageCost: '11.5000',
        stockValue: '276.00',
      });
      const hidden = toStockEntry(
        warehouse,
        { ...balance, minimumQuantity: d('24') },
        0,
        false,
      );
      expect(hidden.belowMinimum).toBe(false);
      expect(Object.keys(hidden)).not.toContain('stockValue');
      noCostKeys(hidden);
    });

    it('isNegative solo con existencia < 0 (§12.3)', () => {
      expect(
        toStockEntry(warehouse, { ...balance, onHand: d('-2') }, 0, true),
      ).toMatchObject({
        onHand: '-2',
        isNegative: true,
        stockValue: '-23.00',
      });
      expect(toStockEntry(warehouse, balance, 0, false).isNegative).toBe(false);
      expect(
        toStockEntry(warehouse, { ...balance, onHand: d('0') }, 0, false)
          .isNegative,
      ).toBe(false);
    });
    it('el minimum de una existencia con precisión 0 sale "1.5" (§9.4)', () => {
      const row = toStockRow(
        {
          ...balance,
          minimumQuantity: d('1.5'),
          inventoryId: 'inv1',
          warehouse,
          variant: variant(0),
          costPendingQuantity: d('0'),
        },
        false,
      );
      expect(row).toMatchObject({
        inventoryId: 'inv1',
        minimum: '1.5',
        onHand: '24',
        unit: { symbol: 'pza', precision: 0 },
        costPendingQuantity: '0',
      });
    });
    it('costPendingQuantity con la precisión de la unidad, sin †; solo si se pasa', () => {
      expect(
        toStockEntry(warehouse, balance, 3, false, d('1.5')),
      ).toMatchObject({ costPendingQuantity: '1.500' });
      expect(
        Object.keys(toStockEntry(warehouse, balance, 3, true)),
      ).not.toContain('costPendingQuantity');
    });

    it('kardex: dirección por el signo, documento y costos ocultos', () => {
      const base = {
        ...movement({ quantity: d('-2'), onHandAfter: d('1.75') }),
        createdAt: NOW,
        adjustment: null,
        transfer: { id: 't1', folio: 'TR-000001' },
        sale: null,
        goodsReceipt: null,
        createdBy: { id: 'u1', username: 'admin' },
      };
      const entry = toKardexEntry(base, 3, false);
      expect(entry).toMatchObject({
        direction: 'outbound',
        quantity: '-2.000',
        onHandAfter: '1.750',
        document: { type: 'transfer', id: 't1', folio: 'TR-000001' },
        actor: { id: 'u1', username: 'admin' },
      });
      noCostKeys(entry);
      expect(toKardexEntry(base, 3, true)).toMatchObject({
        unitCost: '92.0000',
        averageCostAfter: '84.0000',
      });
    });
    it("kardex: movimiento de venta con documento { type: 'sale', id, folio }", () => {
      const entry = toKardexEntry(
        {
          ...movement({ quantity: d('-2'), onHandAfter: d('-2') }),
          type: 'sale',
          unitCost: null,
          averageCostAfter: null,
          createdAt: NOW,
          adjustment: null,
          transfer: null,
          sale: { id: 's1', folio: 'MATRIZ-000001' },
          goodsReceipt: null,
          createdBy: null,
        },
        0,
        true,
      );
      expect(entry).toMatchObject({
        type: 'sale',
        direction: 'outbound',
        onHandAfter: '-2',
        document: { type: 'sale', id: 's1', folio: 'MATRIZ-000001' },
        unitCost: null,
        averageCostAfter: null,
        costPendingQuantity: '2',
        costResolution: {
          status: 'pending',
          resolvedQuantity: '0',
          pendingQuantity: '2',
          unitCost: null,
          sources: [],
        },
      });
    });

    describe('costo de lo vendido sin existencia', () => {
      const costlessSale = (status = 'completed') => ({
        ...movement({
          id: 'out',
          sequence: 1,
          quantity: d('-5'),
          onHandAfter: d('-5'),
        }),
        type: 'sale' as const,
        unitCost: null,
        averageCostAfter: null,
        createdAt: NOW,
        adjustment: null,
        transfer: null,
        sale: { id: 's1', folio: 'MATRIZ-000002', status },
        goodsReceipt: null,
        createdBy: null,
      });
      const slice = (
        id: string,
        sequence: number,
        quantity: string,
        cost: string,
        amount: string,
      ) => ({
        quantity: d(quantity),
        unitCost: d(cost),
        amount: d(amount),
        other: {
          id,
          sequence,
          type: 'adjustment_in' as const,
          adjustment: { id: `a-${id}`, folio: `AJ-00000${sequence}` },
          transfer: null,
          sale: null,
          goodsReceipt: null,
        },
      });

      it('B: resuelta por dos entradas → resolved a 11.2000, fuentes por sequence', () => {
        const entry = toKardexEntry(costlessSale(), 0, true, [
          slice('in2', 3, '3', '12.0000', '36.00'),
          slice('in1', 2, '2', '10.0000', '20.00'),
        ]);
        expect(entry.costPendingQuantity).toBe('0');
        expect(entry.costResolution).toEqual({
          status: 'resolved',
          resolvedQuantity: '5',
          pendingQuantity: '0',
          unitCost: '11.2000',
          sources: [
            {
              movementId: 'in1',
              sequence: 2,
              type: 'adjustment_in',
              document: { type: 'adjustment', id: 'a-in1', folio: 'AJ-000002' },
              quantity: '2',
              unitCost: '10.0000',
              amount: '20.00',
            },
            expect.objectContaining({ movementId: 'in2', quantity: '3' }),
          ],
        });
        expect(Object.keys(entry)).not.toContain('resolves');
      });

      it('C: parcial → unitCost null y pendiente 3', () => {
        const entry = toKardexEntry(costlessSale(), 0, true, [
          slice('in1', 2, '2', '10.0000', '20.00'),
        ]);
        expect(entry.costPendingQuantity).toBe('3');
        expect(entry.costResolution).toMatchObject({
          status: 'partial',
          resolvedQuantity: '2',
          pendingQuantity: '3',
          unitCost: null,
        });
      });

      it('venta cancelada: status cancelled y pendiente 0', () => {
        const entry = toKardexEntry(costlessSale('cancelled'), 0, true, [
          slice('in1', 2, '2', '10.0000', '20.00'),
        ]);
        expect(entry.costPendingQuantity).toBe('0');
        expect(entry.costResolution).toMatchObject({
          status: 'cancelled',
          pendingQuantity: '0',
          unitCost: null,
        });
      });

      it('sin inventory.read_costs: solo costPendingQuantity', () => {
        const entry = toKardexEntry(costlessSale(), 0, false, [
          slice('in1', 2, '2', '10.0000', '20.00'),
        ]);
        expect(entry.costPendingQuantity).toBe('3');
        noCostKeys(entry);
      });

      it('la entrada lista lo que costeó en resolves; sin tramos, vacío', () => {
        const inbound = {
          ...movement({ id: 'in1', sequence: 2 }),
          createdAt: NOW,
          adjustment: { id: 'a1', folio: 'AJ-000002' },
          transfer: null,
          sale: null,
          goodsReceipt: null,
          createdBy: null,
        };
        const sale = {
          ...slice('out', 1, '2', '92.0000', '184.00'),
          other: {
            id: 'out',
            sequence: 1,
            type: 'sale' as const,
            adjustment: null,
            transfer: null,
            sale: { id: 's1', folio: 'MATRIZ-000002' },
            goodsReceipt: null,
          },
        };
        const entry = toKardexEntry(inbound, 0, true, [sale]);
        expect(entry.costPendingQuantity).toBeNull();
        expect(entry.costResolution).toBeNull();
        expect(entry.resolves).toEqual([
          {
            movementId: 'out',
            sequence: 1,
            type: 'sale',
            document: { type: 'sale', id: 's1', folio: 'MATRIZ-000002' },
            quantity: '2',
            unitCost: '92.0000',
            amount: '184.00',
          },
        ]);
        expect(toKardexEntry(inbound, 0, true).resolves).toEqual([]);
      });
    });
  });
});
