# PIN y bloqueo

## Login

Cada usuario entra con **código de organización + usuario + PIN de 6 dígitos**. El usuario es único dentro de
su organización, sin distinguir mayúsculas.

## Política del PIN

- Exactamente 6 dígitos (`^\d{6}$`). Se maneja como texto para conservar los ceros a la izquierda.
- Se rechazan 20 PIN débiles: los 10 de seis dígitos iguales (`000000` … `999999`) y las 10 secuencias
  consecutivas (`012345` … `456789` y sus inversas `543210` … `987654`).
- La política se aplica al PIN temporal (alta y restablecimiento) y al PIN nuevo de `change-pin`, que además
  debe ser distinto del actual. En el login no se aplica: un PIN anterior a la política sigue entrando.
- Si falla: 400 `pin_policy_violation` con el motivo en español.
- El PIN se guarda con hash Argon2id (`node:crypto`, m=19456, t=2, p=1). Nunca sale en logs ni respuestas.

## Intentos fallidos y bloqueo

- Constantes en `src/modules/auth/auth.constants.ts`: **5 intentos**, ventana de **15 minutos** entre
  intentos y bloqueo de **15 minutos**.
- Cada verificación de PIN **reserva el intento antes de verificar**, en una sola sentencia SQL sobre la fila
  del usuario. El bloqueo de fila de PostgreSQL serializa las peticiones simultáneas, así que como máximo se
  verifican 5 PIN reales por ventana, aunque lleguen en paralelo.
- Al quinto intento fallido seguido la cuenta queda bloqueada 15 minutos. Mientras dure, ni el PIN correcto
  entra: el login responde el mismo 401 `invalid_credentials` y no alarga el bloqueo.
- Un acierto pone el contador en 0.
- El bloqueo por login **no cierra las sesiones abiertas**. Si lo hiciera, cualquiera podría sacar a un cajero
  fallando 5 veces con su usuario.
- El mensaje del 401 es siempre "Usuario o PIN incorrectos. Después de 5 intentos fallidos la cuenta se
  bloquea 15 minutos.", exista o no el usuario.

### Cambio de PIN (`POST /auth/change-pin`)

- Usa la misma reserva y el mismo contador que el login.
- Con la cuenta bloqueada responde 403 `account_locked` sin verificar nada (el usuario ya se identificó con
  su token).
- PIN actual incorrecto: 400 `invalid_current_pin`, y cuenta como intento fallido. El intento que llega a 5
  bloquea la cuenta, cierra todas sus sesiones (quien tenga un token robado no puede seguir probando PIN) y
  responde 403 `account_locked` en lugar del 400. La app cierra la sesión local y el login muestra el aviso de
  cuenta bloqueada.
- Un cambio correcto cierra las demás sesiones y entrega tokens nuevos. No cuenta como inicio de sesión
  (`lastLoginAt` no cambia).

**Consecuencia conocida del contador compartido.** Si un tercero falla 4 logins con el usuario de un cajero y
después el cajero se equivoca una vez con su PIN actual en `change-pin`, se llega a 5: la cuenta se bloquea y
el cajero queda fuera hasta que venza el bloqueo o un administrador restablezca su PIN. Se acepta así: el
tercero no puede sacar al cajero por sí solo (el bloqueo por login no cierra sesiones), y separar los
contadores duplicaría las verificaciones permitidas por ventana.

## Restablecimiento por un administrador

- Lo hace un usuario con `users.reset_pin` (Administrador o Gerente, según la regla anti-escalada de
  [roles-y-permisos.md](roles-y-permisos.md)) con `POST /users/:id/reset-pin` y un PIN temporal que cumpla la
  política.
- Pone el contador en 0, quita el bloqueo, marca `mustChangePin=true` y cierra todas las sesiones del usuario.
- Con el PIN temporal el usuario solo puede ver su sesión (`/auth/me`) y cambiar el PIN; lo demás responde 403
  `pin_change_required`.
- Nadie se restablece su propio PIN (400 `cannot_reset_own_pin`); para eso está el cambio de PIN.
- El usuario `admin` que crea el seed también empieza con `mustChangePin=true`.

## Límites de peticiones (rate limiting)

`@nestjs/throttler` en memoria (basta con una sola instancia local). Al pasarse, 429 `too_many_requests` con la
cabecera estándar `Retry-After` en segundos.

| Throttler | Cuenta por | Límite (variable, default) | Ventana | Aplica a |
| --- | --- | --- | --- | --- |
| `default` | IP | `RATE_LIMIT_PER_MINUTE`, 300 | 1 min | todas las rutas |
| `auth` | IP | `AUTH_RATE_LIMIT`, 30 | 15 min | login y change-pin |
| `refresh` | IP | `AUTH_REFRESH_RATE_LIMIT`, 300 | 15 min | refresh y logout |
| `account` | organización + usuario + IP | `AUTH_ACCOUNT_RATE_LIMIT`, 10 | 15 min | login |

- **Los contadores del throttler son por endpoint e IP (clase, handler, throttler y tracker).** Por eso login y
  change-pin no comparten contador aunque usen el mismo límite `auth`, y lo mismo pasa con refresh y logout.
  La protección principal ante fuerza bruta es el bloqueo en la base de datos (5 verificaciones por ventana),
  así que un contador común no agregaría seguridad.
- **Por qué el refresh tiene un límite más alto.** El refresh token tiene 256 bits y no se puede adivinar, así
  que no necesita freno contra fuerza bruta. Además, todas las cajas de una sucursal salen a internet por la
  misma IP: 10 cajas que renuevan cada 15 minutos, más las recargas de Flutter web en desarrollo, agotarían un
  presupuesto compartido con el login.
- Las IPv6 se agrupan por `/64`.
