import { normalizeSearchText } from './search-text.js';

describe('normalizeSearchText', () => {
  it('quita acentos y la tilde de la ñ', () => {
    expect(normalizeSearchText('Jamón')).toBe('jamon');
    expect(normalizeSearchText('Piña')).toBe('pina');
    expect(normalizeSearchText('pina')).toBe(normalizeSearchText('piña'));
    expect(normalizeSearchText('ÁÉÍÓÚÜ')).toBe('aeiouu');
  });

  it('pasa a minúsculas', () => {
    expect(normalizeSearchText('COCA-COLA 600ml')).toBe('coca-cola 600ml');
  });

  it('deja espacios simples y sin bordes', () => {
    expect(normalizeSearchText('  Jamón \t  Serrano\n ')).toBe('jamon serrano');
    expect(normalizeSearchText('   ')).toBe('');
  });

  it('respeta los comodines (los escapa escapeLike)', () => {
    expect(normalizeSearchText('50%_off')).toBe('50%_off');
  });
});
