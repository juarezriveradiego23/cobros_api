/** Largo máximo del nombre de una variante (CHECK `product_variants_name_check`). */
export const MAX_VARIANT_NAME = 80;

export interface VariantAttribute {
  name: string;
  value: string;
}

/**
 * Nombre de una variante que no trae `name`:
 * - con atributos: sus valores unidos con `" / "` (`"Rojo / M"`), hasta 80;
 * - sin atributos y única en la petición (`total = 1`): `'Única'`;
 * - sin atributos y con varias: `'Variante N'`, N = `index + 1`.
 *
 * `index` es la posición en la petición empezando en 0. Para el alta
 * posterior (`POST /products/:id/variants`) se pasa `index` = número de
 * variantes del producto y `total` = ese número + 1.
 */
export function defaultVariantName(
  variant: { attributes?: readonly VariantAttribute[] },
  index: number,
  total: number,
): string {
  const attributes = variant.attributes ?? [];
  if (attributes.length > 0) {
    const joined = attributes.map((attribute) => attribute.value).join(' / ');
    return Array.from(joined).slice(0, MAX_VARIANT_NAME).join('');
  }
  return total === 1 ? 'Única' : `Variante ${index + 1}`;
}
