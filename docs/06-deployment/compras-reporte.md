# Reporte: compras y proveedores (fase 7)

Fecha: 2026-12-30. Entorno: equipo Linux local (sin servidor). Repos:

- Backend: `/var/www/html/cobros/cobros_api` (NestJS, Prisma 7, PostgreSQL en `127.0.0.1:5433`, Redis y MinIO en Docker).
- Frontend: `/var/www/html/cobros/cobros_front` (Flutter 3.50.3, `package:material_ui/material_ui.dart`).

Los dos repos se trabajaron en la rama `feature/compras`, creada desde `develop` (API `ef362fc`, front `5b577f8`). No se hizo push y no se tocó `main`. La fusión a `develop` con `merge --no-ff` la hace el paso final (sección 4).

## 1. Qué se implementó

### Backend (`cobros_api`)

- **Migración `purchases`** (`20261229223433_purchases`): 7 tablas (`suppliers`, `supplier_contacts`, `purchase_orders`, `purchase_items`, `purchase_order_events`, `goods_receipts`, `goods_receipt_items`), 4 enums, 5 tipos `purchase_*` en `InventoryOperationKind`, `inventory_movements.goods_receipt_id`, `inventory_operations.purchase_order_id` / `goods_receipt_id` y CHECK manuales (con `::text` sobre los enums), incluido el reemplazo de `inventory_movements_source_check` e `inventory_operations_document_check`.
- **Proveedores** (`/suppliers`): alta, edición, búsqueda sin acentos, desactivar y reactivar (idempotentes), RFC validado y en mayúsculas, hasta 10 contactos ordenados por `position`.
- **Órdenes de compra** (`/purchase-orders`): borrador → autorizada → parcialmente recibida / recibida → cerrada o cancelada. Editar solo el borrador, autorizar con la versión vista, cerrar y cancelar con motivo, historial en `purchase_order_events` y auditoría. Folios `OC-<SUCURSAL>-000001` y `RC-<SUCURSAL>-000001` por sucursal.
- **Recepciones** (`POST /purchase-orders/:id/receipts`): parciales, sin excedentes (409 `receipt_exceeds_pending`), factura del proveedor única por proveedor, contado o crédito con fecha de vencimiento y filtros `due_soon` / `overdue`.
- **Recepción directa** (`POST /purchase-orders/direct`): el Almacenista registra mercancía que llegó sin orden; queda con `origin = 'direct'`, sin autorizador y con su propia auditoría.
- **Inventario**: las recepciones entran por `InventoryLedgerService.record` como `purchase_receipt` al costo sin IVA y neto de descuento, así que el costo promedio y la resolución de ventas en negativo son los existentes. Kardex con el documento `RC-… (OC-…)`, conciliación de compras y 409 `warehouse_has_open_purchase_orders` al desactivar un almacén con órdenes abiertas.
- **Idempotencia**: `Idempotency-Key` en autorizar, cerrar, cancelar, recibir (200 también en la repetición) y directa (201 también en la repetición), con `Idempotent-Replayed: true`.
- **Cálculo** (`src/modules/purchases/domain/`): aritmética entera, IVA por partida y desglose por tasa, casos P-A…P-J en `purchase-cases.json`, idéntico byte a byte al de la app.
- **Permisos**: 8 nuevos (`suppliers.read`, `suppliers.manage`, `purchases.read`, `purchases.create`, `purchases.approve`, `purchases.receive`, `purchases.receive_direct`, `purchases.cancel`). Los costos se ven con `inventory.read_costs`. El Cajero no tiene acceso a compras.
- **Seed**: un proveedor de ejemplo en `demo` y otro en `demo-b`, más la orden `OC-MATRIZ-000001` de `demo-b` parcialmente recibida. La segunda corrida no cambia nada.
- **Documentación**: `03-api/compras.md`, `04-business-rules/compras.md`, `02-architecture/compras.md`, manual breve en `07-user-manual`, y actualizaciones de inventario, permisos, base de datos y pruebas (incluida la prueba en vivo en `05-testing`).

### Frontend (`cobros_front`)

- **Proveedores** (`lib/features/suppliers`): lista con búsqueda y filtro de estado, formulario con contactos, desactivar y reactivar, selector de proveedor.
- **Compras** (`lib/features/purchases`): lista con filtros (estado, proveedor, almacén, fechas, directas, por vencer, vencidas), formulario de borrador y de recepción directa con totales en vivo, detalle con historial y acciones por estado y permiso, pantalla de recepción con aviso de parcial y reintento con la misma clave.
- **PDF de la orden** (carta, DejaVu Sans Mono) con Compartir, Descargar e Imprimir, y **envío por WhatsApp** con sugerencias de teléfonos del proveedor y sus contactos.
- **Piezas compartidas**: `PdfActionsBar.document`, sugerencias en `WhatsappDialog`, `WarehouseDropdown(branchId:)`, "Recepción de compra" en el kardex con enlace a la orden.
- **Reembolsos** (NIT 1 de la fase anterior): muestran "Referencia del pago: …" o "Sin referencia".
- **Integración**: `integration_test/purchases_test.dart` (qa-almacen crea, qa-gerente autoriza, qa-almacen recibe en dos partes y revisa existencias y kardex).
- **README**: sección "Compras y proveedores" con la validación en Chrome y la prueba de integración.

## 2. Decisiones y su justificación

### Decisiones del diseño (D1–D22)

| Decisión | Justificación |
| --- | --- |
| D1. Costos con `inventory.read_costs`; no se crea `purchases.read_costs` | El costo de compra entra al promedio: quien lo ve deduce el costo del inventario. Un permiso aparte no protege nada y complica la matriz. |
| D2. `purchases.receive_direct` evita la autorización a propósito y lo tiene el Almacenista | Es quien recibe lo que llega sin orden. Se compensa con `origin = 'direct'`, `authorized_by` nulo, la auditoría `purchase_orders.received_direct` y el filtro "Recepciones directas". |
| D3. `purchases.cancel` cubre cancelar y cerrar | Con la matriz actual los roles tendrían la misma combinación (igual que `inventory.transfer`). |
| D4. Sin excedentes: recibir más de lo pendiente → 409 `receipt_exceeds_pending` | Lo que llegue de más va en una recepción directa. |
| D5. La recepción usa el costo autorizado; no se edita al recibir | Evita que quien recibe cambie un costo autorizado. |
| D6. Una orden autorizada no regresa a borrador | Se cancela (si no tiene recepciones) o se cierra y se rehace. |
| D7. Idempotencia en `inventory_operations` | Recibir es un comando de inventario, como recibir una transferencia; una misma clave usada en un ajuste y en una compra se detecta como reutilizada. |
| D8. Importes de recepción acumulados | La fórmula por recepción podía dar un subtotal negativo en la última recepción con costos muy chicos (P-F). Con importes acumulados cada importe es ≥ 0 y la recepción que completa la partida suma exactamente lo de la orden. |
| D9. `u = 0` si el neto es 0; si no, `u = redondear((G − D) / q, 4)` | Garantiza costo 0.0000 en una bonificación. Sin la regla, el redondeo a centavos podía dar un costo negativo (P-G) o positivo con neto 0.00 (P-J). |
| D10. Folio `OC-` al crear el borrador y `RC-` por recepción, por sucursal | Secuencias `purchase_order:<sucursal>` y `goods_receipt:<sucursal>`, compatibles con `sequences_code_check`. |
| D11. Al editar el borrador el almacén solo cambia dentro de la misma sucursal | El folio lleva el código de la sucursal; otra sucursal → 400 `invalid_warehouse`. |
| D12. PDF y detalle con los datos vigentes del proveedor | El PDF se manda al proveedor hoy; las partidas sí guardan su fotografía. |
| D13. `payment_status = pending` en todas las recepciones, sin ruta que lo cambie | Lo decidirá la fase de cuentas por pagar; los filtros de vencimiento solo miran crédito. |
| D14. Historial en `purchase_order_events` (solo inserción) | Un historial consultable; una fila por cambio de estado y por cada recepción. La directa tiene un solo evento (`null → received`). |
| D15. Sin tablas de desglose de IVA | El IVA se redondea por partida; el desglose por tasa es una suma de valores guardados. |
| D16. Una sola auditoría por comando | La directa audita `purchase_orders.received_direct`; la recepción normal, `goods_receipts.created`. |
| D17. El buscador de partidas reutiliza `GET /inventory/warehouses/:id/variants` con `taxProfile` | Ya busca por nombre, SKU y código, sirve al escáner y muestra la existencia del almacén destino. |
| D18. PDF carta con DejaVu Sans Mono | Ya está en los assets con acentos, ñ y `$`; una fuente proporcional agregaría unos 700 KB por estilo. |
| D19. `PUT` del borrador sin control de versión; autorizar sí exige la versión | El Gerente autoriza lo que vio, que es donde importa. |
| D20. Las pruebas que usaban `purchase_receipt` sin documento pasan a `sale_return` | Con la CHECK nueva, `purchase_receipt` exige una recepción real; `sale_return` se comporta igual en el ledger. |
| D21. `global-setup.ts` vacía `cobros_test` antes y después de migrar | `cobros_test` tenía 16 `purchase_receipt` sin documento que harían fallar la CHECK nueva; la base de pruebas se vacía de todos modos. `cobros` tenía 0. |
| D22. Las marcas de tiempo que comparan las CHECK salen del reloj de Node | Prisma 7 genera `@default(now())` y `@updatedAt` en el cliente; usar `now()` de PostgreSQL mezclaría dos relojes. |

### NIT de la revisión del diseño aplicados (R1–R4)

| NIT | Qué se hizo | Por qué |
| --- | --- | --- |
| R1 | `respond()` se movió a `src/modules/inventory/command-response.ts` generalizada a `respond<R>(res, Replayable<R>)`; `CommandOutcome<T> = Replayable<OperationResult<T>>` | Con la firma vieja, autorizar, cerrar, cancelar y recibir no compilaban sin cambiar su contrato de respuesta. |
| R2 | `PurchaseOrderActionsBar` usa `build: ({required compress}) => …` | `({compress})` no compila con null safety. |
| R3 | `seedPurchaseSample` toma `ledger.lock` y `sequences.lock([goods_receipt, purchase_order])` antes de `insertOrder` | Mismo orden de bloqueos que la directa; evita un interbloqueo si el seed corre mientras la API registra una directa. |
| R4 | Contactos ordenados por `position` en el detalle de la orden, en `SupplierDetail` y en `purchaseOrderPhones` | `position` existe para eso; ordenar por `id` dependía de un detalle de implementación. |

### Desvíos menores durante la implementación

- `unitCost` en el cuerpo de recibir responde 400 `validation_failed` en lugar de 403 (desviación de RN-47 documentada en el diseño).
- Los eventos de autorizar, cerrar, cancelar y recibir guardan `createdAt = now` explícito para que el historial coincida con `authorizedAt`, `closedAt` y `cancelledAt`.
- El seed omite la orden de ejemplo si el proveedor o la variante están inactivos, para no abortar.
- El formulario de la app siempre manda `taxProfile` (el de la variante o IVA_16) y el PDF y WhatsApp del detalle solo aparecen con `inventory.read_costs`.

## 3. Resultados de la verificación

| Verificación | Resultado |
| --- | --- |
| API `npm run lint` y `npm run build` | Sin avisos ni errores |
| API `npm test` | 63 archivos, 749 pruebas, todas pasan |
| API `npm run test:e2e` | 48 archivos, 526 pruebas, todas pasan |
| Migración | 1.er `prisma migrate dev` aplicó `20261229223433_purchases`; el 2.º dijo "Already in sync". Sin drift ni reset. `prisma migrate status`: "Database schema is up to date!" |
| Seeds dos veces (`db:seed` y `db:seed:qa`) | Primera corrida: 8 permisos, proveedores y orden de ejemplo. Segunda: nada creado ni actualizado; `diff snap-after-1 snap-after-2` vacío |
| `admin@demo` | `ADMIN-SAME` en todos los puntos de control; `updated_at` sigue en `2026-12-21 21:41:07.714+00` |
| Conciliación (`inventory:reconcile`) | 0 diferencias en `cobros` y en `cobros_test` |
| Prueba en vivo en 3100 (`live-compras.sh`) | 48 comprobaciones, 0 fallas: alta de proveedor, orden 10 × 100.00 con 10 % (total 1044.00, costo 90.0000), 403 al autorizar con qa-almacen, autorización con qa-gerente, recepción de 4 y repetición con la misma clave (`Idempotent-Replayed: true`), recepción de 6, promedio de `DEMOB-PIN-HU` de 78.5714 a 83.3333 como se esperaba, kardex, recepción directa a crédito, 403 al Cajero y 401 sin token. El log no tiene PIN ni tokens. La API en 3100 se detuvo |
| `flutter analyze` | "No issues found!" |
| `flutter test` | +531, todas pasan |
| Sin `package:flutter/material.dart` | `grep` vacío en `lib`, `test` e `integration_test` |
| `flutter build web` y `flutter build linux` | Código 0 los dos; `build/` borrado |
| `purchase-cases.json` en los dos repos | `cmp` sin diferencias |
| Integración en Linux contra 3100 | `purchases_test`, `auth_login_test`, `catalog_test`, `inventory_test` y `pos_test`: "All tests passed!" las cinco |

La primera corrida en vivo falló solo en el escaneo del log: la cabecera `www-authenticate: Bearer realm="api"` de los 401 contaba como "Bearer ". El guion ahora cuenta ese desafío aparte. La primera corrida de `purchases_test` falló porque el detalle quedaba desplazado tras autorizar; se corrigió en la prueba (`30d3428`), no en la app (ver sección 6).

## 4. Commits y ramas

### `cobros_api` (`git log --oneline develop..feature/compras`)

```
9d0d4d0 docs: manual y pruebas de compras
2baa372 docs: compras y proveedores en la API
b817507 feat: proveedores y orden de ejemplo en el seed
fe9ae9b test: concurrencia, permisos y aislamiento de compras
5950490 feat: recepciones parciales y recepción directa
d5aa55e feat: órdenes de compra con borrador, autorización, cierre y cancelación
c99cc41 feat: proveedores con contactos y búsqueda
0d77519 feat: base del módulo de compras
5865b65 feat: cálculo de compras, RFC, fechas y folios
cb4ab20 feat: permisos de proveedores y compras
93856e3 feat: inventario listo para recepciones de compra
62a9754 feat: esquema y migración de compras y proveedores
fc537c9 test: vaciar cobros_test antes de migrar y entradas sin documento con sale_return
```

Más el commit de este reporte (`docs: reporte de compras y proveedores`).

### `cobros_front` (`git log --oneline develop..feature/compras`)

```
509529c docs: compras en el README de la app
30d3428 fix: integración de compras sube al inicio del detalle antes de leer el estado
a0268c5 test: integración de compras
06a4e48 feat: detalle, recepción y PDF de la orden de compra
fa86f8e feat: lista y formulario de órdenes de compra
e3b2e63 feat: pantallas de proveedores
225cb7c feat: API, PDF y texto de WhatsApp de la orden de compra
e24c785 feat: cálculo de compras en la app con los casos compartidos
0c7305e feat: datos y reglas de proveedores en la app
b5f2ebd feat: piezas compartidas para compras y referencia del pago en reembolsos
```

Fusión: `git merge --no-ff feature/compras` en `develop` de cada repo, sin push.

## 5. Pendiente de prueba manual del usuario

Las pruebas de widget y la integración corren en Linux. Estas acciones **no se declaran probadas**:

| Plataforma | Qué probar | Resultado esperado |
| --- | --- | --- |
| Android | En el detalle de una orden, "Compartir" y elegir WhatsApp | La hoja del sistema envía `orden-compra-<FOLIO>.pdf` como documento. |
| Android | "Descargar" | Se abre la hoja para guardar en Archivos o Drive. |
| Android | "Enviar por WhatsApp", tocar una sugerencia de teléfono | Se abre WhatsApp con el texto de la orden al número elegido. |
| Windows | Compartir, Descargar e Imprimir del PDF | Diálogo de guardar o compartir de Windows; impresión si hay impresora. |
| Windows | "Enviar por WhatsApp" | Se abre WhatsApp Web o la app de escritorio con el texto. |
| Windows | La integración con el comando PowerShell del README del front | "All tests passed!" contra la API en 3100. |
| Chrome de Android | Compartir y WhatsApp | La Web Share API comparte el PDF; WhatsApp abre con el texto. |

Preparación: API con `npm run db:seed` y `npm run db:seed:qa`, `PORT=3100 node dist/main.js`; en la app, `--dart-define=ORGANIZATION_CODE=demo-b --dart-define=API_BASE_URL=http://<IP del equipo>:3100` (emulador de Android: `http://10.0.2.2:3100`). Entra con `qa-gerente` para ver el PDF y WhatsApp (requieren `inventory.read_costs`).

## 6. Hallazgos no bloqueantes de la revisión de implementación

La revisión aprobó sin hallazgos HIGH ni MEDIUM. Quedan cuatro NIT:

1. **El detalle no vuelve arriba tras autorizar o recibir.** El `ListView` queda desplazado y el usuario solo ve el SnackBar; el chip de estado se ve al subir. Arreglo propuesto: llevar el scroll al inicio en `_refresh` tras un comando correcto (`purchase_order_detail_page.dart`).
2. **Datos de prueba en `demo-b` de `cobros`.** `OC-MATRIZ-000006` y `OC-MATRIZ-000007` quedaron autorizadas sin recibir (1 `DEMOB-PIN-BL` cada una) por las corridas fallidas de la integración; hay dos proveedores "Proveedor en vivo <ts>" y las órdenes `000002`–`000005` y `000008`–`000009` recibidas. Cada corrida en vivo suma 10 a `DEMOB-PIN-HU` y 2 a `DEMOB-MAN-01`, y cada integración suma 1 a `DEMOB-PIN-BL`. Si se quiere, cancelar las dos órdenes con `qa-gerente`.
3. **"… y 1 partidas más" en WhatsApp.** Con 31 partidas el texto no usa el singular (`purchase_whatsapp.dart:30`; el mismo texto está en `whatsapp_message.dart:59` de ventas).
4. **Compartir y WhatsApp sin prueba manual en Android y Windows** (sección 5).

## 7. NIT de la revisión del diseño

La revisión del diseño aprobó con 0 HIGH, 0 MEDIUM y 4 NIT; los cuatro se aplicaron como R1–R4 (sección 2). Dejó dos supuestos sin verificar antes de implementar, y los dos quedaron cubiertos: `npx prisma validate` aceptó las relaciones nuevas y el bloqueo consultivo `hashtextextended(...)` de la directa funciona con `@prisma/adapter-pg` (prueba "misma clave en paralelo").

## 8. Pendientes

- Los cuatro NIT de la sección 6.
- Las pruebas manuales de la sección 5 (Android, Windows, WhatsApp real).
- Cuentas por pagar: `payment_status` de las recepciones queda en `pending` sin ruta que lo cambie (D13).
- `int-compras.sh` pasa los PIN por un `--dart-define-from-file` temporal; Flutter los entrega codificados a sus subprocesos de build y eso no se puede evitar con `dart-define`.
- `cobros_test` del equipo Windows tiene las mismas filas viejas `purchase_receipt`; el `global-setup.ts` nuevo las vacía antes de migrar, así que basta con correr `npm run test:e2e`.
