# Inventario

Reglas que aplica la API en existencias, almacenes, ajustes y transferencias. El contrato HTTP está en
[`../03-api/inventario.md`](../03-api/inventario.md) y el diseño interno en
[`../02-architecture/inventario.md`](../02-architecture/inventario.md).

## Libro y saldo

- Toda existencia sale de un **movimiento** en `inventory_movements` (el libro). El libro es de solo inserción:
  un trigger rechaza `UPDATE` y `DELETE`. Un error se corrige con otro movimiento (un ajuste de corrección), no
  editando el anterior.
- El **saldo** de cada variante en cada almacén (`inventories`) es una copia materializada del libro: existencia,
  reservado, costo promedio, mínimo y número del último movimiento. Solo `InventoryLedgerService` lo cambia, en la
  misma transacción que el movimiento.
- La conciliación (`npm run inventory:reconcile`) comprueba que cada saldo sea igual a la suma de sus movimientos
  y que cada transferencia recibida cuadre.
- Los movimientos de una variante en un almacén se numeran 1, 2, 3… (`sequence`); el kardex sigue ese orden.

Tipos de movimiento: `initial_stock`, `adjustment_in`, `adjustment_out`, `transfer_out`, `transfer_in`. Los
tipos `sale`, `sale_return`, `purchase_receipt` y `supplier_return` están reservados para ventas y compras; ninguna
ruta de esta fase los genera.

## Cantidades y precisión

- Las cantidades viajan como texto. La precisión la da la **unidad del producto**: `pza` admite 0 decimales y
  `kg` 3. `"1.5"` en pza y `"1.2505"` en kg se rechazan con `invalid_quantity_precision`; `"1.25"` en kg se
  acepta y se muestra `"1.250"`.
- Máximo por cantidad: 9,999,999.999. Las partidas de un documento son mayores que 0; la cantidad contada, la
  recibida y el mínimo pueden ser 0.
- La precisión se valida al guardar el borrador (respuesta temprana) y otra vez al aplicar, enviar o recibir,
  contra la unidad vigente en ese momento. La segunda es la que cuenta.
- Una cantidad guardada que tiene más decimales que la unidad vigente (porque la unidad cambió cuando aún no
  había movimientos) se muestra tal cual, sin redondear: `"1.5"` con precisión 0 se muestra `"1.5"`. Aplicar o
  enviar un borrador así da 400 `invalid_quantity_precision`.

## Costo promedio ponderado

- Costo unitario y promedio con 4 decimales, cantidades con 3, importes (valor de existencia y del faltante) con
  2. Redondeo ROUND_HALF_UP solo al final de cada cálculo.
- **Entrada con costo `c`**: si la existencia es ≤ 0 o el saldo no tiene promedio, el promedio nuevo es `c`; si
  no, `(Q·P + q·c) / (Q + q)` redondeado a 4 decimales.
- **Entrada sin costo**: usa el promedio vigente y no lo cambia. Si no hay promedio → 409 `unit_cost_required`.
- **Salida**: sale al promedio vigente; el promedio no cambia. Si la existencia llega a 0, el promedio se conserva
  hasta la siguiente entrada con costo.
- Valor de la existencia = existencia × promedio, a 2 decimales (`"0.00"` sin promedio).

| # | Saldo previo | Movimiento | Promedio resultante | Costo del movimiento |
| --- | --- | --- | --- | --- |
| 1 | 10 pza a 12.0000 | entrada 5 a 15.0000 | (120 + 75) / 15 = **13.0000** | 15.0000 |
| 2 | 3 pza a 10.0000 | entrada 4 a 11.0000 | 74 / 7 = 10.571428… → **10.5714** | 11.0000 |
| 3 | 1 pza a 10.0000 | entrada 2 a 10.0100 | 30.02 / 3 = 10.006666… → **10.0067** | 10.0100 |
| 4 | 2.500 kg a 80.0000 | entrada 1.250 kg a 92.0000 | 315 / 3.75 = **84.0000** | 92.0000 |
| 5 | 0 pza (promedio 9.0000) | entrada 6 a 7.5000 | **7.5000** (saldo en 0) | 7.5000 |
| 6 | 7 pza a 10.5714 | salida 2 | **10.5714** | 10.5714 |
| 7 | destino 3 pza a 12.0000 | entrada por transferencia 2 a 10.5714 | 57.1428 / 5 = 11.42856 → **11.4286** | 10.5714 |
| 8 | 10 pza a 12.0000 | entrada 2 sin costo | **12.0000** | 12.0000 |
| 9 | 0 pza sin promedio | entrada 5 sin costo | 409 `unit_cost_required` | — |
| 10 | 3 pza a 0.0001 | entrada 3 a 0.0002 | 0.00015 → **0.0002** (empate, ROUND_HALF_UP) | 0.0002 |

Valores: 1 × 10.5714 = **10.57**; 6 × 10.5714 = 63.4284 → **63.43**; 12.500 kg × 28.3000 = **353.75**.

## Existencias negativas

- Ninguna operación de esta fase deja la existencia en negativo: una salida mayor que la existencia responde 409
  `insufficient_stock` con la partida y el disponible.
- `organizations.allow_negative_stock` existe para el POS futuro y solo se respetará cuando quien llama lo pida
  explícitamente. Ajustes y transferencias siempre rechazan, aunque el flag esté encendido.

## Reservas

- Disponible = existencia − reservado (se calcula, no se guarda).
- `reserve` y `release` del ledger mueven el reservado sin crear movimiento; reservar más que el disponible da
  409 `insufficient_stock` y liberar nunca deja el reservado por debajo de 0. Aún no hay API pública: las usarán
  pedidos, ecommerce y los cupos offline.
- Enviar una transferencia descuenta del **disponible**. Los ajustes de salida y los conteos descuentan de la
  **existencia** (pueden dejar el disponible en negativo; el listado lo muestra así).

## Almacenes

- Cada organización nace con el almacén `principal`, predeterminado de la sucursal `matriz`.
- `code` (`^[a-z0-9_-]{1,16}$`, en minúsculas) es único en la organización y no se edita; tampoco la sucursal.
  `name` se edita aunque el almacén esté inactivo.
- **Predeterminado**: uno por sucursal. Marcar otro (`PATCH { isDefault: true }`) desmarca el anterior en la
  misma transacción. No se puede "desmarcar" (`isDefault: false` da 400) ni marcar un almacén inactivo (409
  `invalid_warehouse`; el predeterminado anterior sigue igual). Un almacén nuevo sin `isDefault` no se marca solo.
- **Desactivar**: no se puede si es el predeterminado (409 `warehouse_is_default`), si tiene existencia o
  reservado distinto de 0 en alguna variante (409 `warehouse_has_stock`) o si tiene transferencias enviadas sin
  recibir como origen o destino (409 `warehouse_has_open_transfers`). **Reactivar** exige la sucursal activa.
  Ambos son idempotentes: si ya estaba así, no cambia nada ni se audita.
- Un almacén inactivo no se acepta en documentos nuevos (400 `invalid_warehouse`) ni deja aplicar o enviar un
  borrador que lo use (409); tampoco se le fija un mínimo (409). Sus existencias, kardex y documentos se siguen
  consultando.

## Ajustes

| Motivo | Captura | Movimiento |
| --- | --- | --- |
| `physical_count` (conteo físico) | cantidad contada (≥ 0); costo opcional | entrada o salida por la diferencia, al aplicar |
| `shrinkage` (merma), `damage` (daño), `expiry` (caducidad) | cantidad | salida `adjustment_out` al promedio |
| `initial_stock` (existencia inicial) | cantidad y costo | entrada `initial_stock` |
| `correction` (corrección) | cantidad y dirección; costo opcional solo en entrada | `adjustment_in` / `adjustment_out` |

- **Estados**: `draft → applied` y `draft → cancelled`. Solo un borrador se edita, aplica o cancela; cualquier
  otra transición da 409 `invalid_document_state`. No hay borrado. Al editar, las partidas se reemplazan
  completas.
- **Costo al editar sin `inventory.read_costs`**: quien no ve costos no puede mandarlos (403), así que al editar
  un borrador cada partida conserva el costo que ya tenía su variante, aunque lo haya capturado otro usuario. Si
  el motivo o la dirección nuevos no admiten costo (merma, daño, caducidad, corrección de salida), el costo se
  descarta.
- Folio `AJ-000001` consecutivo por organización. De 1 a 200 partidas, sin variantes repetidas. Se aceptan
  variantes y productos inactivos.
- **Conteo**: al aplicar se toma la existencia con la fila bloqueada como esperada; diferencia = contada −
  esperada. Diferencia positiva: entrada con el costo capturado o, si no hay, al promedio (sin ninguno, 409
  `unit_cost_required` y el ajuste sigue en borrador). Diferencia negativa: salida al promedio. Diferencia 0:
  la partida guarda esperada, contada y diferencia, sin movimiento. Ejemplo con existencia 10: contada 8 →
  salida 2; contada 12 → entrada 2; contada 10 → sin movimiento. Una baja mayor que 9,999,999.999 se rechaza
  (400) y se registra con varios ajustes de salida.
- **Existencia inicial**: solo si la variante no tiene movimientos en ese almacén; si ya tiene, 409
  `initial_stock_exists` (usa una corrección).
- Aplicar no deja nada a medias: si una partida falla, no se registra ningún movimiento y el ajuste sigue en
  borrador.

## Transferencias y faltantes

- Origen y destino distintos, activos y de la organización. Folio `TR-000001`.
- **Estados**: `draft → sent → received` y `draft → cancelled`. Una transferencia enviada no se cancela: se
  corrige con otra de regreso. No hay recepciones parciales.
- **Enviar**: salida `transfer_out` del origen por partida, limitada por el disponible, al promedio vigente del
  origen, que queda guardado como costo enviado de la partida. Si una partida no alcanza, no se envía nada.
- **Recibir**: se capturan todas las partidas, con `0 ≤ recibida ≤ enviada`. Cada partida con recibida > 0 es una
  entrada `transfer_in` en el destino con el costo enviado (recalcula el promedio del destino, caso 7 de la
  tabla). Faltante = enviada − recibida.
- **Faltante**: queda en la partida (cantidad) y en la respuesta (valor = faltante × costo enviado, 2
  decimales, con `inventory.read_costs`). No vuelve al origen ni entra al destino y no genera movimiento. Por
  transferencia, Σ enviada = Σ recibida + Σ faltante, y la conciliación lo comprueba.
- Ejemplo: el origen tiene 10 a 10.5714 y envía 4 → queda en 6. El destino recibe 3 → 3 a 10.5714; faltante 1 con
  valor 10.57.
- Mercancía en tránsito: `GET /inventory/transfers?status=sent&warehouseId=…`.

## Idempotencia

Aplicar, enviar y recibir exigen `Idempotency-Key`. La misma clave repetida devuelve el mismo resultado sin
duplicar movimientos ni auditoría; usada en otra operación da 409. Se genera una clave por confirmación del
usuario y se reutiliza en los reintentos. Detalle en [`../03-api/inventario.md`](../03-api/inventario.md#idempotencia).

## Mínimos

- Mínimo por variante y almacén (`PUT …/minimum`), ≥ 0 con la precisión de la unidad; `null` lo quita.
- **Bajo mínimo** = mínimo no nulo y disponible estrictamente menor que el mínimo. Mínimo nulo = sin alerta.
- Fijar un mínimo crea la fila de saldo en 0 si no existía, sin movimiento. Quitarlo de una fila que no existe
  responde la existencia en cero sin crear la fila. El mismo valor no cambia nada ni se audita.

## Unidad bloqueada

- Mientras una variante del producto no tenga movimientos, la unidad del producto se puede cambiar y la precisión
  de una unidad se puede bajar.
- Con movimientos: cambiar la unidad del producto da 409 `unit_change_blocked`, y bajar la precisión (o quitar las
  fracciones) de una unidad que usa algún producto con movimientos da 409 `unit_in_use`. Subir la precisión
  siempre se permite. Tener solo un mínimo (sin movimientos) no bloquea.

## Lotes

`products.tracks_lots` y la tabla `stock_lots` existen sin lógica. La API no acepta `tracksLots` (400) ni lo
devuelve.

## Auditoría

Cada transición se audita en `audit_logs` dentro de la misma transacción, sin costos: `warehouses.created`,
`.updated`, `.default_changed`, `.deactivated`, `.reactivated`; `stock_adjustments.created`, `.updated`,
`.applied`, `.cancelled`; `stock_transfers.created`, `.updated`, `.sent`, `.received` (con los faltantes),
`.cancelled`; `inventories.minimum_set` (`before`, `after`). Una repetición idempotente y el seed no auditan.

## Datos de ejemplo

`npm run db:seed` siembra existencias en `principal` de `demo` (y de `demo-b` con
`SEED_EXTRA_ORGANIZATION=true`); `npm run db:seed:qa` siembra las de `demo-b`. Son un ajuste `initial_stock`
aplicado por organización, sin actor:

| Organización | SKU | Cantidad | Costo | Mínimo |
| --- | --- | --- | --- | --- |
| `demo` | `DEMO-REF-600` | 24 | 11.5000 | 30 (bajo mínimo) |
| `demo` | `DEMO-FRI-KG` | 12.500 kg | 28.3000 | 5.000 |
| `demo` | `DEMO-PLA-M-BL` | 10 | 85.0000 | — |
| `demo-b` | `DEMOB-CLA-KG` | 8.750 kg | 41.2000 | 10.000 (bajo mínimo) |
| `demo-b` | `DEMOB-PIN-BL` | 6 | 310.0000 | 2 |
| `demo-b` | `DEMOB-SEM-1K` | 15 | 72.0000 | — |

Una línea se salta si la variante no existe o ya tiene movimientos en `principal`, y todas si `principal` falta o
está inactivo. Correr los seeds otra vez no crea nada.
