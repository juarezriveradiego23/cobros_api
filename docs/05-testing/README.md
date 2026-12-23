# 05 - Pruebas

Se usa Vitest.

| Tipo     | Dónde                                         | Comando             | Necesita Docker |
| -------- | --------------------------------------------- | ------------------- | --------------- |
| Unitaria | `src/**/*.spec.ts`, `test/support/*.spec.ts`  | `npm test`          | No              |
| e2e      | `test/**/*.e2e-spec.ts`                       | `npm run test:e2e`  | Sí              |

- Las pruebas unitarias usan dobles (`vi.fn()`) en lugar de PostgreSQL, Redis y S3.
- Las e2e levantan `AppModule` con `configureApp()`, igual que `main.ts` (`createTestApp()` en
  `test/support/app.ts`), y llaman a la API con supertest. Antes de correrlas basta con `npm run db:up`
  (PostgreSQL, Redis y MinIO sanos): la base y el bucket de pruebas se preparan solos (abajo).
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
`127.0.0.1` y `6379` si faltan), y para MinIO `S3_ENDPOINT` (`http://127.0.0.1:9000` si falta), `S3_REGION`,
`S3_ACCESS_KEY`/`S3_SECRET_KEY` (`unset`/`unset-secret` si faltan, para que las e2e sin MinIO arranquen),
`S3_BUCKET` y `S3_TEST_BUCKET`. Todo lo demás lo fija `test.env` en `vitest.config.e2e.ts`, para que las e2e
den el mismo resultado en Linux y en Windows con cualquier `.env`:

- `NODE_ENV=test` (así CORS y la comprobación de `Origin` solo aceptan `CORS_ORIGINS=http://localhost:8080`),
- `LOG_LEVEL=silent`, un `JWT_ACCESS_SECRET` de prueba y los TTL por defecto,
- límites de peticiones muy altos (`throttle.e2e-spec.ts` los baja a propósito),
- `AUTH_COOKIE_SECURE=true`,
- `S3_BUCKET` = el bucket de pruebas, `S3_FORCE_PATH_STYLE=true` e `IMAGE_MAX_BYTES=5242880`.

## Almacenamiento en las e2e

- **`InMemoryDisk` por defecto.** `createTestApp()` reemplaza el disco de imágenes por un `InMemoryDisk` nuevo
  de `@nestjs/storage`, así casi ninguna e2e toca MinIO. `memoryDisk(app)` lo devuelve para revisar las claves
  guardadas (`disk.keys()`); `storageDisk(app)` devuelve el disco que use la app.
- `createTestApp({ storage: 's3' })` usa la configuración real contra MinIO (solo `storage-s3.e2e-spec.ts`).
  También acepta opciones propias de `StorageModule`, por ejemplo un `S3Disk` hacia `http://127.0.0.1:1` para
  simular el almacenamiento caído.
- **Bucket de pruebas.** `resolveTestBucket()` (`test/support/test-storage.ts`): `S3_TEST_BUCKET` si existe; si
  no, `<S3_BUCKET>-test` (`cobros-test`). Si el nombre no termina en `-test` o es igual a `S3_BUCKET`, falla:
  las e2e nunca usan el bucket de desarrollo. MinIO lo crea en su healthcheck.
- `storage-s3.e2e-spec.ts` borra en `afterAll` los objetos que crea; después de `npm run test:e2e` el bucket
  queda vacío:
  ```bash
  docker exec cobros-minio-1 mc ls --recursive local/cobros-test   # sin salida
  ```

## Ayudas para las e2e

- `test/support/fixtures.ts`: `createOrganization()` (organización con sucursal, almacén, roles y su admin,
  igual que el seed), `createUser()` (usuario con empleado, roles y PIN conocido), `countAudit()` y
  `uniqueSuffix()`. Cada prueba crea sus propios usuarios con nombres únicos y no depende de otra.
- `test/support/auth.ts`: `postLogin()`, `loginNative()` y lectura de la cookie del refresh.
- `test/support/catalog.ts`: `tokenFor()`, `bearer()`, `createProduct()` (alta por HTTP que debe dar 201),
  `unitId()` (id de una unidad sembrada) y archivos de prueba `tinyJpeg()`, `tinyPng()`, `tinyWebp()` (firma
  válida, 64 bytes) y `bigFile(bytes)`.
- `createOrganization()` ya siembra las ocho unidades de medida, igual que el seed.
- **Logs capturados (`LOG_SINK`).** `createTestApp({ logSink: { stream, level: 'trace' } })` manda la salida
  real de pino a un `Writable` en memoria (`src/common/log-sink.ts`). Lo usa `logs.e2e-spec.ts` para comprobar
  que los logs no tienen PIN, tokens ni cookies. En ejecución normal el sink es `null` y nada cambia.

| Archivo | Qué cubre |
| --- | --- |
| `auth.e2e-spec.ts` | Login, bloqueo (también con 10 intentos en paralelo), refresh rotativo y reutilización, cookie web y CSRF, logout, cambio y restablecimiento de PIN |
| `users.e2e-spec.ts` | Permisos del Cajero, alta/edición/baja/reactivación/restablecimiento, anti-escalada, `last_admin`, 409 por restricción y 400 por id inválido |
| `tenancy.e2e-spec.ts` | Aislamiento entre dos organizaciones (404, 400 `invalid_role`/`invalid_branch`, roles y sucursales) |
| `seed.e2e-spec.ts` | El seed es idempotente (también con `demo-b`): mismos conteos, `max(updated_at)` del catálogo igual, el admin de `demo` sin cambios, unidades y catálogo de ejemplo con su desglose, catálogos de `demo` y `demo-b` disjuntos, EAN-13 válidos y matriz de roles igual a `ROLE_MATRIX` |
| `qa-users.e2e-spec.ts` | Usuarios QA de `demo-b`: dos corridas sin cambios, login de los tres, restablecimiento de bloqueados y de PIN distinto, `demo` intacto y error con `'demo'` |
| `catalog-permissions.e2e-spec.ts` | 401 sin token en todas las rutas del catálogo; Cajero solo lee (403 en escrituras, también subir imagen); Almacenista sin precio, perfil ni desactivar; Gerente edita a un Almacenista |
| `catalog-tenancy.e2e-spec.ts` | Aislamiento del catálogo entre organizaciones (404 en productos, variantes, códigos e imágenes; 400 `invalid_*`); mismo SKU y código en otra organización |
| `catalog-products.e2e-spec.ts` | Alta, variantes y orden, nombres por defecto, validación, listado y búsqueda, secuencias de SKU y códigos en paralelo |
| `catalog-prices.e2e-spec.ts` | Desglose por tasa, historial, dos cambios simultáneos, cambio de perfil de IVA y `updated_at` |
| `catalog-barcodes.e2e-spec.ts` | Unicidad de SKU y códigos, mayúsculas, principal, generación en paralelo, búsqueda por código |
| `catalog-taxonomy.e2e-spec.ts` | Categorías (niveles, ciclos, inactivas), marcas y unidades (precisión y CHECK) |
| `catalog-tx.e2e-spec.ts` | Interbloqueo real → 409 `concurrent_update` |
| `catalog-images.e2e-spec.ts` | Imágenes con `InMemoryDisk`: JPEG/PNG/WebP, 415, 413, 409 y 400 sin fila ni objeto, contenido con `ETag` y 304, reordenar, principal y quitar |
| `storage-s3.e2e-spec.ts` | MinIO real: ida y vuelta, GET anónimo 403, almacenamiento caído → 503 con el catálogo respondiendo, logs sin credenciales S3, firmas ni tokens |
| `logs.e2e-spec.ts` | Logs sin secretos |
| `throttle.e2e-spec.ts` | 429 con `Retry-After` en login y refresh |
| `refresh-token-store.e2e-spec.ts` | Almacén de refresh sobre PostgreSQL (uso único, revocación) |
| `health.e2e-spec.ts` | Health check |

## Seed en desarrollo

`npm run db:seed` siembra la base de desarrollo (`cobros`) con la organización `demo`, el usuario `admin`, las
unidades de medida y un catálogo de ejemplo. Necesita `SEED_ADMIN_PIN` en `.env`. Detalle en
`../04-database/README.md`.

## Credenciales de prueba

Las pruebas manuales, las pruebas en vivo con curl y la integración de Flutter usan usuarios de prueba de la
organización **`demo-b`**, nunca `admin` de `demo`.

| Usuario | Rol | Empleado | PIN (variable de `.env`) |
| --- | --- | --- | --- |
| `qa-admin` | Administrador (`admin`) | `QA-ADM` | `QA_ADMIN_PIN` |
| `qa-cajero` | Cajero (`cashier`) | `QA-CAJ` | `QA_CASHIER_PIN` |
| `qa-almacen` | Almacenista (`warehouse_keeper`) | `QA-ALM` | `QA_WAREHOUSE_PIN` |

```bash
npm run db:seed:qa
```

- `db:seed:qa` (`jiti prisma/seed-qa.ts`) lee `DATABASE_URL`, `SEED_ADMIN_PIN` y las tres `QA_*_PIN` de `.env`
  (cada PIN debe cumplir la política) y **no corre con `NODE_ENV=production`**.
- En una transacción asegura los permisos, la organización `demo-b` (con su admin, roles y unidades) y su
  catálogo de ejemplo, y luego los tres usuarios con `mustChangePin = false`:
  - si no existe, lo crea con el PIN de su variable;
  - si existe y no entra con ese PIN, o está bloqueado, inactivo, con intentos fallidos o con cambio de PIN
    pendiente, lo restablece (cambia el hash y suma 1 a `session_version` solo si el PIN no coincidía);
  - si está bien, no cambia nada.
- Es idempotente e imprime qué creó o restableció, nunca los PIN. Nunca toca la organización `demo`: si se le
  pide, falla.
- `.env.example` trae `QA_ADMIN_PIN=482916`, `QA_CASHIER_PIN=593027` y `QA_WAREHOUSE_PIN=604138`, solo para
  desarrollo.
- Se corre solo contra la base de desarrollo local (`cobros` del contenedor en `127.0.0.1:5433`). La e2e usa
  `cobros_test` por su cuenta. La guardia solo mira `NODE_ENV`: contra cualquier otra base (por ejemplo, con
  un `.env` copiado sin `NODE_ENV=production`) crearía `demo-b`, su catálogo y los tres usuarios con los PIN
  conocidos de `.env.example`. Revisa `DATABASE_URL` antes de correrlo.

Ejemplo de login:

```bash
curl -s http://localhost:3000/api/v1/auth/login -H 'Content-Type: application/json' \
  -d "{\"organizationCode\":\"demo-b\",\"username\":\"qa-admin\",\"pin\":\"$QA_ADMIN_PIN\"}"
```
