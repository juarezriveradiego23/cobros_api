import { formatFolio } from './folio.js';

describe('formatFolio', () => {
  it.each([
    ['AJ', 1n, 'AJ-000001'],
    ['TR', 123n, 'TR-000123'],
    ['AJ', 999999n, 'AJ-999999'],
    ['AJ', 1000000n, 'AJ-1000000'],
  ] as const)('%s %s → %s', (prefix, value, expected) => {
    expect(formatFolio(prefix, value)).toBe(expected);
  });
});
