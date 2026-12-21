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

## Seed

`npm run db:seed` (`prisma db seed` → `jiti prisma/seed.ts`) es idempotente: se puede correr varias veces y deja
el mismo resultado. Necesita `SEED_ADMIN_PIN` en `.env` (6 dígitos que cumplan la política; `.env.example` trae
uno solo para desarrollo). Crea o actualiza:

- los permisos del catálogo,
- la organización `demo` con la sucursal `matriz` y el almacén `principal` (por defecto),
- los cuatro roles de sistema con sus permisos exactamente como `ROLE_MATRIX`,
- el usuario `admin` (empleado `ADM-001`, rol `admin`, `must_change_pin = true`) **solo si no existe**. Si ya
  existe no toca su PIN, estado ni bloqueo.

Con `SEED_EXTRA_ORGANIZATION=true` repite lo mismo para `demo-b` (solo para probar el aislamiento entre
organizaciones en local).

Las convenciones para los modelos futuros están en `../02-architecture/README.md`.

## Conexión manual

```bash
docker compose exec postgres psql -U cobros -d cobros
```
