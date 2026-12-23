import { defaultVariantName } from './variant-name.js';

describe('defaultVariantName', () => {
  it("una sola variante sin atributos es 'Única'", () => {
    expect(defaultVariantName({}, 0, 1)).toBe('Única');
    expect(defaultVariantName({ attributes: [] }, 0, 1)).toBe('Única');
  });

  it("varias sin atributos: 'Variante N' desde 1", () => {
    expect(defaultVariantName({}, 0, 2)).toBe('Variante 1');
    expect(defaultVariantName({}, 1, 2)).toBe('Variante 2');
  });

  it('alta posterior: N = variantes existentes + 1', () => {
    expect(defaultVariantName({}, 3, 4)).toBe('Variante 4');
  });

  it('con atributos une los valores con " / "', () => {
    expect(
      defaultVariantName(
        {
          attributes: [
            { name: 'color', value: 'Rojo' },
            { name: 'talla', value: 'M' },
          ],
        },
        0,
        3,
      ),
    ).toBe('Rojo / M');
  });

  it('trunca a 80 caracteres', () => {
    const name = defaultVariantName(
      {
        attributes: [
          { name: 'a', value: 'x'.repeat(40) },
          { name: 'b', value: 'y'.repeat(40) },
        ],
      },
      0,
      1,
    );
    expect(name).toHaveLength(80);
    expect(name).toBe(`${'x'.repeat(40)} / ${'y'.repeat(37)}`);
  });
});
