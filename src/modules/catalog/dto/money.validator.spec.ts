import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { IsMoney } from './money.validator.js';

class PriceBody {
  @IsMoney()
  price: unknown;
}

function errors(price: unknown) {
  return validateSync(plainToInstance(PriceBody, { price }));
}

describe('IsMoney', () => {
  it.each(['100', '99.9', '99.90', '0.01', '9999999.99'])('acepta %j', (v) => {
    expect(errors(v)).toHaveLength(0);
  });

  it.each(['0', '-1.00', '10.001', 'abc', '10000000.00', '01.00', 99.9, null])(
    'rechaza %j con el mensaje del contrato',
    (v) => {
      const [error] = errors(v);
      expect(error.constraints?.isMoney).toBe(
        'price debe ser un importe con hasta 2 decimales, mayor que 0 y menor que 10,000,000 (texto, p. ej. "99.90")',
      );
    },
  );
});
