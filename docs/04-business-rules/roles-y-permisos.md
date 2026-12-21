# Roles y permisos

## Convención de permisos

Formato `<dominio>.<acción>`: dominio en plural y en minúsculas con snake_case; acción en snake_case.
Ejemplos: `users.read`, `sales.create`, `sales.cancel`, `inventory.adjust`, `purchases.approve`.

La fuente única es `src/modules/authz/permissions.ts` (`PERMISSIONS`, `ROLE_MATRIX`). Un permiso mal escrito
no compila. El seed y esta documentación salen de ese archivo.

Cada endpoint declara cómo se autoriza: `@Public()`, `@AnyAuthenticated()` o `@RequirePermissions(...)` (exige
todos). Si un endpoint no declara nada, la API no arranca. La UI solo oculta lo que el usuario no puede usar;
quien decide es la API.

## Matriz de los roles de sistema

Cada organización tiene los cuatro roles de sistema (`is_system = true`), creados por el seed.

| Permiso | Descripción | Administrador (`admin`) | Gerente (`manager`) | Cajero (`cashier`) | Almacenista (`warehouse_keeper`) |
| --- | --- | :-: | :-: | :-: | :-: |
| `users.read` | Ver usuarios | ✔ | ✔ | | |
| `users.create` | Dar de alta usuarios | ✔ | ✔ | | |
| `users.update` | Editar datos y roles | ✔ | ✔ | | |
| `users.deactivate` | Desactivar y reactivar | ✔ | ✔ | | |
| `users.reset_pin` | Restablecer PIN | ✔ | ✔ | | |
| `roles.read` | Ver roles y permisos | ✔ | ✔ | | |
| `roles.manage` | Editar la matriz (reservado, sin endpoint todavía) | ✔ | | | |
| `branches.read` | Ver sucursales | ✔ | ✔ | | |

Cajero y Almacenista no tienen permisos de este módulo. Recibirán `sales.*` e `inventory.*` cuando existan
esos módulos.

Los permisos de cada usuario se cargan de la base de datos en cada petición: un cambio de roles aplica en la
siguiente petición, sin volver a iniciar sesión.

## Regla anti-escalada

Un actor solo puede:

- asignar roles cuyos permisos estén todos dentro de los suyos, y
- editar, desactivar, reactivar o restablecer el PIN de un usuario cuyos permisos estén todos dentro de los
  suyos.

Si no, 403 `insufficient_privilege`. Con la matriz de arriba, un Gerente no puede dar el rol Administrador ni
tocar a un administrador, porque le falta `roles.manage`. Sí administra a cajeros, almacenistas y otros
gerentes.

## Siempre queda un administrador

- Un administrador es un usuario **activo** con el rol `admin` de su organización.
- No se puede desactivar al último administrador activo ni quitarle el rol `admin` con `PATCH /users/:id`:
  409 `last_admin`. La comprobación bloquea la fila de la organización dentro de la transacción, así que dos
  cambios simultáneos no pueden dejarla sin administrador.
- Nadie desactiva su propia cuenta (409 `cannot_deactivate_self`).

## Usuarios y trabajadores

- Cada usuario tiene un perfil de empleado (nombre, apellidos, número de empleado único en la organización) y
  pertenece a una sucursal. Se crean juntos.
- Los usuarios no se borran: se desactivan (cierra sus sesiones al instante) y se pueden reactivar.
- Se audita en `audit_logs`: alta (`users.created`), edición (`users.updated`), cambio de roles
  (`users.roles_changed`, con los roles de antes y después), baja (`users.deactivated`), reactivación
  (`users.reactivated`) y restablecimiento de PIN (`users.pin_reset`).
