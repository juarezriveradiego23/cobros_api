/** `%`, `_` y `\` literales en ILIKE (Prisma no los escapa en `contains`). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}
