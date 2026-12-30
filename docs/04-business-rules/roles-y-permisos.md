# Roles y permisos

## Convención de permisos

Formato `<dominio>.<acción>`: dominio en plural y en minúsculas con snake_case; acción en snake_case.
Ejemplos: `users.read`, `sales.create`, `sales.cancel`, `inventory.adjust`, `purchases.approve`.

La fuente única es `src/modules/authz/permissions.ts` (`PERMISSIONS`, `ROLE_MATRIX`). Un permiso mal escrito
no compila. El seed y esta documentación salen de ese archivo.

Cada endpoint declara cómo se autoriza: `@Public()`, `@AnyAuthenticated()`, `@RequirePermissions(...)` (exige
todos) o `@RequireAnyPermission(...)` (basta con uno; por ejemplo `GET /cash-registers` con `cash.open`,
`cash_registers.manage` o `reports.cash`). Si un endpoint no declara nada, o declara a la vez los dos últimos, la API
no arranca. La UI solo oculta lo que el usuario no puede usar;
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
| `products.read` | Ver productos, categorías, marcas, unidades e historial de precios | ✔ | ✔ | ✔ | ✔ |
| `products.create` | Dar de alta productos | ✔ | ✔ | | ✔ |
| `products.update` | Editar productos, variantes, códigos de barras e imágenes | ✔ | ✔ | | ✔ |
| `products.deactivate` | Desactivar y reactivar productos y variantes | ✔ | ✔ | | |
| `prices.update` | Fijar y cambiar precios y el perfil de IVA | ✔ | ✔ | | |
| `categories.manage` | Administrar categorías | ✔ | ✔ | | |
| `brands.manage` | Administrar marcas | ✔ | ✔ | | |
| `units.manage` | Administrar unidades de medida | ✔ | ✔ | | |
| `inventory.read` | Ver existencias, kardex, ajustes, transferencias y almacenes | ✔ | ✔ | ✔ | ✔ |
| `inventory.adjust` | Crear, editar, aplicar y cancelar ajustes; fijar mínimos | ✔ | ✔ | | ✔ |
| `inventory.transfer` | Crear, editar, enviar, recibir y cancelar transferencias | ✔ | ✔ | | ✔ |
| `inventory.read_costs` | Ver y capturar costos de inventario y de compras | ✔ | ✔ | | ✔ |
| `warehouses.manage` | Dar de alta, editar, desactivar y reactivar almacenes | ✔ | ✔ | | |
| `sales.create` | Vender en su sesión de caja | ✔ | ✔ | ✔ | |
| `sales.read` | Ver sus ventas y tickets | ✔ | ✔ | ✔ | |
| `sales.read_all` | Ver todas las ventas de la organización | ✔ | ✔ | | |
| `sales.cancel` | Cancelar ventas o autorizarlo con su PIN | ✔ | ✔ | | |
| `sales.authorize_discount` | Descontar sin límite o autorizarlo con su PIN | ✔ | ✔ | | |
| `payments.verify` | Verificar o rechazar transferencias | ✔ | ✔ | | |
| `payments.refund` | Completar o rechazar reembolsos | ✔ | ✔ | | |
| `cash.open` | Abrir una sesión de caja | ✔ | ✔ | ✔ | |
| `cash.close` | Cerrar su sesión y ver su corte | ✔ | ✔ | ✔ | |
| `cash.movements` | Entradas y retiros en su sesión | ✔ | ✔ | ✔ | |
| `cash.close_any` | Cerrar la sesión de otro cajero | ✔ | ✔ | | |
| `reports.cash` | Ver sesiones y cortes de todas las cajas | ✔ | ✔ | | |
| `cash_registers.manage` | Administrar cajas | ✔ | | | |
| `ticket_settings.manage` | Editar los datos del ticket | ✔ | | | |
| `suppliers.read` | Ver y buscar proveedores y sus contactos | ✔ | ✔ | | ✔ |
| `suppliers.manage` | Dar de alta, editar, desactivar y reactivar proveedores | ✔ | ✔ | | |
| `purchases.read` | Ver órdenes de compra, recepciones e historial | ✔ | ✔ | | ✔ |
| `purchases.create` | Crear y editar órdenes de compra en borrador | ✔ | ✔ | | ✔ |
| `purchases.approve` | Autorizar órdenes de compra | ✔ | ✔ | | |
| `purchases.receive` | Recibir mercancía de órdenes autorizadas | ✔ | ✔ | | ✔ |
| `purchases.receive_direct` | Registrar recepciones directas sin orden previa | ✔ | ✔ | | ✔ |
| `purchases.cancel` | Cancelar y cerrar órdenes de compra | ✔ | ✔ | | |

- Cajero ("Opera la caja y consulta el catálogo"): `products.read` e `inventory.read`, más `sales.create`,
  `sales.read`, `cash.open`, `cash.close` y `cash.movements`. Consulta productos, busca por código, ve precios e
  imágenes y consulta existencias, kardex y documentos de inventario **sin costos**; no cambia nada del catálogo ni
  del inventario. Abre su caja, vende, ve solo **sus** ventas (una ajena responde 404), registra entradas y retiros,
  cierra su caja y ve su corte. Para descontar sobre el límite o cancelar necesita el usuario y PIN de un supervisor
  ([`ventas.md`](ventas.md#supervisor)); no verifica transferencias, no cierra ni ve sesiones ajenas, no administra
  cajas ni los datos del ticket.
- Almacenista ("Opera el almacén; da de alta y edita productos"): `products.read`, `products.create`,
  `products.update` e `inventory.read`, `inventory.adjust`, `inventory.transfer` e `inventory.read_costs`. Da
  de alta y edita productos, variantes, códigos e imágenes, sin precio; hace ajustes (incluida la existencia
  inicial con su costo y los conteos), fija mínimos y opera transferencias. No administra almacenes.
  En compras tiene `suppliers.read`, `purchases.read`, `purchases.create`, `purchases.receive` y
  `purchases.receive_direct`: ve proveedores, arma borradores, recibe órdenes autorizadas y registra recepciones
  directas (que no pasan por autorización, ver [`compras.md`](compras.md#recepción-directa)). No da de alta
  proveedores ni autoriza, cierra o cancela órdenes (403).
- Gerente y Administrador tienen todas las compras y proveedores. El Cajero no tiene ninguno.
- Todo rol con algún permiso `purchases.*` distinto de `purchases.read` tiene `purchases.read`, y
  `suppliers.manage` implica `suppliers.read` (lo comprueba `can-manage.spec.ts`). `purchases.cancel` cubre
  cancelar y cerrar. No hay `purchases.read_costs`: los costos de compra se ven y capturan con
  `inventory.read_costs`.
- Gerente y Administrador tienen todo el inventario, incluido `warehouses.manage`.
- Almacenista no vende ni opera la caja: 403 al abrir caja, confirmar una venta, listar ventas y ver cortes.
- Gerente: todas las ventas y cajas de la organización (ver, cancelar, autorizar descuentos, verificar
  transferencias, cerrar la caja de otro con motivo, ver todos los cortes). No administra cajas ni los datos del
  ticket (403): eso es del Administrador.
- Cajero y Almacenista no tienen permisos de usuarios.
- `sales.authorize_discount` y `ticket_settings.manage` (y no `sales.discount.authorize` ni `settings.ticket`): la
  CHECK `permissions_code_check` admite un solo punto.
- **`inventory.read_costs`** (y no `inventory.costs.read`): la CHECK `permissions_code_check` admite un solo
  punto (`<dominio>.<acción>`). Sin este permiso las respuestas del inventario omiten las claves de costo, y un
  cuerpo con `unitCost` responde 403 `permission_denied` sin guardar nada (regla de campo, como el precio).
- `inventory.transfer` es uno solo para crear, enviar y recibir: con la matriz actual los cuatro roles tendrían la
  misma combinación si se separara.
- Los permisos de Cajero y Almacenista están dentro de los del Gerente, así que el Gerente los sigue
  administrando (regla anti-escalada, abajo).

### Regla de campos: precio y perfil de IVA

`price` y `taxProfile` exigen `prices.update` **aunque la ruta pida otro permiso**. El guard revisa el permiso
de la ruta y el servicio revisa el del campo antes de abrir la transacción:

| Petición | Permiso de la ruta | Además exige `prices.update` si… |
| --- | --- | --- |
| `POST /products` | `products.create` | trae `taxProfile` o algún `variants[].price` |
| `PATCH /products/:id` | `products.update` | trae `taxProfile` (aunque sea igual al actual) |
| `POST /products/:id/variants` | `products.update` | trae `price` |
| `PUT /variants/:id/price` | `prices.update` | — |

Sin él responde 403 `permission_denied` y no guarda nada. Así el Almacenista da de alta productos sin precio
(201 con `price: null`) y el Gerente o el Administrador los precian después.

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
