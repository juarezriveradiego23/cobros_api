# Reporte: POS, ventas, pagos y cajas (fases 5 y 6)

Fecha: 2026-12-29. Entorno: equipo Linux local (sin servidor). Repos:

- Backend: `/var/www/html/cobros/cobros_api` (NestJS 12, Prisma 7.10.1, PostgreSQL 18 en `127.0.0.1:5433`, Redis y MinIO en Docker).
- Frontend: `/var/www/html/cobros/cobros_front` (Flutter 3.50.3, `package:material_ui/material_ui.dart`).

Los dos repos se trabajaron en la rama `feature/pos-ventas-caja`, creada desde `develop` (API `89616ba`, front `652d354`). No se hizo push y no se tocó `main`. La fusión a `develop` con `merge --no-ff` la hace el paso de finalización (sección 5).

## 1. Respuestas del usuario aplicadas

| Pregunta | Respuesta | Cómo quedó |
| --- | --- | --- |
| Autorización de supervisor | Usuario y PIN | `supervisor: { username, pin }` en el cuerpo de confirmar y cancelar, verificado con `SupervisorAuthService` (mismo conteo de intentos y bloqueo que el login). |
| Formas de pago | Efectivo, tarjeta, transferencia; venta con 2 métodos | Hasta 5 pagos por venta, combinables. Transferencias quedan `pending` hasta que un gerente las verifica o rechaza. |
| Precios | Con IVA incluido | El cálculo separa base e IVA por tasa (`computeBreakdown`); el ticket dice "Precios con IVA incluido". |
| PIN bloqueado | Lo restablece el administrador | Sin cambios: el flujo existente de usuarios. |
| Vender antes de registrar entradas | Sí, pasa seguido | Existencias negativas permitidas solo en ventas del POS (sección 3). |
| Caja | Fondo inicial y la propuesta de caja | Sesión con fondo, entradas, retiros, cierre con contado, diferencia y corte. |
| Cliente | Venta general | "Cliente: Público en general" en el ticket. |
| Impresora | No hay; descargar y enviar | Ticket en PDF de 80 mm generado en la app: Descargar PDF, Compartir, Imprimir (si hay impresora) y Enviar por WhatsApp. |

## 2. Qué se implementó

### Backend (`cobros_api`)

- **Migración `pos_sales_cash`** (`20261228203606_pos_sales_cash`): 12 tablas nuevas (`cash_registers`, `cash_sessions`, `cash_movements`, `sales`, `sale_items`, `sale_discounts`, `sale_tax_details`, `payment_methods`, `payments`, `payment_transactions`, `refunds`, `commerce_operations`), 11 enums, columnas del ticket en `organizations` y `branches`, `inventory_movements.sale_id`, tipo `sale_cancellation`, CHECK manuales y FK compuestas por organización. Se quitó `inventories_on_hand_check` para admitir saldos negativos.
- **`SalesModule`** (`src/modules/sales/`): cajas, sesiones, movimientos de efectivo, cierre y corte; búsqueda, búsqueda por código y cotización del POS; confirmación, listado, detalle y cancelación de ventas; transferencias pendientes con verificar y rechazar; datos del ticket. 28 rutas nuevas. Contrato en [`../03-api/ventas-y-caja.md`](../03-api/ventas-y-caja.md).
- **Dominio puro** (`src/modules/sales/domain/`): `calculateSale` con aritmética entera exacta, reglas de pago (`non_cash_overpayment`, `insufficient_payment`, `cash_not_needed`), hash canónico, folio `MATRIZ-000001` por sucursal, enmascarado de referencias y efectivo esperado. Los 12 casos A–L viven en `sale-cases.json`, byte a byte igual a `cobros_front/test/fixtures/sale_cases.json`.
- **Transacción e idempotencia**: `CommerceTx` (misma política de errores que `InventoryTx`: interbloqueo o tiempo agotado → 409 `concurrent_update`) y `commerce_operations` con la clave en la misma transacción. El hash excluye al supervisor, así el reenvío tras un 403 usa la misma clave.
- **Ledger**: `sale_cancellation`, fuente `saleId`, `allowNegative` solo desde `SalesService`, filtro `negative=true` e `isNegative` en existencias, documento `sale` en el kardex, 409 `warehouse_in_use` al desactivar un almacén con caja activa.
- **Permisos**: 13 nuevos y el decorador `@RequireAnyPermission`; el arranque falla si una ruta combina AND y OR. Matriz en [`../04-business-rules/roles-y-permisos.md`](../04-business-rules/roles-y-permisos.md).
- **Logs**: pino oculta `supervisor.pin` y las referencias de pago; la auditoría guarda solo los últimos 4 caracteres.
- **Seed**: formas de pago, `caja-1` en `matriz`, datos del ticket y `allow_negative_stock` encendido para `demo` (`db:seed`) y `demo-b` (`db:seed:qa`), más el usuario `qa-gerente`. La segunda corrida no cambia nada.
- **Documentación**: `03-api/ventas-y-caja.md`, `04-business-rules/ventas.md` y `caja.md`, `02-architecture/ventas-y-caja.md`, manual breve del cajero en `07-user-manual`, más actualizaciones de inventario, permisos, base de datos y pruebas (incluida la prueba en vivo en `05-testing`).

### Frontend (`cobros_front`)

- **Punto de venta** (`lib/features/pos`): búsqueda por texto y por código (Enter o cámara), carrito con descuentos por partida y global, vista ancha lado a lado y pestañas en pantalla angosta, F2 y F9. El carrito y el cobro pendiente se guardan en Drift (`pos_carts`, esquema v2), así un reinicio no pierde la venta ni la clave.
- **Cobro**: hasta 5 pagos, montos rápidos, cambio, autorización de supervisor con usuario y PIN, "Reintentar" con la misma `Idempotency-Key` y venta terminada con el ticket.
- **Caja** (`lib/features/cash`): abrir con fondo, entradas, retiros, cierre con "Sobrante/Faltante/Sin diferencia", cortes y administración de cajas.
- **Ventas** (`lib/features/sales`): listado con filtros, detalle, cancelación con supervisor, transferencias por verificar y datos del ticket con vista previa.
- **Ticket y corte en PDF** (`package:pdf`, fuente DejaVu Sans Mono): Descargar PDF, Compartir, Imprimir y Enviar por WhatsApp (texto por enlace `wa.me`). En web se usa la Web Share API directo con `package:web`.
- **Inventario**: filtro "Existencia negativa", etiqueta "Negativa" y ventas y cancelaciones en el kardex con enlace a la venta.
- **README**: sección "Punto de venta y caja" con la validación en Chrome y los pasos manuales de Android y Windows.

## 3. Decisiones y su justificación

| Decisión | Justificación |
| --- | --- |
| Permisos `sales.authorize_discount` y `ticket_settings.manage` (el brief decía `sales.discount.authorize` y `settings.ticket`) | La CHECK `permissions_code_check` admite un solo punto y la convención es `<dominio>.<acción>`. Gerente tiene todo salvo `cash_registers.manage` y `ticket_settings.manage`; Cajero y Almacenista siguen contenidos en Gerente. |
| PDF generado en la app, no en la API | Funciona sin red (prepara la fase offline), no carga al servidor ni agrega dependencias a la API, y la misma función sirve en web, Linux, Windows y Android. La API solo entrega los datos con el bloque `ticket`. |
| Existencias negativas solo en ventas del POS | El usuario empieza a vender antes de registrar las entradas. Solo `SalesService.confirm` pasa `allowNegative: true`, y además exige `limit: 'on_hand'` y `organizations.allow_negative_stock`. Ajustes de salida, conteos y envíos de transferencias siguen con 409 `insufficient_stock`. El flag está **apagado por defecto** (organizaciones nuevas no venden en negativo) y el seed lo **enciende en `demo` y `demo-b`**. Las unidades vendidas sin costo quedan sin costo en su movimiento; no se recalculan al llegar la entrada (N1 de [`../04-business-rules/inventario.md`](../04-business-rules/inventario.md)). |
| Límite de descuento exacto, sin redondear (caso L) | RF-24 comparaba contra `redondear(bruto × límite / 100, 2)`; se compara contra el valor exacto. Un descuento de partida de 10.00 sobre un bruto de 99.95 (límite exacto 9.995, redondeado 10.00) **exige autorización**, porque 10.00 / 99.95 = 10.005 % pasa el "hasta 10 %". Con porcentajes las dos formas dan lo mismo. Si se prefiere el límite redondeado, el cambio se limita al paso 9 del cálculo, al port de Dart y al caso L del JSON compartido. |
| La autorización se decide con lo pedido, no con lo guardado | Un descuento pedido exactamente igual al límite nunca exige autorización por redondeo (casos I y J). Por eso `maxDiscountPercent` puede pasar el límite por un centavo sin autorización (I da "10.06", J "18.18"); la UI decide con `requiresAuthorization`. Una partida cuyo descuento redondea a 0.00 no exige autorización (caso K). |
| Sin `change_exceeds_cash`; una sola regla `non_cash_overpayment` | `cambio ≤ efectivo` equivale a `Σ no efectivo ≤ total`. |
| Nuevo `cash_not_needed` (400) | Con efectivo y `Σ no efectivo = total`, el efectivo aplicado sería 0; no se guardan pagos de importe 0. |
| Reintento con supervisor con la misma clave (RF-77 pedía clave nueva) | Con clave nueva, una venta guardada cuyo 201 se perdió se duplicaría. El hash excluye al supervisor y el PIN nunca se persiste. |
| Movimientos `in`/`out` en la API, `deposit`/`withdrawal` en la BD | `in` es palabra reservada de JS y SQL y Prisma no lo admite bien como valor de enum. |
| `caja-1` sembrada solo en `matriz` | El seed solo crea esa sucursal; el código de caja es único por organización. |
| Desactivar un almacén con caja activa → 409 `warehouse_in_use` | Sin la regla la caja quedaría vendiendo contra un almacén inactivo. |
| Vender sin sesión → 409 `cash_session_required` | `cash_session_closed` queda para la sesión que se cerró mientras la venta esperaba y para comandos que nombran la sesión. |

Las filas desde "Límite de descuento exacto" hasta "Vender sin sesión" son los 8 ajustes a los requerimientos de §0.3 del diseño técnico; el límite exacto y "lo pedido contra lo guardado" forman juntos el punto 7. Reglas completas en [`../04-business-rules/ventas.md`](../04-business-rules/ventas.md) y [`../04-business-rules/caja.md`](../04-business-rules/caja.md).

## 4. Resultados de la verificación

| Verificación | Resultado |
| --- | --- |
| Migración | 2.ª `prisma migrate dev`: "Already in sync"; `inventories_on_hand_check` ya no existe. |
| API-ALL (lint, build, unitarias, e2e) | Lint sin avisos, build OK, unitarias 55 archivos / 677 pruebas, e2e 39 archivos / 417 pruebas. |
| Casos A–L | Cadenas exactas en TS y Dart; `cmp` de `sale-cases.json` contra `test/fixtures/sale_cases.json` sin diferencias. |
| FRONT-ALL | `flutter analyze` sin problemas, `flutter test` 385 pruebas (línea base 221), ningún `package:flutter/material.dart`. |
| Builds | `flutter build web` y `flutter build linux` con código 0. |
| Seed en `cobros` | Dos `db:seed` y dos `db:seed:qa`: la segunda corrida de cada uno no cambia conteos ni `max(updated_at)`. |
| Prueba en vivo (`PORT=3100`, demo-b) | 80 OK, 0 FALLA: 401 sin token, apertura idempotente, venta tarjeta + efectivo (cambio 48.00, folio `MATRIZ-000004`), repetición con `Idempotent-Replayed`, venta en negativo (−2 → −4, `stockWarning`), descuento del 15 % con 403 sin supervisor y 201 con `qa-gerente`, cancelación con existencia restaurada, `insufficient_cash`, cierre con diferencia −10.00, aislamiento entre organizaciones, conciliación 0 y log sin PIN ni tokens. |
| Integración Linux contra 3100 | `pos_test`, `auth_login_test`, `catalog_test` e `inventory_test` pasan. |
| `admin@demo` | Fila idéntica a la línea base en cada cierre (hash, flags, `session_version 2`, `updated_at` sin cambio). |
| Revisión de código | APPROVED, sin hallazgos HIGH ni MEDIUM; 3 NIT (sección 7). |

## 5. Commits y ramas

### `cobros_api` (`git log --oneline develop..feature/pos-ventas-caja`)

```
5f8c0d4 docs: prueba en vivo de ventas y caja en 05-testing
5ac8779 docs: ventas, pagos y caja
90ec439 test: e2e de permisos, aislamiento, concurrencia y logs de ventas
91bb258 feat: seed de formas de pago, cajas, datos del ticket y qa-gerente
2c14d1c feat: datos del ticket
133c1d0 feat: cancelación de ventas y verificación de transferencias
67c7153 feat: confirmación de ventas, listado y detalle
1b1316d feat: búsqueda y cotización del POS
a4bdfc1 feat: cajas, sesiones, movimientos de efectivo y corte
0e56cbe feat: módulo de ventas con transacción e idempotencia comercial
e84bf5f feat: cálculo de la venta, reglas de pago, folios y hash canónico
fe42a3b chore: formato con prettier de las pruebas de inventario y permisos
ac7b52b feat: permisos de ventas y caja y autorización de supervisor
9e3678b feat: ledger con ventas, existencias negativas y filtro de negativos
87720e9 feat: esquema y migración de ventas, pagos y cajas
```

Más el commit de este reporte (`docs: reporte de POS, ventas y caja`).

### `cobros_front` (`git log --oneline develop..feature/pos-ventas-caja`)

```
8be6468 test: esperar a que se oculte el aviso de caja antes de cobrar en la integración
1c4ad42 docs: README de punto de venta y caja
bbd681a test: integración del punto de venta
8809a34 feat: existencias negativas y ventas en el kardex
a124283 feat: ventas, cancelación, transferencias y datos del ticket en la app
b82b7cf feat: punto de venta, cobro con pagos combinados y venta terminada
490e125 feat: caja, cortes y administración de cajas en la app
9372fed feat: ticket y corte en PDF, compartir y WhatsApp
5983ec6 feat: APIs y modelos de POS, ventas y caja
68931ba feat: vista previa del cálculo y reglas de cobro en la app
01d90b8 feat: dependencias del ticket y carrito persistido en Drift
```

Fusión: `git merge --no-ff feature/pos-ventas-caja -m "Merge feature/pos-ventas-caja"` en `develop` de cada repo, sin push.

## 6. Pendiente de prueba manual del usuario

Android y Windows no se compilan en la máquina de desarrollo, así que estas acciones **no se declaran probadas**. Los pasos detallados están en el README del front (secciones "Android" y "Windows" de "Punto de venta y caja").

Preparación común: API con `npm run db:seed` y `npm run db:seed:qa`, `PORT=3100 node dist/main.js`; en la app, `--dart-define=ORGANIZATION_CODE=demo-b --dart-define=API_BASE_URL=http://<IP del equipo>:3100` (en el emulador de Android, `http://10.0.2.2:3100`). Entra con `qa-cajero`, abre `caja-1` y haz una venta para llegar a "Venta terminada".

### Android (`flutter run -d <dispositivo> --dart-define-from-file=config/dev.json …`)

| Acción | Pasos | Resultado esperado |
| --- | --- | --- |
| Compartir | En la venta terminada o el detalle, toca "Compartir" y elige WhatsApp | Se abre la hoja del sistema; el PDF `ticket-<FOLIO>.pdf` llega como documento y no aparece ningún aviso. |
| Descargar PDF | Toca "Descargar PDF" | Se abre la misma hoja con el aviso "Elige Guardar en Archivos o en Drive". |
| Imprimir | Toca "Imprimir" | El botón aparece solo si hay un servicio de impresión; abre el diálogo de impresión de Android. |
| Enviar por WhatsApp | Toca "Enviar por WhatsApp", escribe un número de 10 dígitos (o déjalo vacío) | Se abre la app de WhatsApp con el texto del ticket (folio, partidas, total, pagos, leyenda no fiscal); 10 dígitos se envían con lada 52. |

### Windows (`flutter run -d windows` o `flutter build windows --dart-define-from-file=config/dev.json`)

| Acción | Pasos | Resultado esperado |
| --- | --- | --- |
| Compartir | Toca "Compartir" | Windows 10 1809 o posterior: abre la ventana de compartir. Versiones anteriores: guarda el PDF con el aviso "Este equipo no permite compartir archivos; se guardó el PDF". |
| Descargar PDF | Toca "Descargar PDF" | Abre el diálogo de guardar con `ticket-<FOLIO>.pdf` y muestra la ruta al guardar. |
| Imprimir | Toca "Imprimir" | Abre el diálogo de impresión de Windows. |
| Enviar por WhatsApp | Toca "Enviar por WhatsApp" | Abre `wa.me` en el navegador con el texto del ticket. |

Lo mismo aplica al corte de caja (Compartir y Descargar PDF tras cerrar). En Chrome de Android, "Compartir" debe abrir la hoja del sistema y, tras elegir WhatsApp, no mostrar "se descargó el PDF". Si alguna acción falla, la app muestra un aviso ("No se pudo guardar el PDF", "No se pudo abrir WhatsApp; copia el texto", etc.) sin cerrar la pantalla.

## 7. Hallazgos no bloqueantes de la revisión de código

1. **Motivo editable al reintentar una cancelación** (`lib/features/sales/presentation/cancel_sale_dialog.dart`). Tras un error reintentable el motivo sigue editable y la clave se conserva. Si el primer envío sí se aplicó y el usuario cambia el motivo, el reintento recibe 409 `idempotency_key_reused` en lugar de la repetición. No se pierde ni duplica nada; el detalle se refresca y ya aparece cancelada. Corrección propuesta: deshabilitar el motivo durante el reintento, como `ConfirmOperationDialog`. **Resuelto** (sección 10).
2. **El aviso "Caja abierta" tapa "Cobrar (F9)" unos segundos** en la vista ancha del POS (`lib/features/cash/presentation/open_session_form.dart`). Corrección propuesta: acortar la duración o usar `SnackBarBehavior.floating` con margen. No se cambió porque altera lo que ve el usuario; la integración espera a que se oculte (`8be6468`). **Resuelto** (sección 10).
3. **Aviso de tap no fatal en `integration_test/pos_test.dart`** sobre la opción `open-register-caja-1` del menú desplegable. El tap funciona. Corrección propuesta: `ensureVisible` antes del tap. **Resuelto** (sección 10).

## 8. Los 6 NIT de la aprobación del diseño

Todos se atendieron en la implementación y tienen prueba:

| # | Hallazgo | Cómo quedó |
| --- | --- | --- |
| 1 | `notes` del cierre admitía cadena vacía | `trim` + `Length(1, 500)`: `"  "` → 400; la app omite la nota vacía. |
| 2 | Enter o cámara sobre una variante sin precio | No se agrega; "REF-600 no tiene precio; no se puede vender" y foco a la búsqueda. |
| 3 | POS sin sesión | Tarjeta "Abrir caja" en lugar de la búsqueda, carrito de solo lectura; un 409 de sesión refresca el estado. |
| 4 | Abrir caja con 409 `cash_session_already_open` | El formulario se cierra, avisa y refresca la sesión. |
| 5 | Reactivar una caja con su almacén inactivo | 409 `invalid_warehouse` "El almacén de la caja está inactivo; cámbialo antes de reactivarla". |
| 6 | Error con `paymentLine` tras confirmar | El cobro sigue abierto con los pagos y el mensaje junto a ese pago; el siguiente intento usa clave nueva. |

## 9. Pendientes

Riesgos y pendientes conocidos del diseño (§20):

- **`FOR SHARE` sobre productos y unidades** en cada venta. La concurrencia se probó (20 repeticiones de venta contra cierre, dos cajas en paralelo); no hay una medición registrada del objetivo de rendimiento RNF-03 (20 partidas en menos de 500 ms).
- **Cambio de precio concurrente** con una venta: la venta usa el precio leído y su inserción espera el commit del cambio.
- **`maxDiscountPercent` puede pasar el límite por un centavo** sin autorización (casos I y J).
- **Con descuentos en monto el límite exacto es un centavo más estricto que RF-24** (caso L, sección 3).
- **`commerce_operations` e `inventory_operations` crecen sin límite**: las claves no caducan.
- **Reembolsos pendientes** (`refunds` en `pending`, de transferencias verificadas que se cancelan) no tienen ruta para completarse en esta fase. **Resuelto** (sección 10).
- **Prefijo del folio** con el código de sucursal vigente al vender; si se edita el código, los folios anteriores conservan el anterior.
- **Una misma clave en inventario y en comercio** no se detecta como reutilizada.
- **Android y Windows** sin compilación aquí: sección 6.
- **Índices parciales con enum**: no dieron drift en esta migración; queda como riesgo para migraciones futuras.

Además:

- Los 3 NIT de la sección 7 (resueltos, sección 10).
- Fase offline: el diseño deja preparados `deviceId`, `clientCreatedAt` y el PDF en la app, sin implementar la sincronización.

## 10. Pendientes resueltos

Rama `feature/pendientes-pos` en los dos repos (desde `develop`: API `9a61ca1`, front `ecdbdb8`), aprobada en revisión. Detalle completo de las decisiones en `docs/04-business-rules/inventario.md`, `docs/04-business-rules/ventas.md`, `docs/03-api/ventas-y-caja.md` y `docs/02-architecture/inventario.md`.

### 1. Motivo editable al reintentar una cancelación (front)

- Al reintentar, el motivo queda deshabilitado con el texto "Para cambiar el motivo, cierra y vuelve a empezar". Los datos del supervisor también, salvo que el reintento responda `invalid_supervisor_credentials` (el PIN se limpia y se puede corregir; el supervisor no entra al hash de la clave).
- Con 409 `idempotency_key_reused` la app consulta la venta: si ya está cancelada, cierra el diálogo como éxito ("Venta … cancelada"); si no, o si la consulta falla, muestra el error de siempre.

### 2. El aviso "Caja abierta" tapaba "Cobrar (F9)" (front)

- El aviso pasa a `SnackBarBehavior.floating` con margen inferior `posActionBarClearance = 96` px, arriba de la barra del POS en la vista ancha y en la angosta. Texto y duración sin cambio.
- La integración `pos_test.dart` ya no espera a que se oculte el aviso. El aviso "would not hit test" venía del punto de toque sobre el `DropdownMenuItem` (el `ensureVisible` ya existía); ahora se toca el `Text` del renglón, sin `warnIfMissed: false`.

### 3. Costo de lo vendido sin existencia (API y front)

- Tabla nueva `inventory_cost_resolutions` (solo inserción) que liga cada venta que salió sin costo con la entrada que la costeó. El libro de inventario, sus saldos y su conciliación no cambian; la conciliación agrega el tipo `cost_resolution`.
- Solo resuelven las entradas con costo del documento (existencia inicial, ajuste o conteo con costo capturado, recepción de transferencia, cancelación con costo). Las entradas al promedio vigente no resuelven. Cobertura `min(cantidad, negativo previo, pendiente)`, repartida FIFO por secuencia.
- La cancelación de una venta resuelta regresa al costo resuelto. Las ventas canceladas dejan de contar como pendientes y su partida sin costo se muestra como "Sin costo (venta cancelada)" (`costStatus: cancelled`).
- Las ventas en negativo con promedio (N2) conservan su costo provisional y no se recalculan. La combinación de entradas sin costo con ventas N2 intercaladas es una aproximación documentada en `inventario.md`.
- La API expone `costPendingQuantity` y el filtro `costPending` en existencias, `costResolution`/`resolves` en el kardex (con `inventory.read_costs`) y `unitCost` efectivo con `costStatus` en el detalle de venta. La app muestra el filtro "Costo pendiente", el estado en el kardex y el costo por partida.
- Las dos ventas sin costo que ya existían en `cobros` (`demo-b`, `DEMOB-MAN-01`) se resolvieron solas con la siguiente entrada con costo; no hubo script retroactivo.

### 4. Reembolsos pendientes sin ruta para completarse (API y front)

- Permiso nuevo `payments.refund` (Administrador y Gerente), separado de `payments.verify`.
- `GET /refunds`, `POST /refunds/:id/complete` (`transfer` con referencia obligatoria o `cash`, que no mueve ninguna caja) y `POST /refunds/:id/reject` (motivo obligatorio, en la app "No procede"), con `Idempotency-Key` y el mismo orden de bloqueos que la verificación de pagos.
- La transferencia pasa de `refund_pending` a `refunded` o `refund_rejected`. Decidir un reembolso no cambia el corte de caja de la sesión ya cerrada (`voided.transfers`).
- La app agrega la pantalla "Reembolsos", la sección de reembolsos en el detalle de venta, la bandera de reembolso pendiente en el listado y el renglón del reembolso en el ticket de la venta cancelada.

### Verificación

API: `npm run lint && npm run build && npm test && npm run test:e2e` en verde (695 unitarias, 444 e2e); migración `20261229183317_pendientes_pos` sin drift; seeds idempotentes; conciliación con 0 diferencias en `cobros` y `cobros_test`; prueba en vivo en el 3100 con `demo-b`. Front: `flutter analyze` sin problemas, `flutter test` 411 pruebas, builds web y Linux, y las 4 integraciones en Linux contra el 3100. `admin@demo` sin cambios respecto a la línea base.

### Commits

`cobros_api` (`git log --oneline develop..feature/pendientes-pos`, más este reporte):

| Commit | Mensaje |
| --- | --- |
| `1cdacf6` | feat: esquema de resolución de costos y reembolsos |
| `fd71a59` | feat: regla de resolución del costo de lo vendido sin existencia |
| `067a7f7` | feat: las entradas con costo resuelven las ventas sin costo (FIFO) |
| `39692e4` | feat: costo pendiente en existencias, kardex y detalle de venta |
| `7ced3cd` | feat: permiso payments.refund |
| `c788198` | feat: completar y rechazar reembolsos pendientes |
| `0a02a35` | docs: costo de lo vendido sin existencia y reembolsos |
| `d63576f` | fix: decidir un reembolso no cambia el corte de caja (voided.transfers) |
| `4a98b3d` | fix: costStatus cancelled en las partidas sin costo de una venta cancelada |
| `f9365d7` | docs: costo de venta cancelada y aproximación FIFO con entradas sin costo |

`cobros_front`:

| Commit | Mensaje |
| --- | --- |
| `44f2010` | fix: motivo bloqueado al reintentar la cancelación y repetición tras idempotency_key_reused |
| `d3fe1eb` | fix: el aviso de caja abierta ya no tapa Cobrar (F9) |
| `bc23901` | test: integración del POS sin esperar el aviso y sin aviso de tap |
| `000c75c` | feat: costo pendiente en existencias, kardex y venta |
| `10bd1b3` | feat: reembolsos pendientes en la app |
| `7df03aa` | fix: la partida sin costo de una venta cancelada ya no dice Costo pendiente |

### Queda pendiente

- La pantalla "Reembolsos" no muestra la referencia del pago original; para verla hay que abrir la venta (requiere `sales.read`).
- La nota de reportes de `inventario.md` no aclara que las ventas canceladas no cuentan como costo de ventas aunque tengan tramos de resolución.
- Reembolsos de tarjeta (`card_reversal`): no aplican hoy porque la tarjeta se anula al cancelar.
