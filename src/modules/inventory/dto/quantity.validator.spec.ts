import { plainToInstance } from 'class-transformer';
import { ArrayUnique, validateSync } from 'class-validator';
import { IsQuantity, IsUnitCost, idOf } from './quantity.validator.js';

class QuantityBody {
  @IsQuantity()
  quantity: unknown;
}

class CountBody {
  @IsQuantity({ allowZero: true })
  countedQuantity: unknown;
}

class CostBody {
  @IsUnitCost()
  unitCost: unknown;
}

class ItemsBody {
  @ArrayUnique(idOf('variantId'), {
    message: 'Hay variantes repetidas en las partidas',
  })
  items: unknown[];
}

const errorsOf = <T extends object>(cls: new () => T, body: object) =>
  validateSync(plainToInstance(cls, body));

describe('IsQuantity', () => {
  it.each(['5', '5.0', '1.2505', '9999999.999'])('acepta %j', (v) => {
    expect(errorsOf(QuantityBody, { quantity: v })).toHaveLength(0);
  });

  it.each([5, 'abc', '-1', '01', '10000000', '0', null])(
    'rechaza %j con el mensaje del contrato',
    (v) => {
      const [error] = errorsOf(QuantityBody, { quantity: v });
      expect(error.constraints?.isQuantity).toBe(
        'quantity debe ser una cantidad en texto, mayor que 0 y hasta 9,999,999.999 (p. ej. "1.250")',
      );
    },
  );

  it('con allowZero acepta "0" y su mensaje lo dice', () => {
    expect(errorsOf(CountBody, { countedQuantity: '0' })).toHaveLength(0);
    const [error] = errorsOf(CountBody, { countedQuantity: '-1' });
    expect(error.constraints?.isQuantity).toBe(
      'countedQuantity debe ser una cantidad en texto, mayor o igual que 0 y hasta 9,999,999.999 (p. ej. "1.250")',
    );
  });
});

describe('IsUnitCost', () => {
  it.each(['0', '12', '12.5000', '9999999.9999'])('acepta %j', (v) => {
    expect(errorsOf(CostBody, { unitCost: v })).toHaveLength(0);
  });

  it.each([12.5, '12.12345', '-1', '10000000', 'abc'])('rechaza %j', (v) => {
    const [error] = errorsOf(CostBody, { unitCost: v });
    expect(error.constraints?.isUnitCost).toBe(
      'unitCost debe ser un costo en texto con hasta 4 decimales, de 0 a 9,999,999.9999 (p. ej. "12.5000")',
    );
  });
});

describe('idOf', () => {
  const ID = '0194f5c0-0000-7000-8000-00000000000a';

  it('el mismo id en mayúsculas y minúsculas cuenta como repetido', () => {
    const [error] = errorsOf(ItemsBody, {
      items: [{ variantId: ID }, { variantId: ID.toUpperCase() }],
    });
    expect(error.constraints?.arrayUnique).toBe(
      'Hay variantes repetidas en las partidas',
    );
  });

  it('ids distintos no se repiten', () => {
    expect(
      errorsOf(ItemsBody, {
        items: [{ variantId: ID }, { variantId: ID.replace('a', 'b') }],
      }),
    ).toHaveLength(0);
  });

  it('elementos sin id o null no cuentan como repetidos', () => {
    expect(errorsOf(ItemsBody, { items: [{}, {}] })).toHaveLength(0);
    expect(
      errorsOf(ItemsBody, {
        items: [{ variantId: null }, { variantId: null }],
      }),
    ).toHaveLength(0);
    expect(idOf('variantId')(null)).toEqual(expect.any(Symbol));
    expect(idOf('variantId')({ variantId: 'ABC' })).toBe('abc');
  });
});
