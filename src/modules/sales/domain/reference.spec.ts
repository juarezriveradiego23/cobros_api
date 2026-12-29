import { maskReference } from './reference.js';

describe('maskReference (design §9.3)', () => {
  it('deja ver solo los últimos 4', () => {
    expect(maskReference('AUT-123456')).toBe('•••3456');
    expect(maskReference('SPEI 0042 BANCO')).toBe('•••ANCO');
    expect(maskReference('12345')).toBe('•••2345');
  });

  it('hasta 4 caracteres queda igual', () => {
    expect(maskReference('1234')).toBe('1234');
    expect(maskReference('A1')).toBe('A1');
  });
});
