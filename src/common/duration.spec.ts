import { durationToMs } from './duration.js';

describe('durationToMs', () => {
  it('convierte cada unidad a milisegundos', () => {
    expect(durationToMs('500ms')).toBe(500);
    expect(durationToMs('30s')).toBe(30_000);
    expect(durationToMs('15m')).toBe(900_000);
    expect(durationToMs('2h')).toBe(7_200_000);
    expect(durationToMs('7d')).toBe(604_800_000);
  });

  it('rechaza unidades desconocidas, números sin unidad y texto', () => {
    expect(() => durationToMs('7w')).toThrow(/Duración inválida/);
    expect(() => durationToMs('15')).toThrow(/Duración inválida/);
    expect(() => durationToMs('abc')).toThrow(/Duración inválida/);
  });
});
