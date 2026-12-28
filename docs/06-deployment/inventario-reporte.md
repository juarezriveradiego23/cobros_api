# Reporte: inventario (fase 4, existencias)

Fecha: 2026-12-28. Entorno: equipo Linux local (sin servidor). Repos:

- Backend: `/var/www/html/cobros/cobros_api` (NestJS 12, Prisma 7.10.1, PostgreSQL 18 en `127.0.0.1:5433`, Redis en `127.0.0.1:6379`, MinIO en `127.0.0.1:9000`/`9001`).
- Frontend: `/var/www/html/cobros/cobros_front` (Flutter 3.50.3, `package:material_ui/material_ui.dart`).

Los dos repos se trabajaron en la rama `feature/inventario`, creada desde `develop` (API `4949734`, front `9c52834`). No se hizo push y no se tocó `main`. La fusión a `develop` con `merge --no-ff` la hace el paso de finalización.

## 1. Decisiones del brief aplicadas

Las preguntas abiertas del brief se resolvieron con las decisiones por defecto de los requisitos (§7.1); están documentadas en [`../04-business-rules/inventario.md`](../04-business-rules/inventario.md).

| Tema | Cómo quedó |
| --- | --- |
| Existencia | Libro de movimientos inmutable (`inventory_movements`, con trigger) más saldo materializado en `inventories`, escritos en la misma transacción; conciliación con `npm run inventory:reconcile`. |
| Negativos | No se permiten: 409 `insufficient_stock`. `organizations.allow_negative_stock` existe en `false`, sin UI, para el POS. |
| Costeo | Costo promedio ponderado por variante y almacén con `Decimal`; costos con 4 decimales ROUND_HALF_UP e importes con 2. |
| Cantidades | Según `allows_fraction`/`precision` de la unidad, validadas en la API (400 `invalid_quantity_precision`). |
| Ajustes | Documento con partidas, motivos (`physical_count`, `shrinkage`, `damage`, `expiry`, `initial_stock`, `correction`), conteo físico, borrador → aplicado / cancelado. |
| Transferencias | Entre almacenes de la organización: borrador → enviada → recibida (con faltante) o cancelada en borrador. |
| Reservas, lotes, mínimos | `reserved_quantity` sin API pública; lotes solo como estructura (`tracks_lots = false`); mínimo opcional por variante y almacén con filtro "bajo mínimo". |
| Idempotencia | Cabecera `Idempotency-Key` (UUID) en aplicar, enviar y recibir; la repetición responde lo mismo con `Idempotent-Replayed: true`. |
| Unidad del producto | Cambiarla con movimientos responde 409 `unit_change_blocked`; bajar la precisión de una unidad usada, 409 `unit_in_use`. |

## 2. Qué se implementó

### Backend (`cobros_api`)

- **Migración `inventory`** (`20261223215609_inventory`): `warehouses` (ampliada), `inventories`, `inventory_movements` (inmutable por el trigger `inventory_movements_no_update_delete`), `stock_adjustments`/`stock_adjustment_items`, `stock_transfers`/`stock_transfer_items`, `stock_lots`, `inventory_operations` y `organizations.allow_negative_stock`. 30 CHECK con nombre escritas a mano y FK compuestas `(organization_id, x_id)`.
- **Dominio** (`src/modules/inventory/domain`): `quantity.ts` (formato y precisión), `costing.ts` (promedio, salidas, reservas, valores), `adjustment-rules.ts` (motivos y conteo), `request-hash.ts` (hash de la petición idempotente), `folio.ts` (`AJ-000001`, `TR-000001`) y `movement-lines.ts`.
- **`InventoryLedgerService`** (`lock`, `record`, `reserve`, `release`): único punto que escribe movimientos y saldos, sobre una transacción ajena, con bloqueo ordenado por `(warehouse_id, variant_id)`. Ventas y compras lo usarán con los tipos reservados (`sale`, `purchase_receipt`, …). `InventoryTx` traduce interbloqueos y transacciones expiradas a 409 `concurrent_update` sin reintentar.
- **Rutas**: almacenes (`/warehouses`: alta, edición, predeterminado, desactivar, reactivar), ajustes y transferencias (`/inventory/adjustments`, `/inventory/transfers`), existencias por almacén, variante y producto, buscador de variantes por almacén, kardex paginado y mínimos (`/inventory/...`). Contrato completo en [`../03-api/inventario.md`](../03-api/inventario.md).
- **Idempotencia**: `inventory_operations` en la misma transacción que el comando; la misma clave con otra petición responde 409 `idempotency_key_reused`; una clave nueva sobre un documento ya aplicado, 409 `invalid_document_state`.
- **Permisos**: `inventory.read`, `inventory.adjust`, `inventory.transfer`, `inventory.read_costs` y `warehouses.manage` con la matriz de [`../04-business-rules/roles-y-permisos.md`](../04-business-rules/roles-y-permisos.md). Sin `inventory.read_costs` las claves de costo se omiten de las respuestas y mandar un costo responde 403. CORS admite `Idempotency-Key` y expone `Idempotent-Replayed`.
- **Catálogo**: bloqueo de unidad con movimientos en `ProductsService.update` y `UnitsService.update`.
- **Seed**: `npm run db:seed` siembra existencias de ejemplo de `demo` por movimientos `initial_stock`; `npm run db:seed:qa` siembra las de `demo-b`. Las dos rutas usan `seedInventorySample` y la segunda corrida no cambia nada.
- **Documentación**: `docs/03-api/inventario.md`, `docs/04-business-rules/inventario.md`, `docs/02-architecture/inventario.md` e índices; `04-database/README.md`, `05-testing/README.md` y `roles-y-permisos.md` actualizados.

### Frontend (`cobros_front`)

- `features/inventory` (data/domain/presentation): `InventoryApi`, `AdjustmentsApi`, `TransfersApi` y `WarehousesApi` sobre Dio con providers Riverpod; cantidades y costos como `Decimal` con el formato de la precisión de la unidad.
- Pantallas: existencias (búsqueda, almacén, bajo mínimo, con existencia, escáner, "Cargar más"), kardex con rango de fechas, tipos y mínimo; ajustes (lista, formulario con buscador de variantes, conteo con diferencias, aplicar y cancelar); transferencias (formulario, enviar, recibir con faltante en vivo); almacenes; sección de existencias en el detalle de producto.
- `ConfirmOperationDialog` genera una clave por diálogo y la reutiliza en cada reintento (red caída, 5xx o `concurrent_update`).
- Rutas `/inventory/...` y `/warehouses` protegidas por permisos en `authRedirect`; accesos del inicio según permisos; costos ocultos sin `inventory.read_costs`.
- `app.dart` con `Locale('es', 'MX')` y `GlobalMaterialLocalizations.delegates` (textos del framework en español, p. ej. el selector de fechas).
- README: sección "Inventario" (API en 3100, validación en Chrome por usuario QA, escaneo y prueba de integración).

## 3. Decisiones de diseño y su justificación

| # | Decisión | Justificación |
| --- | --- | --- |
| D-01 | Cantidades `NUMERIC(13,3)` y costos `NUMERIC(14,4)`; los importes (valor, faltante) se calculan al leer. | Guardar importes duplicaría datos derivados y exigiría otra CHECK. |
| D-02 | Kardex ordenado por `sequence` por fila de saldo (`last_movement_seq + 1` con la fila bloqueada); paginación por offset. | `created_at` es la hora de inicio de la transacción: una que espera el bloqueo quedaría desordenada en el saldo corrido. |
| D-03 | Origen del movimiento en columnas nullable `adjustment_id`/`transfer_id` con FK compuesta y CHECK por tipo. | Una referencia polimórfica sin FK no impide ids de otra organización ni documentos inexistentes. |
| D-04 | Bloqueo pesimista con `INSERT … ON CONFLICT DO UPDATE … RETURNING` por clave, en orden; interbloqueo → 409 `concurrent_update` sin reintento interno. | El conteo y el promedio necesitan leer el saldo; el cliente ya reintenta con la misma clave. |
| D-05 | `allow_negative_stock` como columna de `organizations`; la CHECK `on_hand >= 0` se queda. | No existe una tabla de ajustes de organización y una CHECK no puede leer otra tabla. |
| D-06 | Cabecera `Idempotency-Key` guardada en `inventory_operations` dentro de la misma transacción. | Aplicar y enviar no tienen cuerpo; `@nestjs/idempotency` no es atómico con el commit de PostgreSQL. El futuro `/sync/push` usará la misma tabla. |
| D-07 | Sin clave al crear borradores. | Un borrador duplicado no mueve existencias y se cancela. |
| D-08 | Ids de variante, almacén, producto y documento en la ruta. | Da 404 natural entre organizaciones (AC 4). |
| D-09 | Inmutabilidad por trigger `BEFORE UPDATE OR DELETE`. | El usuario de la app es dueño de las tablas; un `REVOKE` no le aplicaría. |
| D-10 | Conciliación como función (`InventoryReconciliation.check`) y como script (`npm run inventory:reconcile`, jiti). | Las e2e la usan y el usuario puede revisar su base de desarrollo, en Linux y Windows. |
| D-11 | Reservas solo como `reserved_quantity`, sin tabla. | Todavía no hay documento (pedido) al que apuntar. |
| D-12 | Front en `features/inventory` sin Drift. | El modo offline es de otra fase. |
| S-7 | El Almacenista tiene `inventory.read_costs`. | Captura el costo de la existencia inicial y de los conteos con sobrante. |
| S-16 | El seed no crea un segundo almacén; las pruebas crean `qa-tr` por la API. | Mantiene el seed mínimo; la prueba en vivo lo reutiliza si existe. |

### Desviaciones documentadas

- **`inventory.read_costs` en lugar de `inventory.costs.read`** (requisitos P-15 y S-7): la CHECK `permissions_code_check` admite un solo punto y la convención del repo es `<dominio>.<acción>`. El significado es el mismo; está en `roles-y-permisos.md`.
- **`demo-b` y sus existencias salen de `npm run db:seed:qa`** (RF-53 dice que `db:seed` siembra `demo` y `demo-b`). En este entorno `db:seed` solo crea `demo-b` con `SEED_EXTRA_ORGANIZATION=true`, que el `.env` no define. Por eso `seedQaUsers` también llama a `seedInventorySample` con `DEMO_B_INVENTORY`; las dos rutas usan la misma regla de salto (`last_movement_seq > 0`) y correrlas en cualquier orden no duplica nada. La prueba en vivo, la integración del front y los README piden `db:seed` + `db:seed:qa`.
- Precisiones del contrato de consultas: `belowMinimum` y `nonZero` solo filtran con `true`; `GET /inventory/stock` con un `warehouseId` de otra organización devuelve una página vacía (no 404); `PUT …/minimum` con el mismo valor no cambia `updatedAt` ni audita, y con `null` sin fila responde la existencia en cero sin crear la fila.

## 4. Resultados de la verificación

El detalle con comandos y salidas está en la evidencia de la tarea (`.agents/tasks/inventario/evidence.md` de `cobros_front`, fuera de git).

- **API-ALL** (`npm run lint && npm run build && npm test && npm run test:e2e`, al cerrar la API): lint sin hallazgos, build ok, **45 archivos / 530 pruebas unitarias**, **27 archivos / 307 pruebas e2e** (incluida `storage-s3` con MinIO sano). Al cierre de la fase, API-QUICK vuelve a dar 45 / 530.
- **Migración (AC 24)**: `npx prisma migrate dev` aplicó `inventory` sin drift ni propuesta de reset; la segunda corrida responde "Already in sync".
- **RNF-06 / AC 27**: conteos de `inventory_movements` y `stock_adjustments` en `cobros` iguales antes y después de cada API-ALL.
- **Seed en `cobros` (AC 25)**: `db:seed` 1.ª "inventario: 3 con existencia, 0 saltadas", 2.ª "0 con existencia, 3 saltadas" y "actualizado: nada"; `db:seed:qa` igual para `demo-b`. Conteos (`movimientos | ajustes | saldos`) `3 | 1 | 3` y `6 | 2 | 6`, con el mismo `max(updated_at)` en la segunda corrida de cada uno. La fila de `admin@demo` (prefijo y md5 del hash, `must_change_pin`, `failed_pin_attempts`, `locked_until`, `session_version`, `updated_at`) es idéntica en la línea base, antes y después de los seeds y al final.
- **Prueba en vivo con curl en el 3100 (AC 28)**, con `qa-admin`, `qa-cajero` y `qa-almacen` de `demo-b`, los 10 pasos con el código esperado a la primera:
  1. 401 sin token en `GET /inventory/stock`.
  2. Cajero: 200 en existencias sin `averageCost` ni `stockValue`; 403 `permission_denied` al crear un ajuste y una transferencia.
  3. Corrección de entrada de 2 (`AJ-000002`): aplicar 200, repetir con la misma clave 200 con `Idempotent-Replayed: true` y el mismo cuerpo; existencia 15 → 17 una sola vez; el kardex muestra el folio arriba y saldo 17.
  4. Conteo físico con contada 16: esperada 17, diferencia −1, un movimiento `adjustment_out` de 1.
  5. `qa-tr` creado en `matriz`; `TR-000001` de 3 enviado y recibido 2: faltante 1 con valor 72.00.
  6. Producto `CURL-CONC-<n>` con existencia 5 a 10.0000 y dos mermas de 4 aplicadas en paralelo: un 200 y un 409 `insufficient_stock` con `available "1"`; existencia final 1.
  7. Desactivar `principal` → 409 `warehouse_is_default`; `qa-tr` con existencia → 409 `warehouse_has_stock`.
  8. Cambiar la unidad del producto con movimientos → 409 `unit_change_blocked`.
  9. Variante de `demo` con el token de `demo-b` → 404 `variant_not_found`.
  10. `npm run inventory:reconcile` → "0 diferencias".
- **Logs (AC 26 y RNF-02)**: el log de la API en el 3100 no contiene los PIN de QA ni el del seed, JWT (`eyJ`), tokens `Bearer`, la cookie `__Secure-cobros_rt` ni el campo `pin`; las cabeceras `authorization` salen como `[oculto]`. La única coincidencia de `Bearer ` es la cabecera de respuesta `www-authenticate: Bearer realm="api"` del 401.
- **Front (AC 29–33)**: `flutter analyze` sin problemas; `flutter test` **221 pruebas** (149 en `develop`; 216 al cierre de la integración y 5 de la corrección de convergencia, §5); sin `package:flutter/material.dart`; `flutter build web --dart-define-from-file=config/dev.json` y `flutter build linux` correctos (`build/` borrado después). Integración en Linux (`DISPLAY=:1`) contra la API en 3100 con `qa-admin` de `demo-b`: `inventory_test.dart` (ajuste aplicado, existencia +1 y folio arriba en el kardex), `auth_login_test.dart`, `catalog_test.dart` y `app_test.dart` pasan a la primera. Después, `npm run inventory:reconcile` → 0 diferencias.
- **Al final**: la API de 3100 detenida y el puerto libre; postgres, redis y minio corriendo.

## 5. Commits y ramas

### `cobros_api` (`feature/inventario`, `git log --oneline develop..feature/inventario`)

```
docs: reporte de inventario   (este reporte)
33495cf docs: inventario
1c1bba8 test: e2e de permisos, aislamiento, concurrencia y logs de inventario
bfd15ef feat: bloqueo de unidad con movimientos
6c480f4 feat: existencias iniciales en el seed y script de conciliación
d85a8b5 feat: existencias, kardex y mínimos
5e24d5a feat: transferencias entre almacenes
b78bb9d feat: ajustes de inventario con idempotencia
28e2042 feat: almacenes
ded864d feat: permisos de inventario y CORS de Idempotency-Key
38ef33f feat: InventoryLedgerService, InventoryTx y conciliación
39a4da5 feat: dominio de cantidades, costo promedio y motivos de ajuste
61b3063 feat: esquema y migración de inventario
```

### `cobros_front` (`feature/inventario`, `git log --oneline develop..feature/inventario`)

```
f080c24 fix: mensaje de concurrent_update del inventario sin el texto del catálogo
3032afd docs: README de inventario
b7fda8a test: rutas e integración de inventario
669958f feat: existencias en el detalle de producto
23cd417 feat: almacenes
9169a2d feat: transferencias
c45b169 feat: ajustes
71cd322 feat: existencias y kardex
7d35903 feat: textos del framework en español
c6f7084 feat: APIs de inventario
81d270c feat: modelos y formato de cantidades de inventario
```

La verificación en vivo y la integración no encontraron errores, así que no hubo commits `fix:` ni `test:` en esta etapa.

La verificación de integración entre features (convergencia) encontró una costura en el front: con 409
`concurrent_update`, guardar, desactivar o reactivar un almacén y cancelar un ajuste o una transferencia mostraban
el texto del catálogo ("Otro usuario modificó el producto…"). `f080c24` hace que todo `features/inventory` use
`InventoryFailure`, que para `concurrent_update` muestra el mensaje de la API (existencias o almacén predeterminado)
y, si no viene, "Otro usuario modificó este registro al mismo tiempo; vuelve a intentarlo."; lo prueban
`inventory_conflicts_test.dart` (5 casos) y `inventory_api_test.dart`.

## 6. Revisión del diseño: los 3 NIT de la aprobación

La revisión final aprobó el diseño con tres NIT. Los tres se aplicaron en el código y tienen prueba:

| # | Hallazgo | Cómo se aplicó |
| --- | --- | --- |
| N1 | Origen = destino comparaba textos; el mismo UUID con otra capitalización llegaba a la CHECK y daba 500. | `TransfersService.checkWarehouses` compara los ids en minúsculas antes de la transacción, en el alta y en la edición; `inventory-transfers.e2e-spec.ts` manda el mismo id en mayúsculas y minúsculas y espera 400 `invalid_transfer_warehouses`. |
| N2 | El contrato de `lock` no decía cómo normaliza los ids de la clave del `Map`. | `lock`, `record` y `alsoRequireActive` pasan `variantId` y `warehouseId` a minúsculas al entrar; deduplicación, orden y clave (`stockKey(warehouseId, variantId)`) usan esos valores. `inventory-ledger.e2e-spec.ts` y `inventory-queries.e2e-spec.ts` lo prueban con ids en mayúsculas. |
| N3 | `PUT …/minimum` con `null` creaba la fila de `inventories` aunque no hubiera cambio. | Opción (a): con `null` y sin fila responde 200 con la existencia en cero (`updatedAt: null`) sin llamar a `lock` ni crear la fila; con fila, bloquea, actualiza y audita si cambia. Lo prueba `inventory-queries.e2e-spec.ts`. |

## 7. Hallazgos no bloqueantes

- **Editar un borrador sin `inventory.read_costs`**: resuelto, ver §10.
- **Cambiar el almacén en el formulario de ajuste** borra la "Existencia actual" de referencia de las partidas; vuelve a verse al guardar el borrador.
- **`WarehousesPage` solo tiene prueba de widget de los errores** (`inventory_conflicts_test.dart`: desactivar, reactivar y marcar predeterminado con `concurrent_update`); el alta y la edición correctas no tienen prueba de widget (el plan no la pide) y `app_router_test` navega a ella.
- **Datos de prueba en `cobros`**: la prueba en vivo deja el almacén `qa-tr` (con existencia, por eso no se puede desactivar) y un producto `CURL-CONC-<n>` por corrida en `demo-b`; la integración suma 1 a `DEMOB-SEM-1K` en `principal` en cada corrida. Todo sale de movimientos y la conciliación cuadra.
- El aviso `DeprecationWarning: Calling client.query() when the client is already executing a query` sale en algunas e2e; también sale en `develop` (`catalog-tx.e2e-spec.ts`), no lo introduce esta fase.
- `prisma db seed` avisa que hay Prisma 8.0.1; no se actualizó (cambio mayor, fuera de alcance). `flutter build web` imprime avisos del dry-run de Wasm que no bloquean el build.

## 8. Estado que queda

- `feature/inventario` en los dos repos con los commits de §5, árboles limpios, sin push.
- `cobros` con la migración `inventory`, la matriz de permisos nueva y las existencias de ejemplo de `demo` y `demo-b`, más los datos de la prueba en vivo y de la integración. `admin@demo` sin cambios.
- API de 3100 detenida; postgres, redis y minio corriendo.

## 9. Pendientes

- **`FOR SHARE` sobre productos y unidades** en cada aplicación escribe un multixact en esas filas. Con muchas ventas por segundo puede pesar; la fase del POS medirá y, si hace falta, validará la precisión con un bloqueo más ligero.
- **Transacciones de hasta 15 s** con 200 partidas: dos documentos grandes con variantes comunes se ejecutan uno tras otro.
- **`inventory_operations` crece sin límite** (las claves no caducan). Una fase posterior puede archivar claves antiguas.
- **Paginación por offset en el kardex**: con historiales muy largos las páginas lejanas cuestan más; el cursor por `sequence` queda como mejora.
- **Saldo máximo** `NUMERIC(13,3)` (9 999 999 999.999): pasarse da un error de PostgreSQL (500), sin regla propia. Un conteo que baja más de 9,999,999.999 de una vez sí tiene regla (400 `validation_failed`).
- **CHECK `on_hand >= 0`**: el POS con negativos deberá reemplazarla en su migración.
- **Bajar la precisión de una unidad sin movimientos, o cambiar la unidad de un producto sin movimientos**, deja cantidades guardadas que ya no caben (borradores, cancelados, conteos sin diferencias, mínimos). Se muestran sin redondear; los borradores se rechazan al aplicar o enviar (400 `invalid_quantity_precision`) y hay que editarlos; un mínimo así se conserva hasta que alguien lo cambie.
- **MinIO**: si git recrea `docker/minio` (por ejemplo al cambiar de rama), el contenedor queda `unhealthy` y hay que recrearlo con `docker compose up -d --force-recreate --wait minio`.
- Ventas, compras, pedidos, lotes con lógica y modo offline quedan para sus fases; usarán `InventoryLedgerService` y los tipos de movimiento reservados.

## 10. Resueltos

Rama `feature/pendientes-inventario` (desde `develop` `0ceb34e`), fusionada a `develop` con `merge --no-ff`, sin push.

- **Costo de un borrador editado sin `inventory.read_costs`** (NIT-1 de la revisión, antes en §7 y §9). `AdjustmentsService.update` lee los costos guardados del borrador (con el documento bloqueado) y `keepPreviousCosts` (`domain/adjustment-rules.ts`) se los pone a las partidas de la misma variante que no traen `unitCost`, si el motivo y la dirección nuevos lo admiten (`admitsUnitCost`); si no, se descarta. Los motivos se revisan después, así que editar un `initial_stock` con costo previo ya no da 400. Mandar un `unitCost` explícito sin el permiso sigue respondiendo 403 `permission_denied` (ya existía, sin código de error nuevo ni cambio en el front). El alta no tiene el problema: no hay costo previo que perder. Pruebas: `adjustment-rules.spec.ts` (`admitsUnitCost`, `keepPreviousCosts`) y `inventory-permissions.e2e-spec.ts` ("NIT-1"), con un rol `conteo_sin_costo` (`inventory.read` + `inventory.adjust`) creado en `cobros_test`: edita un conteo y una existencia inicial del admin, conserva 7.2500, 4.0000 y 8.0000, y al aplicar el conteo la entrada usa el costo conservado. Commit `ae49e79 fix: conservar el costo del borrador al editarlo sin inventory.read_costs`.
- **Instantánea del kardex** (NIT-2). `InventoryTx.snapshot(fn)` abre una transacción `REPEATABLE READ` (mismo `timeout`/`maxWait` y la misma traducción de errores que `write`), y `StockService.kardex` lee renglones, total y saldo en serie dentro de ella. Una prueba e2e de la carrera no sería determinista (habría que confirmar un movimiento entre dos consultas de la misma petición); las unitarias comprueban el nivel de aislamiento (`inventory-tx.spec.ts`) y que las tres lecturas usan el cliente de la transacción y no el raíz (`stock.service.spec.ts`). Commit `eb1c743 fix: kardex con una sola instantánea REPEATABLE READ`.
- Verificación: `npm run lint` sin hallazgos, `npm run build` ok, `npm test` 46 archivos / 544 pruebas, `npm run test:e2e` 27 archivos / 308 pruebas, `npm run inventory:reconcile` → 0 diferencias; conteos de `cobros` y la fila de `admin@demo` iguales antes y después.
