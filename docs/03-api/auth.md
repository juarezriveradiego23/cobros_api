# Autenticación, usuarios, roles y sucursales

Contrato de los endpoints de sesión y de administración de usuarios. Prefijo de todas las rutas: `/api/v1`.
Swagger los muestra en `http://localhost:3000/api/docs` (etiquetas `auth`, `users`, `roles`, `branches`).

## Reglas generales

- Los endpoints protegidos piden `Authorization: Bearer <accessToken>`. Sin token, o con uno inválido o
  vencido, responden 401.
- El contexto organizacional sale del token. Ningún cuerpo ni query acepta `organizationId`; un id de otra
  organización responde 404, igual que uno inexistente.
- Los campos que no están en el DTO producen 400 (`forbidNonWhitelisted`).
- Formato de error:

  ```json
  { "statusCode": 409, "message": "Ya existe un usuario con ese nombre en la organización", "error": "Conflict", "errorCode": "username_taken" }
  ```

  Los 400 de validación traen `message` como lista y no traen `statusCode`:
  `{ "message": ["username debe tener de 3 a 32 letras, números, puntos o guiones"], "errorCode": "validation_failed" }`.
- Un usuario con `mustChangePin=true` solo puede usar `GET /auth/me`, `POST /auth/change-pin`, `refresh` y
  `logout`. Lo demás responde 403 `pin_change_required`.
- Las respuestas nunca incluyen el hash del PIN.

## Cliente web y cliente nativo

La cabecera `X-Cobros-Client: web` solo tiene efecto en `login`, `refresh`, `logout` y `change-pin`. Cualquier
otro valor, o su ausencia, es cliente nativo.

| | Nativo | Web (`X-Cobros-Client: web`) |
| --- | --- | --- |
| Refresh token | En el cuerpo de la respuesta (`refreshToken`) y en el cuerpo de `refresh`/`logout` | En la cookie `__Secure-cobros_rt` (o `cobros_rt` con `AUTH_COOKIE_SECURE=false`); nunca en el cuerpo |
| Cookie | — | `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth`, `Max-Age=604800` (7 días) |
| `Origin` | No se revisa | Obligatorio y permitido por la política CORS; si no, 403 `origin_not_allowed` |

Reglas de `refresh` y `logout`:

1. Con la cabecera web: se lee la cookie y se ignora el cuerpo. Sin cookie, `refresh` responde 401
   `invalid_refresh_token` y `logout` 204.
2. Sin la cabecera y con `refreshToken` en el cuerpo: modo nativo.
3. Sin la cabecera, sin cuerpo y con la cookie presente: 403 `csrf_header_required` (defensa anti-CSRF).
4. Sin la cabecera, sin cuerpo y sin cookie: `refresh` responde 400 `refresh_token_required`; `logout` 204.

Cualquier 401 de `refresh` en web borra la cookie. CORS expone `Retry-After` para que el front lea los 429.

## Sesión (`auth`)

| Endpoint | Autenticación | Entrada | 2xx | Errores |
| --- | --- | --- | --- | --- |
| `POST /auth/login` | pública | `{ organizationCode, username, pin }` | 200 `LoginResponse` | 400 `validation_failed` · 401 `invalid_credentials` · 403 `origin_not_allowed` · 429 |
| `POST /auth/refresh` | pública | nativo `{ refreshToken }` · web cookie | 200 `TokenResponse` | 400 `refresh_token_required` / `validation_failed` · 401 `invalid_refresh_token` · 403 `csrf_header_required` / `origin_not_allowed` · 429 |
| `POST /auth/logout` | pública | igual que refresh | 204 siempre, aunque el token sea desconocido | 400 `validation_failed` · 403 `csrf_header_required` / `origin_not_allowed` · 429 |
| `GET /auth/me` | cualquier usuario, también con `mustChangePin` | — | 200 `Me` | 401 |
| `POST /auth/change-pin` | cualquier usuario, también con `mustChangePin` | `{ currentPin, newPin }` | 200 `LoginResponse` (tokens nuevos; cookie nueva en web) | 400 `invalid_current_pin` / `pin_policy_violation` / `validation_failed` · 401 · 403 `account_locked` / `origin_not_allowed` · 429 |

- `organizationCode` y `username` se normalizan (trim y minúsculas). `pin` son 6 dígitos como texto.
- El 401 del login es el mismo para organización, usuario o PIN incorrectos, usuario inactivo y cuenta
  bloqueada: "Usuario o PIN incorrectos. Después de 5 intentos fallidos la cuenta se bloquea 15 minutos."
- Un PIN actual incorrecto en `change-pin` es **400**, no 401, para que el cliente no lo confunda con un token
  vencido. Cuenta para el bloqueo: los intentos 1.º a 4.º responden 400 `invalid_current_pin`, y el que llega a
  5 bloquea la cuenta, cierra todas las sesiones del usuario y responde **403 `account_locked`**. Con la cuenta
  ya bloqueada, `change-pin` responde 403 `account_locked` sin verificar nada.
- Un `change-pin` correcto cierra las demás sesiones del usuario.

```ts
TokenResponse = { accessToken: string; tokenType: 'Bearer'; expiresIn: number /* segundos, 900 */; refreshToken?: string /* solo nativo */ }
LoginResponse = TokenResponse & { user: Me }
Me = {
  id: string; username: string; mustChangePin: boolean;
  organization: { id: string; code: string; name: string };
  branch: { id: string; code: string; name: string } | null;
  employee: { id: string; employeeNumber: string; firstName: string; lastName: string } | null;
  roles: { code: string; name: string }[];   // ordenados por code
  permissions: string[];                      // ordenados
}
```

## Usuarios (`users`)

| Endpoint | Permiso | Entrada | 2xx | Errores |
| --- | --- | --- | --- | --- |
| `GET /users` | `users.read` | `?status&search&page&pageSize` | 200 `UserPage` (orden: `username`) | 400 · 403 |
| `GET /users/:id` | `users.read` | — | 200 `UserDetail` | 400 · 404 `user_not_found` |
| `POST /users` | `users.create` | `{ username, temporaryPin, firstName, lastName, employeeNumber, branchId, roleIds }` | 201 `UserDetail` (`mustChangePin=true`) | 400 `invalid_branch` / `invalid_role` / `pin_policy_violation` / `validation_failed` · 403 `insufficient_privilege` · 409 `username_taken` / `employee_number_taken` |
| `PATCH /users/:id` | `users.update` | al menos uno de `{ firstName, lastName, employeeNumber, branchId, roleIds }` | 200 `UserDetail` | 400 · 403 `insufficient_privilege` · 404 · 409 `employee_number_taken` / `last_admin` |
| `POST /users/:id/deactivate` | `users.deactivate` | — | 200 `UserDetail` (idempotente) | 403 · 404 · 409 `cannot_deactivate_self` / `last_admin` |
| `POST /users/:id/reactivate` | `users.deactivate` | — | 200 `UserDetail` (idempotente) | 403 · 404 |
| `POST /users/:id/reset-pin` | `users.reset_pin` | `{ temporaryPin }` | 204 | 400 `pin_policy_violation` / `cannot_reset_own_pin` · 403 `insufficient_privilege` · 404 |

Validación:

| Campo | Regla |
| --- | --- |
| `:id` | UUID; si no, 400 `validation_failed` |
| `username` | trim + minúsculas, `^[a-z0-9._-]{3,32}$`; único por organización sin distinguir mayúsculas |
| `temporaryPin` | 6 dígitos y la política de PIN (ver `../04-business-rules/pin-y-bloqueo.md`) |
| `firstName`, `lastName` | texto con trim, 1 a 80 caracteres |
| `employeeNumber` | trim, `^[A-Za-z0-9-]{1,20}$`; único por organización |
| `branchId` | UUID de una sucursal activa de la organización |
| `roleIds` | lista de 1 a 10 UUID distintos de roles de la organización. En `PATCH` reemplaza el conjunto completo; `[]` es 400 |
| `status` | `active` o `inactive` |
| `search` | 1 a 50 caracteres; busca en usuario, nombre, apellido y número de empleado sin distinguir mayúsculas. `%` y `_` se buscan como texto |
| `page` / `pageSize` | entero ≥ 1 (default 1) / entero 1–100 (default 20) |

Comportamiento:

- **Anti-escalada.** Solo se asignan roles, y solo se administra a un usuario, si todos sus permisos están
  dentro de los del actor. Si no, 403 `insufficient_privilege`.
- **Desactivar** cierra las sesiones del usuario al instante (sus access tokens dan 401 en la siguiente
  petición). Si ya estaba inactivo responde 200 sin cambios.
- **Reactivar** limpia `deactivatedAt`. No cambia el PIN.
- **Restablecer PIN** pone el PIN temporal, `mustChangePin=true`, quita el bloqueo y cierra las sesiones. Para
  el propio PIN se usa `POST /auth/change-pin`.
- `PATCH` y `reset-pin` se permiten sobre usuarios inactivos y no cambian su estado.
- Siempre queda al menos un administrador activo por organización (409 `last_admin`).

```ts
UserSummary = {
  id: string; username: string; status: 'active' | 'inactive'; mustChangePin: boolean;
  firstName: string | null; lastName: string | null; employeeNumber: string | null; // null solo sin empleado
  branch: { id: string; name: string } | null;
  roles: { id: string; code: string; name: string }[];   // ordenados por code
  lockedUntil: string | null;   // ISO 8601; null si no está bloqueado o ya venció
  lastLoginAt: string | null;
}
UserDetail = UserSummary & { createdAt: string; updatedAt: string; deactivatedAt: string | null }
UserPage = { items: UserSummary[]; total: number; page: number; pageSize: number }
```

## Roles y sucursales

| Endpoint | Permiso | 200 |
| --- | --- | --- |
| `GET /roles` | `roles.read` | `[{ id, code, name, description: string \| null, isSystem: boolean, permissions: string[] }]`, orden por `code`, permisos ordenados |
| `GET /branches` | `branches.read` | `[{ id, code, name }]`, solo las activas, orden por `name` |

Los dos devuelven solo datos de la organización del actor.

## Catálogo de `errorCode`

| Estado | Códigos |
| --- | --- |
| 400 | `validation_failed`, `pin_policy_violation`, `invalid_current_pin`, `invalid_branch`, `invalid_role`, `cannot_reset_own_pin`, `refresh_token_required` |
| 401 | `invalid_credentials`, `invalid_refresh_token`, `missing_credentials`; sin código si el access token es inválido o venció |
| 403 | `permission_denied`, `pin_change_required`, `insufficient_privilege`, `account_locked`, `csrf_header_required`, `origin_not_allowed` |
| 404 | `user_not_found` |
| 409 | `username_taken`, `employee_number_taken`, `last_admin`, `cannot_deactivate_self` |
| 429 | `too_many_requests` (con la cabecera `Retry-After` en segundos) |
