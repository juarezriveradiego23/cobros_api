# Arquitectura de autenticación y autorización

Contrato HTTP en `../03-api/auth.md`; reglas de PIN, roles e IVA en `../04-business-rules/`.

## Módulos

| Módulo | Qué hace |
| --- | --- |
| `src/modules/auth` | Login con PIN, refresh, logout, `me`, cambio de PIN. Envuelve `@nestjs/authentication` (`TokenService`, `JwtBearerProvider`) con un proveedor JWT propio (`JwtAuth`) y un almacén de refresh sobre Prisma (`PrismaRefreshTokenStore`) |
| `src/modules/authz` | Permisos y matriz (`permissions.ts`), decoradores (`@Public`, `@RequirePermissions`, `@AnyAuthenticated`, `@AllowPendingPinChange`, `@AuthRateLimit`), `PinChangeGuard`, `PermissionsGuard`, regla anti-escalada (`canManage`) y la comprobación al arrancar |
| `src/modules/users` | Alta, consulta, edición, baja, reactivación y restablecimiento de PIN (usuario + empleado) |
| `src/modules/roles`, `src/modules/branches` | Listas para el formulario de usuarios |
| `src/modules/audit` | `AuditService.record(entry, tx?)` sobre `audit_logs` (solo inserción) |
| `src/common/throttling` | `AppThrottlerGuard` y los cuatro throttlers |

No hay módulos `organizations` ni `employees`: la organización solo se lee en el login y en cada petición, y el
empleado se escribe junto con su usuario en `UsersService`.

## Contexto organizacional

- El access token (JWT HS256, 15 min) lleva `sub` (usuario), `org` (organización) y `sv` (versión de sesión).
- En cada petición `JwtAuth.validate()` carga el usuario con sus roles y permisos desde la base de datos y
  rechaza el token (401) si el usuario no existe, es de otra organización, está inactivo, su organización está
  suspendida o su `sv` cambió.
- Los servicios filtran todas las consultas por `actor.organizationId`. Ningún DTO acepta `organizationId`, así
  que no se puede falsificar. Un id de otra organización responde 404.
- La base de datos también lo impide: cada referencia entre tablas de una organización es una FK compuesta
  `(organization_id, x_id)`. Ver `../04-database/README.md`.

## Guards globales, en orden

Los cuatro `APP_GUARD` se registran en `AppModule.providers`, en este orden (Nest respeta el orden de ese
arreglo; ningún otro módulo registra `APP_GUARD` y `AuthenticationModule` va con `globalGuard: false`):

1. `AppThrottlerGuard`: 429 si se pasa algún límite.
2. `AuthenticationGuard` del paquete: valida el token y pone `request.user`; 401 si falta o no sirve (salvo
   `@Public()`).
3. `PinChangeGuard`: 403 `pin_change_required` si el usuario debe cambiar el PIN y la ruta no tiene
   `@AllowPendingPinChange()`.
4. `PermissionsGuard`: `@AnyAuthenticated()` pasa; `@RequirePermissions(...)` exige todos los permisos; si
   faltan, 403 `permission_denied`.

Los guards 3 y 4 fallan cerrados: si la ruta no es pública y `request.user` falta, responden 401
`missing_credentials`. Al arrancar, `AuthzModule` revisa todos los controladores; si un handler no declara
`@Public`, `@RequirePermissions` ni `@AnyAuthenticated`, la API no arranca.

## Sesiones y `sv`

- El refresh token es opaco (256 bits), se guarda como SHA-256 en `refresh_tokens`, rota en cada uso y
  pertenece a una familia (una por login) con vida de 7 días por token y 30 días por familia. Presentar un
  refresh ya usado revoca la familia completa y se audita `auth.refresh_token_reused`.
- `users.session_version` (`sv`) se incrementa al restablecer o cambiar el PIN, al desactivar y al bloquearse
  la cuenta durante un `change-pin`. Después del commit se revocan todas las familias del usuario. Como
  `validate()` compara `sv`, los access tokens vigentes dejan de servir en la siguiente petición, no 15 minutos
  después.
- Cambiar roles no toca `sv`: los permisos se recargan en cada petición.

## Cliente web: cookie y CSRF

- Con `X-Cobros-Client: web` el refresh viaja en una cookie `HttpOnly`, `Secure`, `SameSite=Strict`,
  `Path=/api/v1/auth` (`__Secure-cobros_rt`; `cobros_rt` con `AUTH_COOKIE_SECURE=false`). Dart nunca la ve.
- La cabecera personalizada es la defensa anti-CSRF: un formulario de otro sitio no puede ponerla y un `fetch`
  con ella dispara un preflight que CORS solo aprueba para orígenes permitidos. Con cookie y sin la cabecera,
  403 `csrf_header_required`.
- En modo web, login, refresh, logout y change-pin además exigen un `Origin` presente y permitido (403
  `origin_not_allowed`).
- **Orígenes permitidos (`corsPolicyFrom`, `src/common/cors.ts`).** Fuera de development solo cuentan los
  orígenes exactos de `CORS_ORIGINS`. En development (`NODE_ENV=development`) cualquier origen local
  (`http://localhost:<puerto>` o `http://127.0.0.1:<puerto>`) es de confianza, además de `CORS_ORIGINS`. La
  misma política usan CORS y la comprobación de `Origin` de auth.
- `app.enableCsrfProtection()` no se activa todavía: exige orígenes exactos y rechaza `Sec-Fetch-Site:
  same-site`, que es lo que llega de `localhost:8080` a `localhost:3000`. Queda para cuando haya servidor con
  HTTPS.

**Limitación conocida: una pestaña por navegador.** El access token vive en la memoria de cada pestaña y la
cookie la comparten todas. Si dos pestañas renuevan casi al mismo tiempo, las dos presentan la misma cookie, el
paquete lo trata como reutilización, revoca la familia y cierra la sesión en ambas (queda un
`auth.refresh_token_reused` en la auditoría). En un POS se usa una pestaña por caja. La mitigación futura es
serializar el refresh entre pestañas con la Web Locks API y compartir el access token con `BroadcastChannel`.

## Auditoría

`audit_logs` registra login correcto y fallido, bloqueo, reutilización de refresh, logout, cambio y
restablecimiento de PIN, y alta, edición, cambio de roles, baja y reactivación de usuarios. Las operaciones de
usuarios escriben su auditoría dentro de la misma transacción: si no se puede auditar, el cambio se revierte.
`metadata` nunca lleva PIN, hashes ni tokens. No hay endpoint para leerla todavía.

## Nota de compatibilidad offline

El login offline (autenticación previamente validada) queda para después. Estas decisiones lo dejan posible:

- El PIN es siempre de 6 dígitos: el dispositivo podrá guardar un verificador Argon2id local por usuario,
  creado tras un login en línea.
- `/auth/me` devuelve los permisos completos, que se pueden guardar en Drift.
- Los ids son UUID generados en el servidor y estables.
- `session_version` permite que, al sincronizar, el servidor invalide lo que se autorizó offline después de un
  restablecimiento o una baja.
- Ninguna regla de negocio depende de que el cliente tenga un access token vigente.

Falta decidir entonces cuánto dura una sesión offline, el bloqueo local y el borrado remoto.
