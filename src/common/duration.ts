const UNIT_MS = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
} as const;

const DURATION = /^(\d+)(ms|s|m|h|d)$/;

/**
 * Convierte una duración como `500ms`, `30s`, `15m`, `2h` o `7d` en
 * milisegundos. Es el mismo formato que valida env.schema.ts para los TTL.
 */
export function durationToMs(value: string): number {
  const match = DURATION.exec(value);
  if (!match) {
    throw new Error(
      `Duración inválida: "${value}" (usa un número seguido de ms, s, m, h o d)`,
    );
  }
  const unit = match[2] as keyof typeof UNIT_MS;
  return Number(match[1]) * UNIT_MS[unit];
}
