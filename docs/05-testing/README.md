# 05 - Pruebas

Se usa Vitest.

| Tipo     | Dónde                                         | Comando             | Necesita Docker |
| -------- | --------------------------------------------- | ------------------- | --------------- |
| Unitaria | `src/**/*.spec.ts`, `test/support/*.spec.ts`  | `npm test`          | No              |
| e2e      | `test/**/*.e2e-spec.ts`                       | `npm run test:e2e`  | Sí              |

- Las pruebas unitarias usan dobles (`vi.fn()`) en lugar de PostgreSQL y Redis.
- Las e2e levantan `AppModule` con `configureApp()`, igual que `main.ts` (`createTestApp()` en
  `test/support/app.ts`), y llaman a la API con supertest. Antes de correrlas basta con `npm run db:up`: la base
  de pruebas se prepara sola (abajo).
- Cobertura: `npm run test:cov`.
- CI (`.github/workflows/ci.yml`) corre lint, build y pruebas unitarias.

## Base de pruebas `cobros_test`

Las e2e nunca tocan la base de desarrollo `cobros`. Corren contra `cobros_test`, en el mismo contenedor de
PostgreSQL.

- La URL sale de `resolveTestDatabaseUrl()` (`test/support/test-database.ts`): `DATABASE_URL_TEST` si existe;
  si no, `DATABASE_URL` con la base cambiada a `<nombre>_test`. Si el nombre no termina en `_test`, falla.
- Si `.env` no tiene ni `DATABASE_URL` ni `DATABASE_URL_TEST`, las e2e no arrancan y muestran
  `Falta DATABASE_URL (o DATABASE_URL_TEST) en .env para las pruebas e2e`.
- `test/support/global-setup.ts` corre una vez antes de todas: crea `cobros_test` si no existe, aplica las
  migraciones (`prisma migrate deploy`, sin shell), vacía todas las tablas y corre el seed con el PIN de prueba.
- Los archivos e2e corren uno a la vez (`fileParallelism: false`) porque comparten la base.

## Entorno fijo de las e2e

De `.env` solo se toma la conexión: `DATABASE_URL`, `DATABASE_URL_TEST`, `REDIS_HOST` y `REDIS_PORT` (con
`127.0.0.1` y `6379` si faltan). Todo lo demás lo fija `test.env` en `vitest.config.e2e.ts`, para que las e2e
den el mismo resultado en Linux y en Windows con cualquier `.env`:

- `NODE_ENV=test` (así CORS y la comprobación de `Origin` solo aceptan `CORS_ORIGINS=http://localhost:8080`),
- `LOG_LEVEL=silent`, un `JWT_ACCESS_SECRET` de prueba y los TTL por defecto,
- límites de peticiones muy altos (`throttle.e2e-spec.ts` los baja a propósito),
- `AUTH_COOKIE_SECURE=true`.

## Ayudas para las e2e

- `test/support/fixtures.ts`: `createOrganization()` (organización con sucursal, almacén, roles y su admin,
  igual que el seed), `createUser()` (usuario con empleado, roles y PIN conocido), `countAudit()` y
  `uniqueSuffix()`. Cada prueba crea sus propios usuarios con nombres únicos y no depende de otra.
- `test/support/auth.ts`: `postLogin()`, `loginNative()` y lectura de la cookie del refresh.
- **Logs capturados (`LOG_SINK`).** `createTestApp({ logSink: { stream, level: 'trace' } })` manda la salida
  real de pino a un `Writable` en memoria (`src/common/log-sink.ts`). Lo usa `logs.e2e-spec.ts` para comprobar
  que los logs no tienen PIN, tokens ni cookies. En ejecución normal el sink es `null` y nada cambia.

| Archivo | Qué cubre |
| --- | --- |
| `auth.e2e-spec.ts` | Login, bloqueo (también con 10 intentos en paralelo), refresh rotativo y reutilización, cookie web y CSRF, logout, cambio y restablecimiento de PIN |
| `users.e2e-spec.ts` | Permisos del Cajero, alta/edición/baja/reactivación/restablecimiento, anti-escalada, `last_admin`, 409 por restricción y 400 por id inválido |
| `tenancy.e2e-spec.ts` | Aislamiento entre dos organizaciones (404, 400 `invalid_role`/`invalid_branch`, roles y sucursales) |
| `seed.e2e-spec.ts` | El seed es idempotente y no cambia el PIN del admin |
| `logs.e2e-spec.ts` | Logs sin secretos |
| `throttle.e2e-spec.ts` | 429 con `Retry-After` en login y refresh |
| `refresh-token-store.e2e-spec.ts` | Almacén de refresh sobre PostgreSQL (uso único, revocación) |
| `health.e2e-spec.ts` | Health check |

## Seed en desarrollo

`npm run db:seed` siembra la base de desarrollo (`cobros`) con la organización `demo` y el usuario `admin`.
Necesita `SEED_ADMIN_PIN` en `.env`. Detalle en `../04-database/README.md`.
