import {
  INTERNAL_BARCODE_MAX,
  ean13CheckDigit,
  internalBarcode,
} from './ean13.js';

describe('ean13CheckDigit', () => {
  it.each([
    ['200000000001', '2000000000015'],
    ['200000000002', '2000000000022'],
    ['200000000010', '2000000000107'],
    ['200000000123', '2000000001234'],
    ['209999999999', '2099999999998'],
    // Ejemplo de GS1.
    ['400638133393', '4006381333931'],
  ])('%s → %s', (first12, full) => {
    expect(`${first12}${ean13CheckDigit(first12)}`).toBe(full);
  });

  it.each(['', '12345678901', '1234567890123', '20000000000a'])(
    'rechaza %j',
    (value) => {
      expect(() => ean13CheckDigit(value)).toThrow(RangeError);
    },
  );
});

describe('internalBarcode', () => {
  it('antepone 20, rellena n a 10 dígitos y agrega el verificador', () => {
    expect(internalBarcode(1n)).toBe('2000000000015');
    expect(internalBarcode(2n)).toBe('2000000000022');
    expect(internalBarcode(10n)).toBe('2000000000107');
    expect(internalBarcode(123n)).toBe('2000000001234');
    expect(internalBarcode(INTERNAL_BARCODE_MAX)).toBe('2099999999998');
  });

  it('siempre cumple la CHECK de los códigos generados', () => {
    for (const n of [1n, 99n, 123_456_789n, INTERNAL_BARCODE_MAX]) {
      expect(internalBarcode(n)).toMatch(/^20[0-9]{11}$/);
    }
  });

  it('rechaza n fuera de [1, 9 999 999 999]', () => {
    expect(() => internalBarcode(0n)).toThrow(RangeError);
    expect(() => internalBarcode(-1n)).toThrow(RangeError);
    expect(() => internalBarcode(INTERNAL_BARCODE_MAX + 1n)).toThrow(
      RangeError,
    );
  });
});
