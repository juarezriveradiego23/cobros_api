import {
  RFC_DATE_MESSAGE,
  RFC_FORMAT_MESSAGE,
  normalizeRfc,
  rfcProblem,
} from './rfc.js';

describe('RFC (RN-36)', () => {
  it('persona moral (12) y física (13) válidas', () => {
    expect(rfcProblem('DCE010101AB1')).toBeNull();
    expect(rfcProblem('FMN020202CD2')).toBeNull();
    expect(rfcProblem('GOMA850315HX7')).toBeNull();
    expect(rfcProblem('GOMA850315HXA')).toBeNull();
  });

  it('Ñ y & en las letras', () => {
    expect(rfcProblem('Ñ&A010101AB1')).toBeNull();
    expect(rfcProblem('MUÑO800101AB1')).toBeNull();
  });

  it('normaliza: recorta y pasa a mayúsculas (la ñ también)', () => {
    expect(normalizeRfc('  dce010101ab1 ')).toBe('DCE010101AB1');
    expect(normalizeRfc('muño800101ab1')).toBe('MUÑO800101AB1');
    expect(rfcProblem(normalizeRfc('  dce010101ab1 '))).toBeNull();
    // Sin normalizar, las minúsculas no pasan.
    expect(rfcProblem('dce010101ab1')).toBe(RFC_FORMAT_MESSAGE);
  });

  it('formato: longitud 11 o 14, dígitos en las letras, verificador inválido', () => {
    expect(rfcProblem('DCE010101A1')).toBe(RFC_FORMAT_MESSAGE);
    expect(rfcProblem('GOMAX850315HX7')).toBe(RFC_FORMAT_MESSAGE);
    expect(rfcProblem('DC1010101AB1')).toBe(RFC_FORMAT_MESSAGE);
    expect(rfcProblem('DCE010101ABB')).toBe(RFC_FORMAT_MESSAGE);
    expect(rfcProblem('')).toBe(RFC_FORMAT_MESSAGE);
  });

  it('fecha AAMMDD: mes 13, día 0, 31 de abril', () => {
    expect(rfcProblem('ABC991332XX1')).toBe(RFC_DATE_MESSAGE);
    expect(rfcProblem('ABC990100XX1')).toBe(RFC_DATE_MESSAGE);
    expect(rfcProblem('ABC990431XX1')).toBe(RFC_DATE_MESSAGE);
    expect(rfcProblem('ABC991231XX1')).toBeNull();
  });

  it('29 de febrero solo con AA % 4 = 0', () => {
    expect(rfcProblem('AAA000229AB1')).toBeNull();
    expect(rfcProblem('AAAA960229AB1')).toBeNull();
    expect(rfcProblem('AAA010229AB1')).toBe(RFC_DATE_MESSAGE);
    expect(rfcProblem('AAA000230AB1')).toBe(RFC_DATE_MESSAGE);
    expect(rfcProblem('AAA010228AB1')).toBeNull();
  });
});
