import { PinPolicy, WEAK_PINS } from './pin-policy.js';

const REJECTED = [
  '000000',
  '111111',
  '222222',
  '333333',
  '444444',
  '555555',
  '666666',
  '777777',
  '888888',
  '999999',
  '012345',
  '123456',
  '234567',
  '345678',
  '456789',
  '543210',
  '654321',
  '765432',
  '876543',
  '987654',
];

describe('PinPolicy', () => {
  it('la lista de rechazados tiene exactamente los 20 valores', () => {
    expect([...WEAK_PINS].sort()).toEqual([...REJECTED].sort());
  });

  it.each(REJECTED)('rechaza %s', (pin) => {
    expect(PinPolicy.validate(pin)).toMatch(/iguales ni una secuencia/);
  });

  it.each(['246810', '135790', '012346', '000001', '102938'])(
    'acepta %s',
    (pin) => {
      expect(PinPolicy.validate(pin)).toBeNull();
    },
  );

  it.each(['12345', '1234567', 'abcdef', '12 456', '１２３４５７', ''])(
    'rechaza el formato de %j',
    (pin) => {
      expect(PinPolicy.validate(pin)).toMatch(/6 dígitos/);
    },
  );

  it('validateNew exige un PIN distinto del actual', () => {
    expect(PinPolicy.validateNew('246810', '246810')).toMatch(/distinto/);
    expect(PinPolicy.validateNew('135790', '246810')).toBeNull();
    expect(PinPolicy.validateNew('135790')).toBeNull();
    expect(PinPolicy.validateNew('123456', '246810')).toMatch(/secuencia/);
  });
});
