import { attachLines } from './movement-lines.js';

const V1 = 'v1';
const V2 = 'v2';
const W = 'w';

describe('attachLines', () => {
  const planned = [
    { variantId: V2, warehouseId: W, sequence: 4, line: 1 },
    { variantId: V1, warehouseId: W, sequence: 1, line: 2 },
    { variantId: V1, warehouseId: W, sequence: 2, line: 3 },
  ];

  it('empareja por (variante, almacén, sequence) con filas en otro orden', () => {
    const rows = [
      { id: 'b', variantId: V1, warehouseId: W, sequence: 1 },
      { id: 'c', variantId: V1, warehouseId: W, sequence: 2 },
      { id: 'a', variantId: V2, warehouseId: W, sequence: 4 },
    ];
    expect(attachLines(rows, planned)).toEqual([
      { id: 'a', variantId: V2, warehouseId: W, sequence: 4, line: 1 },
      { id: 'b', variantId: V1, warehouseId: W, sequence: 1, line: 2 },
      { id: 'c', variantId: V1, warehouseId: W, sequence: 2, line: 3 },
    ]);
  });

  it('sin line en el plan, la fila no lleva line', () => {
    const [row] = attachLines(
      [{ id: 'x', variantId: V1, warehouseId: W, sequence: 1 }],
      [{ variantId: V1, warehouseId: W, sequence: 1 }],
    );
    expect(Object.keys(row)).not.toContain('line');
  });

  it('lanza si falta una fila', () => {
    expect(() =>
      attachLines(
        [
          { variantId: V1, warehouseId: W, sequence: 1 },
          { variantId: V1, warehouseId: W, sequence: 2 },
        ],
        planned,
      ),
    ).toThrow(Error);
  });

  it('lanza si sobra una fila', () => {
    expect(() =>
      attachLines(
        [
          { variantId: V1, warehouseId: W, sequence: 1 },
          { variantId: V1, warehouseId: W, sequence: 2 },
        ],
        planned.slice(1, 2),
      ),
    ).toThrow(Error);
  });

  it('lanza si una fila no tiene pareja', () => {
    expect(() =>
      attachLines(
        [
          { variantId: V1, warehouseId: W, sequence: 1 },
          { variantId: V1, warehouseId: W, sequence: 9 },
          { variantId: V2, warehouseId: W, sequence: 4 },
        ],
        planned,
      ),
    ).toThrow(/falta la fila/);
  });
});
