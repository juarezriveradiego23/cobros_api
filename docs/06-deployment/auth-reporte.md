# Reporte: autenticación, usuarios, trabajadores y RBAC (fase 3)

Fecha: 2026-12-21. Entorno: equipo Linux local (sin servidor). Repos:

- Backend: `/var/www/html/cobros/cobros_api` (NestJS 12, Prisma 7.10.1, PostgreSQL 18 en `127.0.0.1:5433`, Redis 8 en `127.0.0.1:6379`).
- Frontend: `/var/www/html/cobros/cobros_front` (Flutter 3.50.3, `package:material_ui/material_ui.dart`).

Los dos repos se trabajaron en la rama `feature/auth` (creada desde `develop`) y se integraron a `develop` con `merge --no-ff`. No se hizo push y no se tocó `main`.

## 1. Decisiones tomadas con el usuario

| # | Decisión | Cómo quedó |
| --- | --- | --- |
| 1 | Login con usuario + PIN | PIN numérico de 6 dígitos, hash Argon2id, bloqueo tras 5 intentos fallidos durante 15 minutos, rate limiting por IP, mensajes genéricos ("usuario o PIN incorrectos"). |
| 2 | Roles Administrador, Gerente, Cajero, Almacenista | RBAC por permisos con la convención `<dominio>.<acción>` y matriz sembrada por el seed. |
| 3 | Precios con IVA incluido | México, IVA 16 %. Solo se documentó en `docs/04-business-rules/iva.md` para el catálogo (módulo siguiente). |
| 4 | El administrador restablece el PIN | Asigna un PIN temporal, el usuario debe cambiarlo en su siguiente inicio (`must_change_pin`) y se revocan sus sesiones. |

## 2. Qué se implementó

### Backend (`cobros_api`)

- **Migración `auth_rbac`** (después de `init_infra`): `organizations`, `branches`, `warehouses` (solo estructura, con almacén por defecto en el seed), `users`, `employees`, `roles`, `permissions`, `role_permissions`, `user_roles`, `refresh_tokens` y `audit_logs`. PK UUID v7, `timestamptz(3)`, snake_case con `@map`/`@@map`, 11 CHECK escritas a mano y FK compuestas `(organization_id, x_id)` para que la BD rechace relaciones entre organizaciones distintas.
- **Autenticación** (`src/modules/auth`, sobre `@nestjs/authentication`): `POST /api/v1/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/change-pin` y `GET /auth/me`. Access JWT corto (`JWT_ACCESS_TTL`, 15 min) con `sub`, `org` y `sv` (versión de sesión). Refresh opaco rotativo guardado como SHA-256, con familias y revocación de toda la familia si se reutiliza un refresh ya rotado.
- **Cliente web**: con la cabecera `X-Cobros-Client: web`, el refresh va en la cookie `__Secure-cobros_rt` (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth`) y no en el cuerpo. La misma cabecera es la defensa anti-CSRF, y además se exige un `Origin` permitido.
- **Autorización** (`src/modules/authz`): guards globales en orden fijo (throttler, JWT, cambio de PIN obligatorio, permisos), `@Public()`, `@RequirePermissions(...)` y una comprobación al arrancar que impide rutas sin declarar. Regla anti-escalada `canManage`: un actor solo asigna roles y administra usuarios cuyos permisos son un subconjunto de los suyos.
- **Usuarios, roles y sucursales**: listar (con `status`, `search`, `page`, `pageSize`), ver, crear con PIN temporal, actualizar datos y roles, desactivar, reactivar y `POST /users/:id/reset-pin`; `GET /roles` con sus permisos y `GET /branches`. Todas las consultas filtran por la organización del token.
- **Auditoría** (`src/modules/audit`): login fallido, bloqueo, reutilización de refresh, logout, cambio y restablecimiento de PIN, altas, bajas, reactivaciones y cambios de roles. La metadata descarta claves con secretos.
- **Seed idempotente** (`npm run db:seed`): organización `demo`, sucursal, almacén por defecto, 8 permisos, 4 roles con su matriz y el usuario `admin` con `must_change_pin=true` y PIN de `SEED_ADMIN_PIN`. `SEED_EXTRA_ORGANIZATION=true` crea `demo-b` para probar el aislamiento.
- **Logs**: `redact` de PIN, tokens y cookies en pino.
- **Documentación**: `docs/03-api/auth.md` (contrato, cookies, catálogo de `errorCode`), `docs/04-business-rules/` (`pin-y-bloqueo.md`, `roles-y-permisos.md`, `iva.md`), `docs/02-architecture/auth.md` (contexto organizacional, guards, sesiones, CSRF, nota offline), `docs/04-database/README.md` y `docs/05-testing/README.md`.

Matriz sembrada:

| Permiso | Administrador | Gerente | Cajero | Almacenista |
| --- | :-: | :-: | :-: | :-: |
| `users.read`, `users.create`, `users.update`, `users.deactivate`, `users.reset_pin` | ✔ | ✔ | | |
| `roles.read`, `branches.read` | ✔ | ✔ | | |
| `roles.manage` (reservado, sin endpoint) | ✔ | | | |

Cajero y Almacenista recibirán `sales.*` e `inventory.*` en sus módulos.

### Frontend (`cobros_front`)

- `features/auth` (data/domain/presentation): login con usuario + PIN y teclado numérico táctil (`PinPad`), cambio obligatorio de PIN, pantalla de inicio provisional con usuario, rol y sucursal, y cierre de sesión.
- Código de organización: por defecto `ORGANIZATION_CODE` (dart-define, `demo`), y el último código usado con éxito se guarda en Drift. La pantalla lo muestra con la opción "Cambiar".
- Guards de `go_router` (splash al restaurar, login sin sesión, cambio de PIN si aplica, permisos para `/users*`).
- `AuthInterceptor` de Dio: adjunta el access token y renueva una sola vez ante 401 (single-flight, sin bucles). Si la API rechaza el refresh, cierra la sesión una vez. Si la renovación falla por red, 5xx o 429, conserva la sesión y el refresh guardado.
- Almacenamiento de tokens: en nativo, refresh en `flutter_secure_storage`; en web, refresh en la cookie HttpOnly (Dio con `withCredentials`) y access token solo en memoria.
- `features/users`: lista, alta, edición de datos y roles, desactivar/reactivar y restablecer PIN, visibles según los permisos del usuario. La autorización real la hace el backend.
- README: cómo iniciar sesión con el usuario del seed y cómo validar el flujo web en Chrome.

## 3. Decisiones de diseño y su justificación

- **`@nestjs/authentication` en lugar de escribir tokens con `@nestjs/jwt`.** Ya trae refresh opaco hasheado, rotación, familias con vida absoluta y detección de reutilización con compare-and-set, que cubre también dos peticiones simultáneas.
- **Validación del usuario en cada petición.** `JwtAuth.validate()` carga al usuario y compara `sv`. Desactivar a alguien o restablecer su PIN invalida sus access tokens al instante, no 15 minutos después.
- **Bloqueo en BD, no en memoria.** El intento se reserva con un `UPDATE` atómico antes de verificar el PIN, así sobrevive reinicios y no se puede saltar con peticiones en paralelo. Un hash ficticio iguala los tiempos cuando el usuario no existe. El PIN tiene poca entropía, por eso el bloqueo es el control principal y el throttling por IP es una capa extra.
- **Argon2id con `node:crypto`** (m=19456, t=2, p=1, el mínimo de OWASP): sin dependencia nativa, así funciona igual en Windows. Tarda 40–50 ms en esta máquina.
- **Código de organización en el login.** El username es único por organización. Un valor por defecto más el último código usado evita escribirlo en cada login en el POS y no obliga a una build por cliente. Un código inexistente o una organización suspendida dan el mismo 401 genérico.
- **Cabecera `X-Cobros-Client: web`** para distinguir web de nativo. Inferirlo de `Origin` es frágil, un campo en el cuerpo no protege contra CSRF, y la cabecera personalizada obliga a un preflight que CORS solo aprueba a orígenes permitidos.
- **FK compuestas** para el aislamiento entre organizaciones: aunque la API tuviera un bug, la BD rechaza relaciones cruzadas. El contexto sale del JWT, nunca del cuerpo, y un recurso de otra organización responde 404.
- **Sin `organization_settings` ni módulos `organizations`/`employees`.** Hoy no hay ajustes que guardar (el IVA lo usará el catálogo). El empleado se escribe junto con su usuario en la misma transacción y la organización solo se lee en login y en `validate()`. Se crearán cuando lleguen sus CRUD.
- **Sin `deleted_at` en usuarios.** Se desactivan con `status` + `deactivated_at`, coherentes por una CHECK.
- **`permissions` global y roles por organización.** Los permisos son parte del código (constantes TypeScript, así un permiso mal escrito no compila). Cada organización podrá ajustar su matriz en el futuro.
- **BD de pruebas separada `cobros_test`** en el mismo contenedor: las e2e no dejan basura en `cobros`.
- **Throttler con almacenamiento en memoria.** Basta con una sola instancia local. El adaptador de Redis de la comunidad declara compatibilidad solo hasta Nest 11.

### Correcciones de la revisión de diseño (R1–R8)

| # | Hallazgo | Corrección aplicada |
| --- | --- | --- |
| R1 (MEDIUM) | Con `@prisma/adapter-pg`, P2002/P2003 no traen `meta.target`: un username duplicado habría dado 500. | `src/common/prisma-errors.ts` identifica la restricción por `meta.driverAdapterError.cause.constraint.index`. Los nombres se fijaron con `map:` (`users_org_username_key`, `employees_org_employee_number_key`, `user_roles_org_role_fkey`, `employees_org_branch_fkey`). Una restricción desconocida se relanza (500 y log `error`). |
| R2 | `AuthService.refresh` usaba un `res` fuera de su firma. | Los handlers reciben `@Res({ passthrough: true })` y lo pasan al servicio. Solo `AuthService` pone o borra la cookie, y solo para web. |
| R3 | Los contadores del throttler son por endpoint, no por tipo. | Se conservó la clave por defecto y se documentó "por endpoint e IP" (D1). AC 18 se reformuló para probar un 429 real en login y en refresh. |
| R4 | `ParseUUIDPipe` responde 400 sin `errorCode`. | `UuidParamPipe` compartido con 400 `validation_failed`. |
| R5 | Bajo `jiti`, un error de Prisma en el seed salía como `TypeError`. | El seed usa `errorFormat: 'minimal'` y un `catch` que imprime el mensaje y sale con código 1. |
| R6 | Faltaba el filtro por organización en `GET /roles` y `GET /branches`. | Ambos filtran por `actor.organizationId` (sucursales, solo activas). |
| R7 | `test.env` sin `REDIS_*` y error poco claro sin `DATABASE_URL`. | Se agregaron `REDIS_HOST`/`REDIS_PORT` y un mensaje en español cuando falta la URL. |
| R8 | En development, la comprobación de `Origin` acepta cualquier `localhost`. | `corsPolicyFrom(config)` compartido entre CORS y auth. Documentado: fuera de development solo cuentan los `CORS_ORIGINS` exactos. |

### Decisiones del plan (D1–D4)

- **D1. Throttler por endpoint, sin `generateKey` propio.** El bloqueo en BD ya limita a 5 verificaciones por ventana, así que un presupuesto común para login y change-pin no aporta seguridad. El throttler `refresh` existe para tener un límite más alto (300 frente a 30 cada 15 min).
- **D2. `SEED_ADMIN_PIN` en el `.env` local** con el valor de desarrollo de `.env.example`, sin tocar otras claves.
- **D3. Pruebas en vivo con usuarios propios.** Nunca se bloquea ni se cambia el PIN de `admin@demo`, que usa la prueba de integración del front. Lo que necesita un admin con PIN cambiado usa `admin@demo-b`.
- **D4. Backend completo antes del front**, para que el contrato del front salga de los DTO reales.

### Desviaciones documentadas

- `employees`: Prisma rechaza la relación 1:1 con FK compuesta si los campos no son únicos tal cual, así que se agregó `@@unique([organizationId, userId])` además de `userId @unique` (equivalente, porque `user_id` determina la organización).
- FK directas `organization_id → organizations` en las tablas raíz (`branches`, `users`, `roles`, `audit_logs`). Las demás llegan a la organización por su FK compuesta.
- Login con organización suspendida: 401 `invalid_credentials` con log `warn` y sin fila de auditoría, igual que una organización inexistente.
- Prisma no escapa `%` ni `_` en `contains`, así que la búsqueda de usuarios los escapa a mano (`escapeLike`).
- Iteración 2 de la revisión de código. (1) El interceptor del front borraba el refresh ante errores transitorios; ahora conserva la sesión ante red, 5xx o 429. (2) A petición del usuario (opción A), el 5.º PIN actual incorrecto en `change-pin` responde 403 `account_locked` en lugar de 400, con el mismo bloqueo, revocación y auditoría.

## 4. Resultados de la verificación

| Verificación | Resultado |
| --- | --- |
| `npm run lint` / `npm run build` | Sin avisos / OK |
| `npm test` | 17 archivos, 110 pruebas, 0 fallos |
| `npm run test:e2e` (contra `cobros_test`) | 8 archivos, 75 pruebas, 0 fallos |
| Migración | Segundo `npx prisma migrate dev`: "Already in sync" (sin drift) |
| Seed ×2 | Conteos y hash del admin iguales entre corridas; la 2.ª no crea ni actualiza nada |
| BD de desarrollo tras e2e | Conteos de las 11 tablas de `cobros` idénticos antes y después |
| curl: login, `/auth/me` con y sin token (AC-001) | 200; 401 `missing_credentials` |
| curl: rotación y reutilización de refresh | Refresh viejo → 401 y familia revocada; auditoría `auth.refresh_token_reused` |
| curl: bloqueo | 5 PIN incorrectos → 401; 6.º con PIN correcto → 401; `auth.account_locked` |
| curl: Cajero en administración (AC-002) | 403 `permission_denied` en 5 endpoints |
| curl: otra organización (AC-014) | 404 `user_not_found` ×4, 0 ids comunes en roles y sucursales, 400 `invalid_role` |
| curl: cookie web | `Set-Cookie` HttpOnly/Secure/SameSite=Strict; refresh con cabecera 200; sin cabecera 403 `csrf_header_required`; `Origin` ajeno o ausente 403 `origin_not_allowed`; logout borra la cookie |
| curl: restablecer PIN | Refresh y access viejos → 401; login con temporal → `mustChangePin=true`; 403 `pin_change_required` hasta cambiarlo |
| Logs sin secretos | 0 coincidencias de 30 cadenas (PIN, tokens, cookies) |
| `flutter analyze` / `flutter test` | Sin problemas / 61 pruebas pasan |
| `flutter build web` / `flutter build linux` | OK / OK |
| Integración Linux con login real | 2 pruebas pasan; login 200 y logout 204 contra la API |
| `package:flutter/material.dart` | 0 usos en `lib`, `test` e `integration_test` |

La revisión de código final quedó **APPROVED** sin hallazgos abiertos.

## 5. Commits y ramas

### `cobros_api` (`feature/auth` → `develop`)

```
4e5f2f6 fix: responder 403 account_locked en el intento de change-pin que bloquea la cuenta
a444d97 docs: contrato de auth, reglas de PIN/roles/IVA, arquitectura y pruebas
33573cf test: e2e de usuarios, aislamiento entre organizaciones y seed
f163abe feat: administración de usuarios, roles y sucursales
2f958bf test: e2e de autenticación, logs, throttling y almacén de refresh
ec9a014 feat: RBAC por permisos, guards globales en orden y rate limiting
95aa70f feat: módulo de autenticación con PIN, refresh rotativo y cookie web
b095748 feat: servicio de auditoría
9508ddc test: BD de pruebas cobros_test, fixtures y destino de logs sustituible
0c55627 feat: seed idempotente de organización demo, roles, permisos y admin
560b914 feat: permisos, matriz de roles y política/hash de PIN
f463ab0 feat: esquema multiempresa de auth y RBAC (migración auth_rbac)
08fd0d1 chore: dependencias de auth y helpers comunes (cors, duración, errores Prisma, UUID)
```

Más el commit de este reporte y el merge `Merge feature/auth` en `develop` (ver `git log develop`).

### `cobros_front` (`feature/auth` → `develop`)

```
a209106 test: el 5.º PIN actual incorrecto cierra la sesión con el aviso de bloqueo
28f6328 fix: conservar la sesión y el refresh si la renovación falla por red, 5xx o 429
29c1f01 docs: inicio de sesión y validación web en el README
8f6f01a test: integración de login real
b6df777 feat: administración de usuarios en la app
69fef63 feat: login con PIN, cambio obligatorio de PIN, inicio y guards de navegación
6f29f6c feat: repositorio y controlador de sesión (nativo y web)
2189916 feat: interceptor de autenticación single-flight y almacenamiento de tokens
```

Más el merge `Merge feature/auth` en `develop`. Sin push en ninguno de los dos repos.

## 6. Estado que queda

- API detenida. Contenedores `cobros-postgres-1` y `cobros-redis-1` corriendo.
- BD `cobros`: organizaciones `demo` y `demo-b`. `admin@demo` sin cambios (`must_change_pin=true`). En `demo-b`, el admin tiene el PIN cambiado y los usuarios de prueba `curl-cajero` y `curl-lock` están desactivados.

## 7. Pendientes

- **Validar el flujo web en Chrome** a mano (pasos en el README del front). No se probó en navegador si Chrome y Firefox guardan la cookie `__Secure-` desde `http://localhost`; el respaldo es `AUTH_COOKIE_SECURE=false`.
- **Medir Argon2 en el equipo Windows.**
- **Login offline** (spec 7.1): fuera de alcance; las decisiones lo dejan posible (ver `docs/02-architecture/auth.md`). Falta decidir duración de la sesión offline, bloqueo local y borrado remoto.
- **Varias pestañas web:** dos pestañas que renuevan a la vez se toman como reutilización y cierran la sesión. Mitigación futura: Web Locks API + `BroadcastChannel`.
- **Cuando haya servidor:** throttler con Redis, `app.enableCsrfProtection()` global con HTTPS, caché de permisos en Redis.
- **Fuera de alcance de este módulo:** edición de la matriz de roles (`roles.manage` reservado), endpoint del catálogo de permisos, gestión de sesiones por dispositivo, CRUD de organizaciones, sucursales y almacenes, un usuario en varias sucursales, MFA.
- **Siguiente módulo:** catálogo con precios con IVA incluido del 16 % (regla en `docs/04-business-rules/iva.md`).
- Push de `develop` a `origin` en ambos repos cuando el usuario lo decida.
