# Compras: arquitectura

Cómo está construido el módulo de compras y proveedores (`src/modules/purchases/`). Las reglas de negocio están en
[`../04-business-rules/compras.md`](../04-business-rules/compras.md) y el contrato HTTP en
[`../03-api/compras.md`](../03-api/compras.md). El módulo se apoya en el inventario
([`inventario.md`](inventario.md)): su ledger, su transacción, sus claves de idempotencia y su conciliación.

## Piezas

| Archivo | Papel |
| --- | --- |
| `suppliers.controller.ts`, `suppliers.service.ts` | Proveedores y contactos |
| `purchase-orders.controller.ts` | Todas las rutas de órdenes, recepciones y recepción directa |
| `purchase-orders.service.ts` | Listado, detalle, crear y editar borrador, autorizar, cerrar y cancelar |
| `goods-receipts.service.ts` | Recibir y recepción directa: el único servicio de compras que mueve existencias |
| `goods-receipt-writer.ts` | `writeReceipt`: núcleo sin DI de la recepción, compartido con el seed |
| `purchase-order-writer.ts` | `insertOrder`: orden y partidas; el evento `null → draft` solo con `status = 'draft'`. Compartido con el seed |
| `purchase-draft.ts` | `validateDraft`: proveedor, almacén y variantes de un cuerpo, fotografía y calculadora |
| `purchases-queries.ts` | `lockPurchaseOrder`, `where` del listado (vencimiento con `EXISTS`), `dueFilterProblem`, `include` del detalle |
| `purchases-mappers.ts`, `purchases.types.ts` | Filas → respuestas, con costos ocultos (`showCosts`) |
| `purchases-errors.ts` | Errores con `errorCode` |
| `dto/` | DTO con `class-validator` (`IsDateOnly`, `IsPurchaseCost`) |
| `domain/` | Reglas puras con pruebas unitarias: `purchase-calculator.ts` + `purchase-cases.json`, `receipt-amounts.ts`, `rfc.ts`, `business-date.ts`, `purchase-folio.ts`, `request-hash.ts` |

`PurchasesModule` importa `CatalogModule` (`SequencesService`) e `InventoryModule` (`InventoryLedgerService`,
`InventoryTx`, `InventoryOperationsService`); `AuditModule` es global. Todas las transacciones usan
`InventoryTx.write`, con la política de errores del inventario (sin reintento; interbloqueo o `P2028` → 409
`concurrent_update`). Las restricciones únicas y FK de compras que la API traduce están en `CONFLICTS`
(`src/common/prisma-errors.ts`).

`purchase-calculator.ts` usa aritmética entera (`BigInt`) como `sales/domain/sale-calculator.ts`; la app tiene un
port en Dart y las dos leen el mismo `purchase-cases.json` (copia idéntica byte a byte en
`cobros_front/test/fixtures/purchase_cases.json`).

## Transacción de la recepción

`GoodsReceiptsService.receive`, con `INVENTORY_COMMAND_TIMEOUT` (15 s):

1. Orden `FOR UPDATE` (404 si no es de la organización).
2. Clave (`purchase_receive`, documento = la orden): repetición → respuesta armada desde la BD; otra operación → 409.
3. Estado `authorized | partially_received`.
4. Partidas de la orden en una sentencia nueva (ven lo que recibió otra transacción que confirmó mientras se
   esperaba) y validación de cantidades contra lo pendiente.
5. Un `now = new Date()` para todo el comando; `receivedOn = businessDate(now)` (Ciudad de México); condición de pago
   y vencimiento.
6. Factura repetida del proveedor: `findFirst` previo para responder con el folio; el índice único
   `goods_receipts_supplier_invoice_key` es el respaldo en carrera.
7. `writeReceipt(tx, { ledger, sequences }, input)`:
   1. `ledger.lock` de las partidas recibidas en el almacén de la orden (productos → unidades → almacén → saldos);
   2. folio `RC-` con `sequences.next` (la secuencia es lo último que se bloquea);
   3. recepción y partidas con los importes acumulados de `receiptAmounts`;
   4. `ledger.record` con una línea `purchase_receipt` por partida, `source: { goodsReceiptId }` y
      `unitCost = inventoryUnitCost` de la partida;
   5. `tx.purchaseItem.update` con `receivedQuantity: { increment }` por partida;
   6. devuelve el estado calculado (`partially_received` o `received`). **No** escribe el estado ni eventos.
8. El servicio actualiza la orden **siempre** (estado y, si se completó, `receivedAt`) e inserta un evento con el
   `goods_receipt_id`, aunque el estado no cambie.
9. Clave con `purchaseOrderId` y `goodsReceiptId`, auditoría `goods_receipts.created` y respuesta.

Autorizar, cerrar y cancelar siguen el mismo flujo **bloqueo → clave → estado → validación → escritura** y no tocan
`inventories` ni `inventory_movements`. Autorizar toma además el proveedor `FOR SHARE`, productos y unidades
`FOR SHARE` y el almacén `FOR SHARE`, y relee la actividad de variantes y productos en una sentencia nueva.

Las marcas de tiempo que comparan las CHECK (`created_at`, `authorized_at`, `received_at`, `closed_at`,
`cancelled_at`) salen todas del reloj de Node: Prisma 7 genera `@default(now())` y `@updatedAt` en el cliente, y el
servicio escribe las demás con el `now` del comando. Las escrituras de estado usan el cliente de Prisma, no SQL
crudo, para que `updated_at` también salga de Node.

## Recepción directa

`GoodsReceiptsService.receiveDirect` (15 s), sin documento previo:

1. `pg_advisory_xact_lock(hashtextextended(org || ':purchase_direct:' || clave, 0))`: serializa dos peticiones con la
   misma clave (nivel 0 del orden de bloqueos).
2. Clave (`purchase_receive_direct`, documento `null`; el hash es el cuerpo tal como llegó): repetición → la orden y
   la recepción originales.
3. `validateDraft` con el proveedor `FOR SHARE` y la calculadora.
4. Un solo `now`; condición de pago, vencimiento y factura como en la recepción.
5. `ledger.lock` y relectura de la actividad de variantes y productos; `sequences.lock` de `goods_receipt:<b>` y
   `purchase_order:<b>` (alfabético) y folio `OC-`.
6. `insertOrder` con `status = 'received'`, `origin = 'direct'` y `createdAt = receivedAt = now` (sin evento), luego
   `writeReceipt` con todas las partidas completas y el único evento `null → received`.
7. Clave con la orden y la recepción, auditoría `purchase_orders.received_direct` y 201.

El seed (`src/database/seed/purchases-seed.ts`, `seedPurchaseSample`) usa los mismos escritores con
`new InventoryLedgerService()` y `new SequencesService()` y toma los bloqueos igual que la directa (saldos y las dos
secuencias antes de `insertOrder`); no audita ni guarda clave de idempotencia.

## Concurrencia

El orden de bloqueos (niveles 0 a 8) es el de [`inventario.md`](inventario.md#concurrencia), que incluye el
documento de compra y el proveedor. Carreras previstas:

| Carrera | Resultado |
| --- | --- |
| Dos recepciones de la misma orden que juntas exceden lo pedido | Se serializan en la orden; la segunda relee lo recibido y responde 409 `receipt_exceeds_pending`. Respaldo: `purchase_items_quantity_check` |
| Recepción contra cancelación o cierre | Las dos toman la orden primero: la segunda ve el estado nuevo → 409 `invalid_document_state` |
| Autorizar contra editar | Se serializan en la orden; si gana la edición cambia la versión → 409 `purchase_order_changed` |
| Autorizar contra desactivar el proveedor | `FOR SHARE` contra `FOR NO KEY UPDATE`: si la desactivación confirmó antes → 409 `invalid_supplier`; si no, la orden queda autorizada y se sigue recibiendo |
| Autorizar o recibir contra desactivar el almacén | El almacén `FOR SHARE` contra `FOR UPDATE`: siempre un 409 (`warehouse_has_open_purchase_orders`, `warehouse_has_stock` o `invalid_warehouse`) y nada a medias |
| Recepción contra venta en negativo de la misma variante | La fila de `inventories` las serializa: si la venta llega primero, la recepción la resuelve; si no, la venta sale al promedio nuevo |
| Dos recepciones con la misma factura del mismo proveedor | Ambas pasan la comprobación previa; la segunda choca en el índice único → 409 `duplicate_supplier_invoice` |
| Dos altas de borrador en la misma sucursal | La fila de `sequences` las serializa: folios consecutivos |

## Idempotencia

Las claves van en `inventory_operations` (la misma tabla y PK `(organization_id, operation_id)` que ajustes y
transferencias) con cinco tipos nuevos (`purchase_authorize`, `purchase_close`, `purchase_cancel`,
`purchase_receive`, `purchase_receive_direct`) y dos columnas, `purchase_order_id` y `goods_receipt_id`
(`inventory_operations_document_check` exige las que corresponden a cada tipo).

- `InventoryOperationsService.findReplay(tx, key)` devuelve la fila si es repetición (mismo tipo, hash y orden; la
  directa no compara documento), `null` si la clave es nueva y lanza 409 `idempotency_key_reused` si se usó en otra
  operación.
- `insert` elige la columna por tipo con un `switch` exhaustivo; un `purchase_*` sin `purchaseOrderId`, o recibir y
  la directa sin `goodsReceiptId`, es un bug (500).
- `movements(tx, org, 'purchase_receive' | 'purchase_receive_direct', goodsReceiptId)` lee los movimientos de la
  recepción original para la repetición.
- El hash (`operationHash(kind, documentId, payload)`) usa los payloads de `purchases/domain/request-hash.ts`: ids
  en minúsculas, cantidades y montos sin ceros a la derecha, textos recortados (vacío → `null`) y el `actorId`
  (otro usuario con la misma clave → 409). En recibir y en la directa se hashean los valores **pedidos**, no los
  resueltos con el proveedor o el catálogo.
- Los servicios devuelven `Replayable<R> = { result, replayed }` y el controlador llama `respond()`
  (`inventory/command-response.ts`), que solo agrega `Idempotent-Replayed: true`. El código lo fija la ruta: 200 con
  `@HttpCode(OK)` en autorizar, cerrar, cancelar y recibir; 201 en la directa.

## Conciliación

`InventoryReconciliation.check` (solo `SELECT`) agrega dos tipos de diferencia, que `npm run inventory:reconcile` y
`expectReconciled` incluyen sin cambios de llamada:

- `purchase_item`: una partida cuyo `received_quantity` ≠ Σ cantidades de sus partidas de recepción, o recibida
  completa cuyos subtotales o descuentos de recepción no suman los de la partida.
- `purchase_receipt_movements` (`problem`): `item`, una partida de recepción sin exactamente un movimiento
  `purchase_receipt` de su recepción y variante con la misma cantidad y costo; `movement`, un movimiento
  `purchase_receipt` sin partida de recepción; `totals`, una recepción cuyos totales no son la suma de sus partidas.

Los tramos de costo de una entrada `purchase_receipt` los revisa la diferencia `cost_resolution` existente.
