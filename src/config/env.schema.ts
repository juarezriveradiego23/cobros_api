import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const secret = z.string().min(32, 'debe tener al menos 32 caracteres');
/** Duración como `500ms`, `30s`, `15m`, `2h` o `7d` (ver common/duration.ts). */
const ttl = z
  .string()
  .regex(/^\d+(ms|s|m|h|d)$/, 'debe ser una duración como 15m, 7d o 30s');
const positiveInt = z.coerce.number().int().min(1);

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: port.default(3000),

  DATABASE_URL: z.url(),
  // Usadas por docker-compose.yml para crear la base de datos local.
  POSTGRES_USER: z.string().min(1).optional(),
  POSTGRES_PASSWORD: z.string().min(1).optional(),
  POSTGRES_DB: z.string().min(1).optional(),
  POSTGRES_PORT: port.default(5433),

  REDIS_HOST: z.string().min(1).default('127.0.0.1'),
  REDIS_PORT: port.default(6379),

  JWT_ACCESS_SECRET: secret,
  // No se usa: el refresh token es opaco y se guarda como hash, no se firma.
  // Se acepta para no romper los .env existentes.
  JWT_REFRESH_SECRET: secret.optional(),
  JWT_ACCESS_TTL: ttl.default('15m'),
  JWT_REFRESH_TTL: ttl.default('7d'),
  // Vida máxima de una familia de refresh tokens, aunque se renueve.
  JWT_REFRESH_ABSOLUTE_TTL: ttl.default('30d'),
  // Marca Secure en la cookie de refresh (web). Solo false como respaldo local.
  AUTH_COOKIE_SECURE: z.stringbool().default(true),
  // Límites del throttler (peticiones por ventana y por IP).
  RATE_LIMIT_PER_MINUTE: positiveInt.default(300),
  AUTH_RATE_LIMIT: positiveInt.default(30),
  AUTH_REFRESH_RATE_LIMIT: positiveInt.default(300),
  AUTH_ACCOUNT_RATE_LIMIT: positiveInt.default(10),

  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    ),

  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  // MinIO local (docker-compose.yml). La API no las usa.
  MINIO_ROOT_USER: z.string().min(3).optional(),
  MINIO_ROOT_PASSWORD: z.string().min(8).optional(),
  MINIO_PORT: port.default(9000),
  MINIO_CONSOLE_PORT: port.default(9001),
  // Almacenamiento de imágenes (S3 o compatible).
  // Sin S3_ENDPOINT se usa el endpoint regional de AWS.
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
      'debe ser un nombre de bucket S3 válido',
    ),
  // Solo lo usan docker-compose.yml y las e2e.
  S3_TEST_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .optional(),
  S3_ACCESS_KEY: z.string().min(3, 'falta o es demasiado corta'),
  S3_SECRET_KEY: z.string().min(8, 'falta o es demasiado corta'),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  IMAGE_MAX_BYTES: positiveInt.max(20 * 1024 * 1024).default(5 * 1024 * 1024),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Valida las variables de entorno al arrancar. Si algo falla, lanza un error
 * con la lista de claves inválidas (sin mostrar sus valores).
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Variables de entorno inválidas:\n${issues}`);
  }
  return result.data;
}
