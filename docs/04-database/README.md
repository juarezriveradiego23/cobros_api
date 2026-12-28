# 04 - Base de datos

PostgreSQL 18 en Docker (`postgres:18-alpine`), puerto `5433` del host. Acceso con Prisma 7.

## Comandos

```bash
npm run db:up            # levanta postgres y redis
npm run prisma:migrate   # crea/aplica migraciones en desarrollo (prisma migrate dev)
npm run prisma:deploy    # aplica migraciones pendientes sin crear nuevas (prisma migrate deploy)
npm run prisma:generate  # regenera el cliente en src/generated/prisma
npm run prisma:studio    # explorador web de datos
```

## Migraciones

| Migración    | Contenido                                     |
| ------------ | --------------------------------------------- |
| `init_infra` | `CREATE EXTENSION IF NOT EXISTS citext;`      |
| `auth_rbac`  | Organizaciones, usuarios, roles y auditoría (abajo) |
| `catalog`    | `CREATE EXTENSION IF NOT EXISTS pg_trgm;` y las tablas del catálogo de productos (abajo) |
| `inventory`  | Saldos, libro de movimientos, ajustes, transferencias, lotes (sin lógica) e idempotencia; `organizations.allow_negative_stock` y `products.tracks_lots` (abajo) |

### Flujo para migraciones con CHECK

Prisma no expresa las restricciones `CHECK`, así que se escriben a mano:

1. `npx prisma migrate dev --create-only --name <nombre>` genera `migration.sql` sin aplicarlo.
2. Se agregan las CHECK al final del archivo, en un bloque `-- CHECK constraints (manuales)`.
3. `npx prisma migrate dev` la aplica. Prisma no introspecciona las CHECK, así que no generan drift.
4. Un segundo `npx prisma migrate dev` debe responder "Already in sync".
5. `npm run prisma:generate` regenera el cliente (Prisma 7 no lo hace en `migrate dev`).

Si la migración ya se aplicó antes de agregar las CHECK, no se edita (cambia su checksum): se crea otra
migración con las CHECK.

## Tablas de `auth_rbac`

Todas las PK son `uuid` v7 generadas por Prisma, salvo `refresh_tokens.id` (SHA-256 del token) y las tablas
puente (`role_permissions`, `user_roles`, PK compuesta). Fechas en `timestamptz(3)`.

| Tabla | Para qué | Restricciones principales |
| --- | --- | --- |
| `organizations` | Empresa; `code` (`citext`) se escribe en el login | `UNIQUE(code)`; `status` `active`/`suspended` |
| `branches` | Sucursales | `UNIQUE(organization_id, code)` |
| `warehouses` | Almacenes de una sucursal | FK `(organization_id, branch_id)`; un solo `is_default` por sucursal (índice parcial) |
| `users` | Usuarios con PIN (hash Argon2id), estado, bloqueo y `session_version` | `users_org_username_key` = `UNIQUE(organization_id, username)` (`citext`) |
| `employees` | Perfil del trabajador, uno por usuario | `UNIQUE(user_id)`; `employees_org_employee_number_key` = `UNIQUE(organization_id, employee_number)`; FK `employees_org_branch_fkey` |
| `roles` | Roles por organización (`is_system` para los del seed) | `UNIQUE(organization_id, code)` |
| `permissions` | Catálogo global (sin `organization_id`); fuente: `src/modules/authz/permissions.ts` | `UNIQUE(code)` |
| `role_permissions` | Matriz rol → permiso | PK `(role_id, permission_id)` |
| `user_roles` | Roles de cada usuario | PK `(user_id, role_id)`; FK `user_roles_org_role_fkey` = `(organization_id, role_id) → roles` |
| `refresh_tokens` | Refresh tokens del paquete `@nestjs/authentication` (hash, familia, uso, revocación) | índices por `family_id`, `user_id`, `family_expires_at` |
| `audit_logs` | Auditoría, solo inserción (sin `updated_at`) | índices `(organization_id, created_at DESC)` y `(organization_id, entity_type, entity_id)` |

**Integridad entre organizaciones.** Toda tabla con `organization_id` e `id` propio lleva
`UNIQUE(organization_id, id)`, y cada referencia a otra entidad de la organización es una FK compuesta
`(organization_id, x_id) → tabla(organization_id, id)`. Así la base de datos rechaza, por ejemplo, un
`user_roles` con el usuario de una organización y el rol de otra, aunque la API tuviera un bug. Esas FK usan
`ON DELETE RESTRICT` (o `CASCADE` donde la fila hija no tiene sentido sola), nunca `SET NULL`, que pondría
`organization_id` en NULL.

**Nombres fijados con `map:`.** Con `@prisma/adapter-pg` el error de Prisma no trae `meta.target`: la
restricción viene en `meta.driverAdapterError.cause.constraint.index`. `src/common/prisma-errors.ts` traduce por
ese nombre, así que estos cuatro se fijan en `schema.prisma` y no deben cambiar:

| Restricción | Error de la API |
| --- | --- |
| `users_org_username_key` | 409 `username_taken` |
| `employees_org_employee_number_key` | 409 `employee_number_taken` |
| `user_roles_org_role_fkey` | 400 `invalid_role` |
| `employees_org_branch_fkey` | 400 `invalid_branch` |

Una restricción que no está en la tabla se relanza (500 y log `error`).

**CHECK manuales** (al final de `migration.sql`): formato de `organizations.code`, `branches.code`,
`roles.code`, `permissions.code`, `audit_logs.action` y `users.username` (en las columnas `citext` la regex se
aplica sobre `::text`); `failed_pin_attempts >= 0`; `session_version >= 1`; `pin_hash LIKE '$argon2id$%'`;
`(status = 'inactive') = (deactivated_at IS NOT NULL)`; largo de `employee_number` entre 1 y 20.

## Tablas de `catalog`

Mismas convenciones que `auth_rbac`: PK `uuid` v7 (salvo `sequences`, PK compuesta), `timestamptz(3)`,
`UNIQUE(organization_id, id)` y FK compuestas `ON DELETE RESTRICT`. Las entidades raíz (`units`, `categories`,
`brands`, `products`, `sequences`) tienen FK directa a `organizations`; las hijas cuelgan del padre por FK
compuesta. `created_by` apunta a `users` por `(organization_id, created_by)`. No hay borrado físico salvo en
`barcodes` y `product_images`. Las ocho tablas que el POS descargará llevan índice `(organization_id, updated_at)`
para el futuro `/sync/pull`; `sequences` no (es estado del servidor).

| Tabla | Para qué | Restricciones principales |
| --- | --- | --- |
| `sequences` | Contadores por organización (`internal_barcode`, `sku`), incrementados con `INSERT … ON CONFLICT DO UPDATE … RETURNING` | PK `(organization_id, code)` |
| `units` | Unidades de medida (`pza`, `kg`, …) con fracción y precisión | `units_org_code_key` = `UNIQUE(organization_id, code)` (`citext`) |
| `categories` | Árbol de categorías (hasta 3 niveles) | `categories_org_parent_name_key` = `UNIQUE(organization_id, parent_id, name)`; `categories_org_root_name_key` = `UNIQUE(organization_id, name) WHERE parent_id IS NULL` (parcial, raíces); FK `categories_org_parent_fkey` |
| `brands` | Marcas | `brands_org_name_key` = `UNIQUE(organization_id, name)` (`citext`) |
| `products` | Producto: nombre, `search_name` normalizado, perfil de IVA (`tax_profile`), claves SAT, IEPS previsto (siempre NULL) | FK `products_org_category_fkey`, `products_org_brand_fkey`, `products_org_unit_fkey`; GIN trigram `products_search_name_trgm_idx` |
| `product_variants` | Variantes con SKU y atributos (`jsonb`, máx. 5) | `product_variants_org_sku_key` = `UNIQUE(organization_id, sku)` (`citext`) |
| `product_prices` | Historial de precios con IVA incluido (`price`, `base`, `tax`, `tax_rate`, `valid_from`/`valid_to`); filas inmutables salvo `valid_to` | `product_prices_one_current_key` = un solo precio vigente por variante (`UNIQUE(variant_id) WHERE valid_to IS NULL`); índice `(organization_id, variant_id, valid_from DESC)` |
| `barcodes` | Códigos de barras de una variante (`captured`/`generated`), distinguen mayúsculas | `barcodes_org_code_key` = `UNIQUE(organization_id, code)`; `barcodes_one_primary_key` = un principal por variante (parcial); GIN trigram `barcodes_code_trgm_idx` |
| `product_images` | Metadatos de imágenes en S3/MinIO (`object_key`, tipo, tamaño, posición) | `UNIQUE(object_key)`; `product_images_one_primary_key` = una principal por producto (parcial) |

Enums: `tax_profile` (`IVA_16`, `IVA_8`, `IVA_0`, `EXENTO`), `ieps_factor` (`tasa`, `cuota`; sin uso en esta
fase), `price_change_reason` (`initial`, `price_changed`, `tax_profile_changed`), `barcode_source`
(`captured`, `generated`).

**CHECK manuales** (al final de `migration.sql`): formato de `sequences.code`, `units.code`, `sku` y
`barcodes.code`; largo de nombres (`units`, `categories`, `brands`, `products`, `product_variants`), `symbol` y
`description`; `allows_fraction ⇔ precision` 1–3 (o 0 sin fracción); claves SAT (`sat_unit_key`
`^[A-Z0-9]{1,3}$`, `sat_product_key` de 8 dígitos); IEPS (`ieps_factor` y `ieps_value` juntos y `>= 0`);
`attributes` arreglo de a lo sumo 5; precio entre 0.01 y 9 999 999.99 con `base + tax = price`; tasa acorde al
perfil (`IVA_0`/`EXENTO` con tasa e IVA 0); `valid_to >= valid_from`; códigos generados `^20[0-9]{11}$`; tipo de
imagen JPEG/PNG/WebP, tamaño `> 0`, `position >= 0` y `object_key` con prefijo `<organization_id>/`;
`categories.parent_id <> id`; `sequences.next_value >= 1`.

## Tablas de `inventory`

Mismas convenciones: PK `uuid` v7 (`uuidv7()` en el SQL de bloqueo), `timestamptz(3)`, `UNIQUE(organization_id,
id)` y FK compuestas `ON DELETE RESTRICT`. Cantidades `Decimal(13, 3)`, costos `Decimal(14, 4)`. Las
restricciones que la API traduce a errores tienen nombre fijo (`map:`), igual que en el catálogo.

| Tabla | Para qué | Restricciones principales |
| --- | --- | --- |
| `inventories` | Saldo por variante y almacén: `on_hand`, `reserved_quantity`, `average_cost`, `minimum_quantity`, `last_movement_seq` | `inventories_org_variant_warehouse_key` = `UNIQUE(organization_id, variant_id, warehouse_id)`; FK `inventories_org_variant_fkey`, `inventories_org_warehouse_fkey`; índices `(organization_id, warehouse_id)` y `(organization_id, updated_at)` |
| `inventory_movements` | Libro de movimientos, **solo inserción**: tipo, cantidad con signo, costo, existencia y promedio resultantes, documento de origen, autor | `inventory_movements_kardex_key` = `UNIQUE(organization_id, variant_id, warehouse_id, sequence)`; `inventory_movements_adjustment_variant_key`; `inventory_movements_transfer_variant_type_key`; FK al saldo por `(organization_id, variant_id, warehouse_id)` |
| `stock_adjustments` / `stock_adjustment_items` | Ajustes (folio `AJ-`, motivo, estado) y sus partidas (dirección, cantidad, contada, esperada, diferencia, costo) | `stock_adjustments_org_folio_key`; `stock_adjustment_items_adjustment_variant_key` (variante sin repetir) |
| `stock_transfers` / `stock_transfer_items` | Transferencias (folio `TR-`, origen, destino, estado) y sus partidas (cantidad, costo enviado, recibida, faltante) | `stock_transfers_org_folio_key`; `stock_transfer_items_transfer_variant_key`; FK `stock_transfers_org_source_fkey` / `_destination_fkey` |
| `stock_lots` | Lotes, sin lógica en esta fase | — |
| `inventory_operations` | Claves de idempotencia: tipo de operación, documento y hash de la petición | PK `inventory_operations_pkey` = `(organization_id, operation_id)`; una operación por documento y tipo (`inventory_operations_adjustment_kind_key`, `inventory_operations_transfer_kind_key`) |

Enums: `inventory_movement_type`, `stock_adjustment_reason`, `stock_adjustment_status`, `stock_transfer_status`,
`stock_direction`, `inventory_operation_kind`.

**Libro inmutable.** El trigger `inventory_movements_no_update_delete` (función `inventory_movements_immutable`)
rechaza todo `UPDATE` y `DELETE` sobre `inventory_movements` con "inventory_movements es de solo inserción". Sin
`ERRCODE` propio: llega a Prisma como error genérico (500). `TRUNCATE` sigue funcionando.

**CHECK manuales** (30, al final de `migration.sql`): en `warehouses`, `warehouses_code_check`
(`^[a-z0-9_-]{1,16}$`) y `warehouses_name_check` (1–60); saldo con `on_hand >= 0`, reservado ≥ 0, costo y mínimo
en rango y `last_movement_seq >= 0`; movimientos con `sequence >= 1`, signo de la cantidad acorde al tipo, costo
obligatorio en entradas y exactamente un documento para ajustes y transferencias (ninguno para los tipos
reservados); folios `^AJ-[0-9]{6,}$` y `^TR-[0-9]{6,}$`, notas 1–500, fechas acordes al estado; partidas con
`line_number` 1–200, cantidad y contada en rango, coherencia de conteo (`difference = counted − expected` y
dirección según el signo), origen ≠ destino y `quantity = received + shortage` al recibir; `request_hash` de 64
caracteres hex y documento acorde al tipo de operación.

## Seed

`npm run db:seed` (`prisma db seed` → `jiti prisma/seed.ts`) es idempotente: se puede correr varias veces y deja
el mismo resultado. Necesita `SEED_ADMIN_PIN` en `.env` (6 dígitos que cumplan la política; `.env.example` trae
uno solo para desarrollo). Crea o actualiza:

- los permisos del catálogo,
- la organización `demo` con la sucursal `matriz` y el almacén `principal` (por defecto),
- los cuatro roles de sistema con sus permisos exactamente como `ROLE_MATRIX`,
- el usuario `admin` (empleado `ADM-001`, rol `admin`, `must_change_pin = true`) **solo si no existe**. Si ya
  existe no toca su PIN, estado ni bloqueo,
- las ocho unidades de medida (`pza`, `kg`, `g`, `l`, `ml`, `m`, `caja`, `paq`; no pisa las que ya existan),
- un catálogo de ejemplo de 5 productos (`src/database/seed/catalog-seed.ts`, `DEMO_CATALOG`) con categorías,
  marcas, variantes, precio inicial y códigos EAN-13. Un producto se identifica por el SKU de su primera
  variante: si ya existe, se salta completo (no se actualiza). No se audita.

Con `SEED_EXTRA_ORGANIZATION=true` repite lo mismo para `demo-b` (solo para probar el aislamiento entre
organizaciones en local), con otro catálogo de 4 productos (`DEMO_B_CATALOG`) sin nombres, SKU ni códigos en
común con el de `demo`. El resumen impreso agrega `catálogo: N creados, M ya existían` por organización.

Después del catálogo, cada organización recibe existencias de ejemplo en `principal`
(`src/database/seed/inventory-seed.ts`, `DEMO_INVENTORY` y `DEMO_B_INVENTORY`): un ajuste `initial_stock`
aplicado, sin actor, con sus movimientos del ledger y los mínimos de la tabla de
`../04-business-rules/inventario.md`. Una línea se salta si la variante no existe o ya tiene movimientos
(`last_movement_seq > 0`), y todas si `principal` falta o está inactivo; una segunda corrida no crea ajustes ni
consume folios. El resumen imprime `inventario: N con existencia, M saltadas`. `npm run db:seed:qa` siembra las de
`demo-b` con la misma regla, así que correr los dos seeds en cualquier orden no duplica nada.

`npm run db:seed:qa` crea los usuarios de prueba de `demo-b` (ver `../05-testing/README.md`, "Credenciales de
prueba").

Las convenciones para los modelos futuros están en `../02-architecture/README.md`.

## Conexión manual

```bash
docker compose exec postgres psql -U cobros -d cobros
```
