import { escapeLike } from './escape-like.js';

describe('escapeLike', () => {
  it('escapa %, _ y \\', () => {
    expect(escapeLike('%')).toBe('\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('c:\\x')).toBe('c:\\\\x');
    expect(escapeLike('50%_\\')).toBe('50\\%\\_\\\\');
  });

  it('deja igual el texto sin comodines', () => {
    expect(escapeLike('Jamón 1kg')).toBe('Jamón 1kg');
    expect(escapeLike('')).toBe('');
  });
});
