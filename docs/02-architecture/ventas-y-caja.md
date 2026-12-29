# Ventas y caja: arquitectura

Cómo está construido el módulo de ventas (`src/modules/sales/`). Las reglas de negocio están en
[`../04-business-rules/ventas.md`](../04-business-rules/ventas.md) y
[`../04-business-rules/caja.md`](../04-business-rules/caja.md); el contrato HTTP en
[`../03-api/ventas-y-caja.md`](../03-api/ventas-y-caja.md). El ledger que usa está en [`inventario.md`](inventario.md).

## Piezas

| Archivo | Qué hace |
| --- | --- |
| `sales.module.ts` | Registra controladores y servicios; importa `CatalogModule` (`SequencesService`, folios), `InventoryModule` (`InventoryLedgerService`) y `AuthModule` (`SupervisorAuthService`) |
| `commerce-tx.ts` | `CommerceTx.write(fn, { timeout })` y `snapshot(fn)` (REPEATABLE READ): transacción con la política de errores; `requirePermission`; `commerceAuditEntry` |
| `commerce-operations.service.ts` | Idempotencia: `check(client, key)` e `insert(tx, key, documento, actorId)` sobre `commerce_operations` |
| `pos.service.ts` | Ajustes del POS, formas de pago, búsqueda, por código y cotización; `priceSale` (catálogo vigente, límite, formas de pago y cálculo) y `requireOpenSession`, compartidos con la confirmación |
| `sales.service.ts` | Confirmar, listar y detalle (`detail`, la misma función para la respuesta, la repetición y `GET /sales/:id`) |
| `sale-cancellation.service.ts` | Cancelar |
| `payments.service.ts` | Transferencias pendientes, verificar y rechazar |
| `cash-registers.service.ts`, `cash-sessions.service.ts`, `cash-report.service.ts` | Cajas, sesiones, movimientos, cierre y corte |
| `ticket-settings.service.ts` | Datos del ticket |
| `sales-queries.ts`, `sales-mappers.ts`, `sales.types.ts`, `sales-errors.ts`, `replay-aware.ts` | Consultas SQL, vistas, tipos de respuesta, errores con `errorCode` y la cabecera `Idempotent-Replayed` |
| `domain/` | Funciones puras sin BD: `sale-calculator.ts` (+ `sale-cases.json`), `payment-rules.ts`, `request-hash.ts`, `sale-folio.ts`, `reference.ts`, `ticket-text.ts`, `cash-expected.ts` |
| `../auth/supervisor-auth.service.ts` | Verifica usuario y PIN de un supervisor fuera de cualquier transacción; cuenta intentos con `PinAttemptService` |

## Confirmar una venta

Fuera de la transacción: validación del DTO y de la forma de los pagos (cuenta, un efectivo, referencias, Luhn);
comprobación previa de idempotencia (una repetición responde el detalle guardado sin verificar el PIN); supervisor, si
el cuerpo lo trae y el operador no tiene el permiso (el intento cuenta aunque la venta falle).

Dentro de `CommerceTx.write` (15 s):

1. **Sesión** abierta del usuario (si no, 409 `cash_session_required`) y `FOR UPDATE`; si ya no está abierta, 409
   `cash_session_closed`. Antes de responder cualquiera de los dos se vuelve a revisar la clave.
2. **Clave**: repetición o 409 `idempotency_key_reused`.
3. **Saldos**: `ledger.lock` (productos y unidades `FOR SHARE`, almacén `FOR SHARE`, filas de `inventories`).
4. **Catálogo vigente** (precio, perfil, unidad, nombres), después de los bloqueos.
5. **Organización y formas de pago** activas.
6. **Cálculo** (`calculateSale`).
7. **Total** contra `expectedTotal` (409 `total_mismatch`).
8. **Autorización** del descuento.
9. **Pagos** (`applyPayments`).
10. **Existencia** si `allow_negative_stock` está apagado.
11. **Folio** (`SequencesService.next`, `sale:<branch_id>`).
12. **Inserciones**: venta, `ledger.record` con `allowNegative: true`, partidas, descuentos, desglose, pagos, eventos
    de pago, movimiento de efectivo, `commerce_operations`.
13. **Auditoría** (`sales.completed`, `sales.discount_authorized`).
14. **Respuesta**: `SalesService.detail`.

La cotización (`POST /pos/quote`) corre los pasos 4 a 8 con `CommerceTx.snapshot`, sin bloqueos ni escrituras.

## Cancelar, verificar y caja

- **Cancelar**: sesión de la venta `FOR UPDATE` → venta `FOR UPDATE` → clave → estado → pagos `FOR UPDATE` →
  `ledger.record` con `sale_cancellation` al costo de la salida (o sin costo) → efectivo y reembolsos → pagos →
  venta → `commerce_operations` → auditoría.
- **Verificar / rechazar**: venta `FOR UPDATE` → pago `FOR UPDATE` → clave → estado → evento y auditoría.
- **Completar / rechazar un reembolso** (`RefundsService.decide`, `refunds.controller.ts`): reembolso sin bloqueo
  (404 si es de otra organización) → venta `FOR UPDATE` → pago `FOR UPDATE` → reembolso `FOR UPDATE` → clave
  (`commerce_operations.refund_id`) → estado (`pending`, si no 409 `invalid_refund_state`) → reembolso, pago
  (`refunded` / `refund_rejected`), evento, clave y auditoría. No depende de la sesión ni mueve la caja. Dos
  decisiones con claves distintas se serializan en la venta y la segunda ve el reembolso ya decidido (409).
- **Comandos de caja** (abrir, movimiento, cerrar): **bloqueo → clave → permisos sobre el documento → validaciones →
  estado**. Así una repetición legítima responde lo mismo aunque el estado haya cambiado, y quien no tiene permiso
  recibe 403 antes que un 409 que revelaría el estado.
- **Esperado**: `fondo + Σ cash_movements` de la sesión (las ventas guardan su efectivo aplicado como movimiento
  `sale`). El cierre lo calcula con la sesión bloqueada y lo guarda.

## Orden de bloqueos

Orden global (cada grupo por `id` cuando hay varios):

1. `cash_registers` `FOR UPDATE` (abrir sesión, editar o desactivar caja);
2. `cash_sessions` `FOR UPDATE` (confirmar, cancelar, movimiento, cierre);
3. `sales` `FOR UPDATE` (cancelar, verificar o rechazar, decidir un reembolso);
4. `payments` `FOR UPDATE ORDER BY id`;
   4b. `refunds` `FOR UPDATE` (decidir un reembolso);
5. ledger: `products` `FOR SHARE` → `units` `FOR SHARE` → `warehouses` `FOR SHARE` → `inventories`;
6. `sequences` (folio).

Ninguna operación del catálogo ni del inventario toma filas de 1 a 4, y el inventario toma 5 y 6 en el mismo orden:
no hay ciclo.

| Carrera | Resultado |
| --- | --- |
| Vender mientras otro cierra la sesión | Se serializan en la sesión: si gana la venta, el cierre la incluye; si gana el cierre, la venta responde 409 `cash_session_closed` o `cash_session_required` sin guardar nada |
| Dos ventas en dos cajas de la misma sucursal | Sesiones distintas, la misma fila de secuencia: folios `n` y `n+1` |
| Dos aperturas de la misma caja | La caja `FOR UPDATE` las serializa: 201 y 409 `cash_register_busy` |
| El mismo usuario abre dos cajas a la vez | El índice único parcial por cajero rechaza la segunda (409 `cash_session_already_open`) |
| Cancelar y verificar la misma transferencia | Se serializan en la venta |
| Completar el mismo reembolso dos veces a la vez | Se serializan en la venta: un 200 y un 409 `invalid_refund_state` (con la misma clave, una repetición) |

`CommerceTx` copia la política de `InventoryTx`: `timeout` 5 s (15 s en confirmar y cancelar), `maxWait` 5 s, sin
reintento interno; interbloqueo o conflicto de escritura (P2034, P2010) y transacción expirada (P2028) → 409
`concurrent_update`; P2002/P2003 se traducen por el nombre de la restricción (`CONFLICTS` de
`src/common/prisma-errors.ts`); lo demás, 500.

## Idempotencia

- La clave (`Idempotency-Key`, UUID del cliente) se guarda en `commerce_operations` con el tipo de comando y
  `requestHash = sha256(JSON.stringify({ kind, payload }))`, en la misma transacción que el comando. En las ventas
  también es `sales.operation_id`.
- El payload canónico usa ids en minúsculas, importes y cantidades sin ceros a la derecha (`"2"` = `"2.000"`) y
  textos recortados. Incluye `actorId` (otro usuario con la misma clave → 409) y **excluye** `supervisor` (un PIN de 6
  dígitos sería recuperable de un SHA-256; además permite reintentar con la misma clave tras un 403).
- Confirmar y cancelar revisan la clave antes de la transacción (sin bloqueos) y otra vez dentro, después de los
  bloqueos. Dos peticiones con la misma clave se serializan en la sesión (o en la caja, o en la venta) y la segunda
  responde la repetición.
- `commerce_operations` es una tabla aparte de `inventory_operations`: tiene sus propios tipos y documentos (sesión,
  movimiento, pago). Una misma clave usada en un comando de inventario y en uno comercial no se detecta como
  reutilizada; las claves son UUID por comando, así que solo un bug del cliente la repetiría.

## Logs

La redacción de pino oculta `req.body.supervisor.pin`, `req.body.payments[*].reference` y `req.body.reference`, además
de los PIN, tokens y cookies de antes. Los servicios registran ids, folios, totales y motivos, nunca el DTO, PIN,
tokens ni referencias completas. `total_mismatch` se registra como `info` con los totales; un supervisor inválido como
`warn` sin PIN. `test/logs.e2e-spec.ts` lo comprueba con la salida real de pino.

## Preparación offline

Nada de esto se implementa todavía:

- La clave de la operación la genera el cliente y se guarda en `sales.operation_id` y en `commerce_operations`.
  `/sync/push` (fase 9) llamará a `SalesService.confirm` con la clave de cada venta local: misma clave, mismo
  resultado.
- `sales.client_created_at` (hora del dispositivo) frente a `created_at` (servidor); `sales.device_id` sin FK hasta
  que exista la tabla de dispositivos; `sales.origin` (`pos`; `online` previsto).
- La app ya genera `deviceId` (guardado en `device_config`) y `clientCreatedAt` al confirmar, y guarda el cuerpo del
  cobro pendiente en Drift (`pos_carts.pending_body`, sin PIN). Las tablas locales futuras (`local_sales`,
  `local_cash_sessions`, `sync_queue`) guardarán esos mismos cuerpos y claves en orden.
- Folio offline: decisión de la fase 9. Opción prevista: un folio provisional con prefijo de dispositivo y el
  definitivo del servidor al sincronizar (columna `provisional_folio`).
- Existencias offline: cupos con `reserve`/`release` del ledger.

## Ticket en la app

El PDF del ticket y del corte se genera **en el cliente** con `package:pdf` (Dart puro): funciona sin red, no carga al
servidor ni agrega dependencias a la API y la misma función sirve en todas las plataformas. La API solo entrega los
datos (detalle de venta y corte, con el bloque `ticket` de datos vigentes). La app arma un `TicketContent` puro y lo
dibuja en papel de 80 mm con DejaVu Sans Mono; desde ahí se descarga, se comparte o se manda por WhatsApp.
