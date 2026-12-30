# Inventario: arquitectura

Cómo está construido el módulo de inventario (`src/modules/inventory/`) y cómo lo usan los demás módulos
(ventas, compras y, más adelante, sincronización). Las reglas de negocio están en
[`../04-business-rules/inventario.md`](../04-business-rules/inventario.md) y el contrato HTTP en
[`../03-api/inventario.md`](../03-api/inventario.md).

## Piezas

| Archivo | Papel |
| --- | --- |
| `inventory-ledger.service.ts` | `InventoryLedgerService`: único punto de escritura de existencias (`lock`, `record`, `reserve`, `release`) |
| `inventory-tx.ts` | `InventoryTx.write(fn, { timeout })`: transacción con la política de errores del inventario; `inventoryAuditEntry` |
| `inventory-operations.service.ts` | claves de idempotencia (`inventory_operations`) y movimientos de una operación para la repetición |
| `inventory-reconciliation.ts` | `InventoryReconciliation.check(client, organizationId?)`: libro contra saldos y transferencias |
| `warehouses.*`, `adjustments.*`, `transfers.*`, `inventory.controller.ts` + `stock.service.ts` | rutas y servicios de cada recurso |
| `stock-queries.ts` | SQL de existencias y del buscador de variantes (`Prisma.sql`) |
| `inventory-mappers.ts`, `inventory.types.ts` | filas → respuestas, con costos ocultos según permiso |
| `domain/` | reglas puras con pruebas unitarias: cantidades, costo promedio, motivos y conteo, hash de la operación, folios, emparejamiento de movimientos |

`InventoryModule` importa `AuditModule` y `CatalogModule` (por `SequencesService`, que da los folios) y exporta
`InventoryLedgerService`, `InventoryReconciliation`, `InventoryTx` e `InventoryOperationsService` (los dos últimos los
usa `PurchasesModule`).

## Libro inmutable y saldo materializado

- `inventory_movements` es el libro: una fila por movimiento con la cantidad **con signo**, el costo, la
  existencia y el promedio que dejó, el documento de origen y quién lo hizo. El trigger
  `inventory_movements_no_update_delete` rechaza `UPDATE` y `DELETE` ("inventory_movements es de solo inserción").
  `TRUNCATE` (las e2e) no dispara triggers por fila.
- `inventories` es el saldo por `(organization_id, variant_id, warehouse_id)`: `on_hand`, `reserved_quantity`,
  `average_cost`, `minimum_quantity` y `last_movement_seq` (0 = sin movimientos). Se materializa para leer y
  bloquear una sola fila en cada operación, en vez de sumar el libro.
- La CHECK `inventory_movements_source_check` exige exactamente un documento: el ajuste para los tipos de ajuste,
  la transferencia para los de transferencia, la venta (`sale_id`) para `sale` y `sale_cancellation` y la recepción
  de compra (`goods_receipt_id`) para `purchase_receipt`; ninguno para los reservados (`sale_return`,
  `supplier_return`), hasta que existan sus tablas. La CHECK
  `on_hand >= 0` de `inventories` ya no existe: los negativos los controla el ledger.
- Cantidades y costos son `Prisma.Decimal` en todo el código (nunca `number`); los cálculos usan
  `Decimal.clone({ precision: 40 })` para no perder dígitos con saldos grandes.

## `InventoryLedgerService`

Sin dependencias en el constructor (el seed lo crea con `new`). Corre **siempre dentro de la transacción del que
llama**: no abre transacciones, no audita, no consulta permisos ni conoce documentos o idempotencia.

```ts
lock(tx, organizationId, keys: StockKey[], { alsoRequireActive? }): Promise<Map<string, LockedStock>>
record(tx, {
  organizationId, actorId, source: { adjustmentId? | transferId? | saleId? | goodsReceiptId? }, lines: LedgerLine[],
  limit?: 'on_hand' | 'available', allowNegative?, alsoRequireActive?,
}): Promise<{ movements: LedgerMovement[]; balances: LedgerBalance[]; resolutions: LedgerCostResolution[] }>
reserve(tx, { organizationId, variantId, warehouseId, quantity }): Promise<LedgerBalance>
release(tx, { organizationId, variantId, warehouseId, quantity }): Promise<LedgerBalance>
```

- `LedgerLine` = `{ direction, type, variantId, warehouseId, quantity (> 0), unitCost?, line? }`. La dirección
  da el signo; `line` solo sirve para los errores de partida. En una entrada, `unitCost` ausente toma el promedio
  vigente; un `Decimal` es el **costo del documento**. `null` solo con `sale_cancellation` (cancelación de una
  salida que no tuvo costo); con otro tipo es un bug del llamador (500).
- `source` debe cuadrar con el tipo (`assertSource`): `sale` y `sale_cancellation` exigen `saleId` y nada más;
  `purchase_receipt` exige `goodsReceiptId` y nada más (sin él es un bug del llamador, 500).
- `allowNegative` solo surte efecto con `limit: 'on_hand'` y `organizations.allow_negative_stock` encendido. Solo
  `SalesService.confirm` lo pasa; ajustes, conteos y envíos siguen respondiendo 409 `insufficient_stock`.
- `initial_stock` sobre un saldo que ya tiene movimientos se admite si todos son `sale` o `sale_cancellation`
  (existencia inicial después de vender); si no, 409 `initial_stock_exists`.
- `lock` bloquea (y crea en 0 si faltan) los saldos y devuelve un `Map` con clave `${warehouseId}:${variantId}`
  en minúsculas (`stockKey()`); los ids se pasan a minúsculas al entrar. Variantes o almacenes ajenos dan 400 (sus
  llamadores los reciben en un cuerpo); quien recibe ids en la ruta los busca antes y responde 404.
- `record` valida la precisión con la unidad bloqueada, la existencia inicial, el costo y el límite de salida;
  calcula el promedio; inserta todos los movimientos y actualiza los saldos. Si una línea falla, lanza y la
  transacción del que llama se revierte. `lines: []`, una cantidad fuera de rango o un `source` incoherente son
  bugs del llamador (`Error`, 500).
- `lock` se puede llamar antes de `record` con las mismas claves (aplicar un ajuste lo hace para leer la
  existencia del conteo); repetirlo en la misma transacción no espera ni cambia `updated_at`.

### Costo de lo vendido sin existencia

Regla de negocio en [`../04-business-rules/inventario.md`](../04-business-rules/inventario.md) ("Costo de lo vendido
sin existencia"). En `record`, después de `lock`:

- **Qué entradas resuelven.** Una línea de entrada con costo del documento (`unitCost` `Decimal`) sobre una
  existencia en memoria negativa. Entran así la existencia inicial y el ajuste o conteo con costo capturado, la
  recepción de transferencia (`sentUnitCost`), `purchase_receipt` y la cancelación que entra con costo. El ajuste sin
  costo (al promedio) no resuelve.
- **Cálculo.** Lee las salidas pendientes de la clave (`pendingCostOutbounds` de `stock-queries.ts`: salidas `sale`
  sin costo de ventas `completed`, menos lo ya resuelto, por `sequence`; sin la venta que se está cancelando) una vez
  por clave, con la fila de `inventories` ya bloqueada, y reparte con `allocateCostResolution` (`domain/costing.ts`,
  pura). Lo asignado se descuenta en memoria si otra línea de la misma llamada toca la clave. El promedio se calcula
  igual que antes (`planInbound`).
- **Escritura.** Tras `createManyAndReturn` de los movimientos, inserta los tramos en `inventory_cost_resolutions`
  con el id de la entrada (orden de `attachLines`) y los devuelve en `resolutions`.
- **Cancelación.** Con `sale_cancellation` y `unitCost` `null`, busca la salida original de la venta y sus tramos;
  si hay, entra a `resolvedUnitCost` (`redondear(Σ q·c / Σ q, 4)`); si no, sin costo como antes
  (`planInboundWithoutCost`). `SaleCancellationService` no cambió: sigue pasando `item.unitCost ?? null`.
- **Tabla.** `inventory_cost_resolutions` (salida, entrada, cantidad, costo, importe) es de solo inserción (trigger
  `inventory_cost_resolutions_immutable`); las FK compuestas `(organization_id, variant_id, warehouse_id,
  *_movement_id)` contra `inventory_movements_stock_ref_key` garantizan que salida y entrada son de la misma
  organización, variante y almacén. El libro (`inventory_movements`) no se toca.
- **Concurrencia.** Ventas, ajustes, transferencias y cancelaciones bloquean la misma fila de `inventories` antes de
  planear, y la lectura de pendientes es una sentencia nueva tras el bloqueo (READ COMMITTED): si la venta llega
  primero, la entrada la ve y la resuelve; si la entrada llega primero, la venta sale al promedio nuevo. Respaldo:
  UNIQUE `inventory_cost_resolutions_pair_key` mapeado a 409 `concurrent_update` y la conciliación.
- **Lecturas.** El listado de existencias y el kardex calculan el pendiente con el mismo fragmento
  (`costPendingOutboundsSql`) sobre el índice parcial `inventory_movements_cost_pending_idx`; no hay columna
  materializada que conciliar. El detalle de la venta calcula el costo efectivo de cada partida (`lineCost` de
  `sales.service.ts`).
- **Reportes.** El módulo de reportes usará el costo resuelto: `sale_items.unit_cost × cantidad` o, si es `NULL`,
  `Σ amount` de las resoluciones de su salida, y el resto como pendiente. El costo de ventas excluye las
  ventas canceladas, aunque tengan tramos de resolución (la cancelación devuelve la mercancía al costo resuelto).

### Quién lo usa

- **Ventas** ([`ventas-y-caja.md`](ventas-y-caja.md)): la confirmación llama `lock` y después `record` con una
  línea `sale` por partida, `source: { saleId }`, `limit: 'on_hand'` y `allowNegative: true`; la cancelación llama
  `record` con `sale_cancellation` al costo de la salida original (o `null`: el ledger usa el costo resuelto si lo
  hay). El kardex muestra la venta como
  documento (`{ type: 'sale', id, folio }`).
- **Compras** ([`compras.md`](compras.md)): la recepción (y la directa) llama `lock` y después `record` con una
  línea `purchase_receipt` por partida recibida, `source: { goodsReceiptId }` y `unitCost` = costo `u` de la
  partida (sin IVA): recalcula el promedio y resuelve las ventas pendientes de costo, como cualquier entrada con
  costo. Sin `limit` ni `allowNegative` (es entrada). Una orden de compra no toca existencias fuera de la
  recepción. El kardex muestra `{ type: 'purchase_receipt', id, folio, purchaseOrder: { id, folio } }`.

### Usos futuros

- **Devoluciones**: `sale_return` cuando exista la devolución parcial.
- **Sincronización**: `/sync/push` guarda el `operation_id` del dispositivo en `inventory_operations` y llama
  `record` en la misma transacción; los cupos offline usan `reserve`/`release`.

## Concurrencia

Bloqueo pesimista de las filas de saldo y cálculo en la aplicación, con READ COMMITTED. Toda transacción que toca
inventario o compras toma los bloqueos en este orden, con una sola numeración (cada grupo por `id`; los saldos por
`(warehouse_id, variant_id)`):

0. bloqueo consultivo de la `Idempotency-Key` (solo la recepción directa, que no tiene documento que bloquear);
1. documento `FOR UPDATE`: `stock_adjustments`, `stock_transfers` o `purchase_orders` (editar, autorizar, recibir,
   cerrar, cancelar); ninguna transacción toma dos documentos;
2. sucursal `FOR NO KEY UPDATE` (solo al cambiar el almacén predeterminado);
3. `suppliers` `FOR SHARE` (autorizar y recepción directa); `FOR NO KEY UPDATE` solo al editar, desactivar o
   reactivar el proveedor, que no toma nada más;
4. productos `FOR SHARE`;
5. unidades `FOR SHARE` (leídas en una sentencia nueva después del bloqueo: ven un cambio de unidad recién
   confirmado);
6. almacenes `FOR SHARE` (autorizar una compra lo toma a mano; el ledger en los demás); `FOR UPDATE` al editar,
   desactivar o reactivar. Al cambiar el predeterminado, el almacén que se marca y el predeterminado actual se toman
   **juntos**, `ORDER BY id`, antes de cualquier `UPDATE`;
7. filas de `inventories`, una por clave con `INSERT … ON CONFLICT DO UPDATE … RETURNING` (crea y bloquea en una
   sentencia);
8. `sequences`: una sola fila (borrador de ajuste, transferencia u orden de compra, o la recepción), o
   `goods_receipt:<b>` y luego `purchase_order:<b>` (orden alfabético) en la recepción directa.

Un `UPDATE` cuenta como bloqueo de las filas que toca, así que cada grupo se bloquea completo antes de escribir en
él. Guardar un borrador (de ajuste, transferencia u orden de compra) no toma nada de 2 a 7 (valida con lecturas
simples). Las FK de compras toman `FOR KEY SHARE` sobre sucursal, proveedor, almacén, variante y producto al
insertar; es compatible con `FOR SHARE` y `FOR NO KEY UPDATE` y solo espera a un `FOR UPDATE` del catálogo o del
almacén, cuyos dueños no piden después filas de compras: no forma ciclo. Las carreras de compras están en
[`compras.md`](compras.md#concurrencia). El catálogo toma producto antes que
unidad, igual que el inventario, y no toma almacenes ni saldos: no hay ciclo. El cambio de unidad de un producto y
la baja de precisión de una unidad consultan los movimientos con el producto o la unidad `FOR UPDATE`, así que
esperan a una aplicación en curso y ven su movimiento (409).

`InventoryTx.write` usa `timeout` 5 s (15 s en aplicar, enviar y recibir) y `maxWait` 5 s, **sin reintento**:

| Error | Respuesta |
| --- | --- |
| interbloqueo o conflicto de escritura | 409 `concurrent_update` (log `error`, sin SQL ni parámetros) |
| transacción expirada (`P2028`) | 409 `concurrent_update` (log `warn`) |
| `P2002`/`P2003` en una restricción conocida (`CONFLICTS` de `src/common/prisma-errors.ts`) | la respuesta mapeada; si es `concurrent_update`, log `error` "faltó un bloqueo" |
| CHECK, trigger o restricción sin mapear | 500 |

En todos los casos la transacción se revierte completa: ni movimientos, ni saldo, ni clave de idempotencia.

## Idempotencia en la misma transacción

La clave (`Idempotency-Key`) se guarda en `inventory_operations` (PK `(organization_id, operation_id)`) **en la
misma transacción** que los movimientos: quedan las dos cosas o ninguna. Por eso no se usa un almacén externo
(como `@nestjs/idempotency`), cuya escritura no es atómica con el commit. Flujo de un comando:

1. documento `FOR UPDATE` (404 si no es de la organización);
2. busca la clave: con el mismo tipo, documento y hash → repetición (respuesta armada desde la BD, cabecera
   `Idempotent-Replayed: true`); con otro → 409 `idempotency_key_reused`;
3. estado distinto del esperado → 409 `invalid_document_state`;
4. inserta la clave;
5. ledger, documento y auditoría.

El hash es SHA-256 de `{ kind, documentId, payload }`, con el id del documento leído de la BD (minúsculas). En la
recepción, `payload` son las partidas `[itemId en minúsculas, cantidad.toFixed()]` ordenadas: `"3"` = `"3.000"`,
pero `"1.2504"` ≠ `"1.250"` (sin redondeo). Dos peticiones con la misma clave en paralelo se serializan en el
documento y la segunda responde como repetición; con la misma clave en documentos distintos, la segunda choca en
la PK y recibe 409. Los servicios devuelven `CommandOutcome { result, replayed }` y el controlador pone la
cabecera; el cuerpo nunca lleva `replayed`.

## Conciliación

`InventoryReconciliation.check(client, organizationId?)` hace solo `SELECT` (sin transacción) y devuelve las
diferencias:

- `balance`: un saldo cuyo `on_hand` no es la suma de sus movimientos, cuyo `last_movement_seq` no es el número ni
  el máximo de sus movimientos, o cuyo último movimiento no dejó ese `on_hand`;
- `transfer_item`: una partida recibida con `enviada ≠ recibida + faltante`;
- `transfer_movements`: una transferencia enviada o recibida cuyos `transfer_out` no suman lo enviado o cuyos
  `transfer_in` no suman lo recibido;
- `purchase_item` y `purchase_receipt_movements`: recibido de las partidas de compra contra sus recepciones, y cada
  partida de recepción contra su movimiento `purchase_receipt` ([`compras.md`](compras.md#conciliación));
- `cost_resolution` (`problem`): `row`, un tramo cuya salida no es una venta sin costo, cuya entrada no es posterior
  o no tiene costo, o cuyo costo o importe (`round(cantidad × costo, 2)`) no cuadran; `outbound`, una salida resuelta
  por más de lo vendido; `inbound`, una entrada que costeó más de `min(cantidad, max(0, −existencia previa))`.

La conciliación de saldos no cambió: la resolución no agrega movimientos.

`npm run inventory:reconcile` (`prisma/reconcile-inventory.ts`) la corre sobre la base de `DATABASE_URL`, imprime
el número de diferencias y las primeras 20 (solo ids y cantidades) y sale con 0 o 1. Las e2e la llaman en
`afterAll` de cada archivo de inventario (`expectReconciled`).

## Preparación offline

Nada de esto se implementa todavía:

- Cursor del futuro `/sync/pull`: `(organization_id, updated_at)` en `inventories` (índice
  `inventories_organization_id_updated_at_idx`, `id` como desempate). Todo cambio de existencia, reservado, costo
  o mínimo pasa por `tx.inventory.update`, que mueve `updated_at`; el SQL de bloqueo no lo mueve.
- Los cupos offline por dispositivo, variante y almacén encajan como reservas (`reserve` al asignar el cupo,
  `release` o venta al sincronizar). En el cliente, una tabla local de Drift guardará el saldo descargado con el
  cursor.
- Las ventas offline traerán su `operation_id` del dispositivo; `/sync/push` llamará a `SalesService.confirm`, que
  lo guarda en `commerce_operations` y `sales.operation_id` con la misma regla de "misma clave, mismo resultado"
  ([`ventas-y-caja.md`](ventas-y-caja.md#preparación-offline)).
