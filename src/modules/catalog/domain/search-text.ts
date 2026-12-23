/**
 * Texto para buscar sin distinguir acentos ni mayúsculas: sin marcas
 * diacríticas, en minúsculas y con espacios simples ("Jamón  Serrano" →
 * "jamon serrano"; "Piña" → "pina"). Se usa al guardar `search_name` y sobre
 * el término buscado.
 */
export function normalizeSearchText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
