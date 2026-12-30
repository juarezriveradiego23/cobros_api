# 02 - Arquitectura

## Visión general

| Parte             | Tecnología                                                                 |
| ----------------- | -------------------------------------------------------------------------- |
| API (este repo)   | NestJS 12 (ESM, TypeScript estricto), Node.js 24                           |
| Base de datos     | PostgreSQL 18 con Prisma 7 (adaptador `@prisma/adapter-pg`)                |
| Caché y colas     | Redis 8 con BullMQ                                                         |
| Imágenes          | S3 o compatible con `@nestjs/storage` (`S3Disk`); en local, MinIO           |
| Cliente           | Flutter (`cobros_front`): web, Android, iOS, Windows, macOS y Linux        |
| Cliente sin red   | Base local Drift (SQLite) en el cliente, sincronización con la API          |
| Errores en prod.  | Sentry (pendiente de configurar cuando haya servidor)                      |
| Proxy inverso     | nginx (pendiente, ver `docker/`)                                           |

Por ahora todo corre en local: PostgreSQL, Redis y MinIO en Docker, la API en el host.

## Documentos

- [Autenticación y autorización](auth.md): contexto organizacional, guards en orden, sesiones y `sv`,
  cookie web y CSRF, orígenes permitidos, limitación de una pestaña y nota offline.
- [Almacenamiento de imágenes](almacenamiento.md): `@nestjs/storage` con `S3Disk`, MinIO (fork y por qué),
  proxy autenticado de imágenes, claves, aislamiento, CORS y preparación offline del catálogo.
- [Inventario](inventario.md): libro inmutable y saldo materializado, contrato de `InventoryLedgerService` y
  quién lo usa, orden de bloqueos y política de interbloqueo, idempotencia en la misma transacción,
  conciliación y preparación offline.
- [Ventas y caja](ventas-y-caja.md): módulo `sales`, transacción de confirmación, cancelación y caja, orden de
  bloqueos, idempotencia con `commerce_operations`, logs, preparación offline y generación del ticket en la app.
- [Compras](compras.md): módulo `purchases`, transacción de la recepción y de la recepción directa, carreras,
  idempotencia en `inventory_operations` y conciliación de recepciones.

## Estructura del código

```
src/
  main.ts            arranque; llama a configureApp()
  app.setup.ts       prefijo /api, versionado v1, ValidationPipe, helmet, CORS, Swagger
  app.module.ts      módulo raíz
  common/            utilidades compartidas (constantes, CORS, errores Prisma, pipes, throttling)
  config/            validación de variables de entorno (zod) y AppConfig tipado
  database/          PrismaService (cliente Prisma con adaptador pg) y seed
  redis/             cliente ioredis compartido (token REDIS_CLIENT)
  queues/            conexión de BullMQ (sin colas todavía)
  storage/           disco de imágenes (S3Disk) para StorageModule
  modules/           módulos de negocio: auth, authz, users, roles, branches, audit, health, catalog,
                     inventory, sales, purchases
                     (catalog/domain: reglas puras de IVA, dinero, EAN-13, búsqueda y categorías;
                     inventory/domain: cantidades, costo promedio, motivos de ajuste, hash y folios;
                     sales/domain: cálculo de la venta, reglas de pago, hash, folios y efectivo esperado;
                     purchases/domain: cálculo de la compra, importes de recepción, RFC, fechas, folios y hash)
  generated/prisma/  cliente Prisma generado (no se versiona)
prisma/
  schema.prisma      esquema (organizaciones, usuarios, roles, auditoría, catálogo, inventario, ventas, caja y
                     compras)
  seed.ts            entrada de npm run db:seed
  seed-qa.ts         entrada de npm run db:seed:qa (usuarios de prueba y orden de compra de ejemplo de demo-b)
  reconcile-inventory.ts  entrada de npm run inventory:reconcile (conciliación del inventario)
  migrations/        migraciones SQL
test/                pruebas e2e
```

## Decisiones

- **ESM + Vitest + oxlint**, los valores por defecto de Nest 12. Los imports relativos terminan en `.js`.
- **Prisma 7.10.1 fijo** (sin `^`). Prisma 8 está en release candidate y no se usa hasta que sea estable.
- El cliente Prisma se genera en `src/generated/prisma` con `moduleFormat = "esm"` e
  `importFileExtension = "js"`. `npm install` lo regenera (script `postinstall`).
- Las variables de entorno se validan al arrancar con zod (`src/config/env.schema.ts`).
  Si falta algo, la API no arranca y muestra qué claves están mal (sin mostrar valores).
- La API arranca aunque PostgreSQL o Redis no estén disponibles, para que `/api/v1/health` responda 503.
- Se usa `127.0.0.1` y no `localhost` en las URLs de conexión, para evitar que Windows resuelva a `::1`.
- npm 11 bloquea los scripts de instalación de dependencias. En `package.json` (`allowScripts`)
  solo se permiten los de `prisma` y `@prisma/engines`; se niegan `@scarf/scarf` (telemetría) y
  `msgpackr-extract` (aceleración nativa opcional de BullMQ, evita compilar con node-gyp en Windows).

## Convenciones de base de datos

- Llave primaria UUID: `id String @id @default(uuid(7)) @db.Uuid`.
- Auditoría: `createdAt` → `created_at` y `updatedAt` → `updated_at`, tipo `timestamptz`.
- Multi-empresa y multi-sucursal: `organization_id` en todas las tablas de negocio y `branch_id`
  donde el dato pertenezca a una sucursal.
- Dinero: `Decimal @db.Decimal(14, 2)`; nunca `Float`.
- Nombres en la base de datos en `snake_case` con `@@map` / `@map`; en TypeScript, `camelCase`/`PascalCase`.
- La migración inicial `init_infra` solo habilita la extensión `citext` (para correos y SKUs sin
  distinguir mayúsculas). No crea tablas.
- Integridad entre organizaciones: toda tabla con `organization_id` y `id` propio lleva
  `@@unique([organizationId, id])`, y cada referencia a otra entidad de la organización es una FK compuesta
  `(organization_id, x_id)`. Detalle en `../04-database/README.md`.
