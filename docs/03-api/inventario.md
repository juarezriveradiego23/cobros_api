# Inventario

Contrato de los endpoints del inventario: almacenes, existencias, kardex, mínimos, ajustes y transferencias.
Prefijo de todas las rutas: `/api/v1`. Swagger los muestra con la etiqueta `inventory` en
`http://localhost:3000/api/docs`.

Las reglas de negocio están en [`../04-business-rules/inventario.md`](../04-business-rules/inventario.md) y los
permisos en [`../04-business-rules/roles-y-permisos.md`](../04-business-rules/roles-y-permisos.md). El diseño
interno (libro, saldo, bloqueos e idempotencia) está en
[`../02-architecture/inventario.md`](../02-architecture/inventario.md).

## Reglas generales

- Todas las rutas piden `Authorization: Bearer <accessToken>`. Sin token → 401; sin el permiso de la ruta → 403
  `permission_denied`.
- La organización sale del token. Ningún cuerpo ni query acepta `organizationId` (400). Un id de otra
  organización en la ruta responde 404, igual que uno inexistente; en un cuerpo responde 400
  (`invalid_warehouse`, `invalid_variant`, `invalid_branch`).
- Los ids de la ruta son UUID (si no, 400 `validation_failed`); se aceptan en mayúsculas o minúsculas.
- Campos no declarados → 400 `validation_failed` (formato del `ValidationPipe`: `message` es una lista).
- Los comandos `POST …/apply|send|receive|cancel|deactivate|reactivate` responden 200.

### Cantidades, costos e importes

Viajan siempre como **texto**, nunca como número JSON.

| Tipo | Entrada | Salida |
| --- | --- | --- |
| Cantidad | `^(0\|[1-9][0-9]{0,6})(\.[0-9]{1,6})?$`, hasta `9999999.999`; partidas > 0; contada, recibida y mínimo ≥ 0. Los decimales deben caber en la precisión de la unidad (si no, 400 `invalid_quantity_precision`) | con la precisión de la unidad: `"5"` (pza), `"1.250"` (kg). Si el valor guardado tiene más decimales que la unidad vigente, se muestra sin redondear (`"1.5"` con precisión 0) |
| Costo | `^(0\|[1-9][0-9]{0,6})(\.[0-9]{1,4})?$` | 4 decimales: `"10.5714"` |
| Importe | — | 2 decimales: `"63.43"` |

`5` (número), `"abc"`, `"-1"`, `"01"` y `"10000000"` dan 400 `validation_failed`; `"1.5"` en pza y `"1.2505"` en
kg dan 400 `invalid_quantity_precision`.

### Costos ocultos

Las claves de costo solo aparecen si el usuario tiene `inventory.read_costs`; sin él **se omiten** (no van en
`null`): `averageCost`, `stockValue`, `unitCost`, `appliedUnitCost`, `averageCostAfter`, `sentUnitCost`,
`shortageValue`, `shortageValueTotal`, `costResolution`, `resolves`. `costPendingQuantity` es una cantidad, no un
importe: sale con `inventory.read`. Aplica a existencias, buscador, kardex, ajustes, transferencias y
`OperationResult` (también en una repetición). Un cuerpo con `unitCost` sin ese permiso responde 403
`permission_denied` y no guarda nada, en el alta y en la edición. Al editar un ajuste sin ese permiso
(`PUT /inventory/adjustments/:id`), cada partida sin `unitCost` conserva el costo que ya tenía la partida de la
misma variante, si el motivo y la dirección nuevos lo admiten; si no lo admiten, se descarta. Los motivos se
revisan con ese costo (un `initial_stock` con costo previo se guarda; una variante nueva sin costo sigue dando 400
`validation_failed`). El alta no tiene costo previo que conservar.

### Fechas de los listados

`from` y `to` son instantes ISO 8601 **con hora y zona** y a lo sumo 3 decimales de segundo, y `from ≤ to`.
Aceptados: `2026-12-01T06:00:00.000Z`, `2026-12-01T00:00:00-06:00`, `2026-12-01T06:00Z`. Rechazados (400
`validation_failed`, "from y to deben ser instantes ISO 8601 con zona"): `2026-12-01`, `2026-12-01T06:00:00`,
`2026-12-01T06:00:00.000000Z`. El front manda el inicio y el fin del día local.

Paginación: `page` ≥ 1 (1) y `pageSize` 1–100 (20). Booleanos de query: solo `true` o `false`.

## Endpoints

| Método y ruta | Permiso | Entrada | Respuesta | Errores propios |
| --- | --- | --- | --- | --- |
| `GET /warehouses` | `inventory.read` | `?status=active\|inactive\|all` (`active`) | 200 `WarehouseInfo[]` por `code` | — |
| `GET /warehouses/:id` | `inventory.read` | — | 200 `WarehouseInfo` | 404 `warehouse_not_found` |
| `POST /warehouses` | `warehouses.manage` | `{ code, name, branchId, isDefault? }` | 201 `WarehouseInfo` | 400 `invalid_branch`; 409 `warehouse_code_taken` |
| `PATCH /warehouses/:id` | `warehouses.manage` | `{ name?, isDefault?: true }` (al menos uno) | 200 `WarehouseInfo` | 404; 400 `validation_failed` (`isDefault: false`); 409 `invalid_warehouse` (marcar un inactivo) |
| `POST /warehouses/:id/deactivate` | `warehouses.manage` | — | 200 (idempotente) | 404; 409 `warehouse_is_default`, `warehouse_has_stock`, `warehouse_has_open_transfers`, `warehouse_in_use` (lo usa una caja activa) |
| `POST /warehouses/:id/reactivate` | `warehouses.manage` | — | 200 (idempotente) | 404; 400 `invalid_branch` |
| `GET /inventory/stock` | `inventory.read` | `?warehouseId&search&belowMinimum&nonZero&negative&costPending&page&pageSize` | 200 `StockPage` | — |
| `GET /inventory/variants/:variantId/stock` | `inventory.read` | — | 200 `VariantStock` | 404 `variant_not_found` |
| `GET /inventory/products/:productId/stock` | `inventory.read` | — | 200 `ProductStock` | 404 `product_not_found` |
| `GET /inventory/warehouses/:warehouseId/variants` | `inventory.read` | `?search&includeInactive&page&pageSize` | 200 `VariantOptionPage` | 404 `warehouse_not_found` |
| `GET /inventory/variants/:variantId/warehouses/:warehouseId/kardex` | `inventory.read` | `?from&to&types&order&page&pageSize` | 200 `KardexPage` | 404 `variant_not_found`, `warehouse_not_found` |
| `PUT /inventory/variants/:variantId/warehouses/:warehouseId/minimum` | `inventory.adjust` | `{ minimumQuantity: string \| null }` | 200 `StockEntry` | 404 `variant_not_found`, `warehouse_not_found`; 400 `invalid_quantity_precision`; 409 `invalid_warehouse` (inactivo) |
| `GET /inventory/adjustments` | `inventory.read` | `?warehouseId&status&reason&from&to&page&pageSize` | 200 `AdjustmentPage` | — |
| `GET /inventory/adjustments/:id` | `inventory.read` | — | 200 `AdjustmentDetail` | 404 `adjustment_not_found` |
| `POST /inventory/adjustments` | `inventory.adjust` | `AdjustmentDto` | 201 `AdjustmentDetail` (`draft`) | 400 `invalid_warehouse`, `invalid_variant`, `invalid_quantity_precision`; 403 costo sin `inventory.read_costs` |
| `PUT /inventory/adjustments/:id` | `inventory.adjust` | `AdjustmentDto` | 200 `AdjustmentDetail` | los del alta; 404; 409 `invalid_document_state` |
| `POST /inventory/adjustments/:id/apply` | `inventory.adjust` | cabecera `Idempotency-Key` | 200 `OperationResult<AdjustmentDetail>` | 404; 400 `invalid_quantity_precision`; 409 `invalid_document_state`, `idempotency_key_reused`, `insufficient_stock`, `unit_cost_required`, `initial_stock_exists`, `invalid_warehouse`, `concurrent_update` |
| `POST /inventory/adjustments/:id/cancel` | `inventory.adjust` | — | 200 `AdjustmentDetail` | 404; 409 `invalid_document_state` |
| `GET /inventory/transfers` | `inventory.read` | `?sourceWarehouseId&destinationWarehouseId&warehouseId&status&from&to&page&pageSize` | 200 `TransferPage` | — |
| `GET /inventory/transfers/:id` | `inventory.read` | — | 200 `TransferDetail` | 404 `transfer_not_found` |
| `POST /inventory/transfers` | `inventory.transfer` | `TransferDto` | 201 `TransferDetail` (`draft`) | 400 `invalid_transfer_warehouses`, `invalid_warehouse`, `invalid_variant`, `invalid_quantity_precision` |
| `PUT /inventory/transfers/:id` | `inventory.transfer` | `TransferDto` | 200 `TransferDetail` | los del alta; 404; 409 `invalid_document_state` |
| `POST /inventory/transfers/:id/send` | `inventory.transfer` | cabecera `Idempotency-Key` | 200 `OperationResult<TransferDetail>` | 404; 400 `invalid_quantity_precision`; 409 `invalid_document_state`, `idempotency_key_reused`, `insufficient_stock`, `invalid_warehouse`, `concurrent_update` |
| `POST /inventory/transfers/:id/receive` | `inventory.transfer` | cabecera + `{ items: [{ itemId, receivedQuantity }] }` | 200 `OperationResult<TransferDetail>` | 404; 400 `validation_failed`, `invalid_quantity_precision`; 409 `invalid_document_state`, `idempotency_key_reused`, `concurrent_update` |
| `POST /inventory/transfers/:id/cancel` | `inventory.transfer` | — | 200 `TransferDetail` | 404; 409 `invalid_document_state` |

## Entradas

### Almacenes

| Campo | Regla |
| --- | --- |
| `code` | obligatorio al crear; `trim` + minúsculas; `^[a-z0-9_-]{1,16}$`; único en la organización; no editable |
| `name` | 1–60 tras `trim`; editable también en un almacén inactivo |
| `branchId` | UUID de una sucursal activa de la organización; no editable |
| `isDefault` | al crear, opcional; en `PATCH`, solo `true` (`false` → 400 "Para cambiar el predeterminado marca otro almacén") |

### Ajustes (`AdjustmentDto`)

`{ warehouseId, reason, notes?, items: [{ variantId, quantity?, direction?, countedQuantity?, unitCost? }] }`,
de 1 a 200 partidas, sin variantes repetidas (sin importar mayúsculas: 400 "Hay variantes repetidas en las
partidas"). `notes` 1–500 tras `trim` (vacío = `null`). Los campos de cada partida dependen del motivo:

| `reason` | Obligatorio | Prohibido |
| --- | --- | --- |
| `physical_count` | `countedQuantity` (≥ 0) | `quantity`, `direction` |
| `shrinkage`, `damage`, `expiry` | `quantity` | `direction`, `countedQuantity`, `unitCost` |
| `initial_stock` | `quantity`, `unitCost` | `direction`, `countedQuantity` |
| `correction` | `quantity`, `direction` (`inbound`/`outbound`) | `countedQuantity`; `unitCost` en salida |

Un incumplimiento da 400 `validation_failed` con el número de partida ("Partida 3: el motivo merma no admite
unitCost").

### Transferencias

- `TransferDto`: `{ sourceWarehouseId, destinationWarehouseId, notes?, items: [{ variantId, quantity }] }`, de 1
  a 200 partidas sin variantes repetidas. Origen y destino distintos (comparados sin mayúsculas; si no, 400
  `invalid_transfer_warehouses`) y activos.
- `ReceiveTransferDto`: `{ items: [{ itemId, receivedQuantity }] }` con **todas** las partidas una vez y
  `0 ≤ recibida ≤ enviada`; si no, 400 `validation_failed` ("Falta la cantidad recibida de la partida 3", "La
  partida … no es de esta transferencia").

### Consultas

| Query | Campos |
| --- | --- |
| Existencias | `warehouseId?` (de otra organización → lista vacía), `search?` (1–60), `belowMinimum?`, `nonZero?`, `negative?` (`true`: solo existencia menor que 0), `costPending?` (`true`: solo saldos con ventas pendientes de costo) |
| Buscador de variantes | `search?`, `includeInactive?` (`false`: solo variantes y productos activos) |
| Kardex | `from?`, `to?`, `types?` (separados por comas, de los tipos de movimiento), `order?` (`asc` por defecto o `desc`) |
| Ajustes | `warehouseId?`, `status?` (`draft`/`applied`/`cancelled`), `reason?`, `from?`, `to?` (sobre `createdAt`) |
| Transferencias | `sourceWarehouseId?`, `destinationWarehouseId?`, `warehouseId?` (origen o destino), `status?` (`draft`/`sent`/`received`/`cancelled`), `from?`, `to?` |

`search` tiene la semántica de `GET /products`: nombre del producto sin acentos ni mayúsculas (contiene), SKU o
código de barras (prefijo, sin mayúsculas). `%` y `_` se buscan como texto. Orden de existencias:
producto, variante, código del almacén; del buscador: producto y variante. Bajo mínimo = mínimo no nulo y
`existencia − reservado < mínimo` (estricto). El buscador devuelve también las variantes sin fila de saldo en el
almacén, con existencia 0. El kardex se ordena por `sequence` (estable para paginar). Renglones, `total` y
`balance` salen de una sola instantánea (`REPEATABLE READ`): sin filtros, el `onHandAfter` del renglón más
reciente coincide con `balance.onHand` aunque otra operación escriba al mismo tiempo.

## Tipos de respuesta

Claves con † solo con `inventory.read_costs`.

```ts
type Quantity = string; type Cost = string; type Amount = string;

interface WarehouseInfo {
  id: string; code: string; name: string; branch: { id: string; code: string; name: string };
  isDefault: boolean; isActive: boolean; createdAt: string; updatedAt: string;
}
interface WarehouseRef { id: string; code: string; name: string; isActive: boolean }
interface StockUnit { symbol: string; precision: number }
interface VariantRef { id: string; name: string; sku: string; isActive: boolean }
interface ProductRef { id: string; name: string; isActive: boolean }
interface ActorRef { id: string; username: string }

interface StockEntry {
  warehouse: WarehouseRef; onHand: Quantity; reserved: Quantity; available: Quantity;
  minimum: Quantity | null; belowMinimum: boolean;
  isNegative: boolean;                 // onHand < 0 (ventas del POS con allow_negative_stock)
  updatedAt: string | null;            // null si no hay fila de saldo
  averageCost?: Cost | null;           // †
  stockValue?: Amount;                 // † ("0.00" sin promedio)
  // Vendido sin costo que ninguna entrada ha costeado ("0" si no hay). Solo en
  // StockRow y en el balance del kardex.
  costPendingQuantity?: Quantity;
}
interface StockRow extends StockEntry { inventoryId: string; variant: VariantRef; product: ProductRef; unit: StockUnit }
interface StockPage { items: StockRow[]; total: number; page: number; pageSize: number }
/** Una entrada por almacén activo (en cero si no hay fila), por code. */
interface VariantStock { variant: VariantRef; product: ProductRef; unit: StockUnit; warehouses: StockEntry[] }
interface ProductStock { product: ProductRef; unit: StockUnit; variants: { variant: VariantRef; warehouses: StockEntry[] }[] }

interface VariantOption {
  variant: VariantRef; product: ProductRef; unit: StockUnit; primaryBarcode: string | null;
  onHand: Quantity; reserved: Quantity; available: Quantity; averageCost?: Cost | null; // †
}
interface VariantOptionPage { items: VariantOption[]; total: number; page: number; pageSize: number }

type MovementType = 'initial_stock' | 'adjustment_in' | 'adjustment_out' | 'transfer_out' | 'transfer_in'
  | 'sale' | 'sale_cancellation' | 'sale_return' | 'purchase_receipt' | 'supplier_return';
// `sale` y `sale_cancellation` traen la venta como documento (folio MATRIZ-000123).
interface DocumentRef { type: 'adjustment' | 'transfer' | 'sale'; id: string; folio: string }
interface KardexEntry {
  id: string; sequence: number; createdAt: string; type: MovementType; direction: 'inbound' | 'outbound';
  quantity: Quantity;                  // con signo: "-2"
  onHandAfter: Quantity; document: DocumentRef | null; actor: ActorRef | null;
  unitCost?: Cost | null; averageCostAfter?: Cost | null; // †
  // Salida de venta sin costo: lo que falta costear ("0" si ya no o si la venta
  // se canceló); null en los demás renglones.
  costPendingQuantity: Quantity | null;
  costResolution?: CostResolution | null; // † solo en la salida de venta sin costo
  resolves?: CostLink[];               // † solo en entradas: las ventas que costeó ([] si ninguna)
}
/** El movimiento del otro lado de un tramo de resolución. */
interface CostLink {
  movementId: string; sequence: number; type: MovementType; document: DocumentRef | null;
  quantity: Quantity; unitCost: Cost; amount: Amount; // amount = round(quantity × unitCost, 2)
}
interface CostResolution {
  status: 'pending' | 'partial' | 'resolved' | 'cancelled';
  resolvedQuantity: Quantity; pendingQuantity: Quantity;
  unitCost: Cost | null;               // costo resuelto (Σ q·c / Σ q, 4 decimales) solo con status resolved
  sources: CostLink[];                 // entradas que la costearon, por sequence
}
interface KardexPage {
  variant: VariantRef; product: ProductRef; unit: StockUnit; balance: StockEntry;
  items: KardexEntry[]; total: number; page: number; pageSize: number;
}

interface AdjustmentItemView {
  id: string; line: number; variant: VariantRef; product: ProductRef; unit: StockUnit;
  direction: 'inbound' | 'outbound' | null; quantity: Quantity | null;
  countedQuantity: Quantity | null; expectedQuantity: Quantity | null; difference: Quantity | null;
  currentOnHand: Quantity | null;      // solo en draft
  onHandAfter: Quantity | null;        // si se aplicó con movimiento
  unitCost?: Cost | null; appliedUnitCost?: Cost | null; // †
}
interface AdjustmentSummary {
  id: string; folio: string; warehouse: WarehouseRef; reason: string; status: 'draft' | 'applied' | 'cancelled';
  itemCount: number; createdBy: ActorRef | null; createdAt: string; appliedAt: string | null;
}
interface AdjustmentDetail extends AdjustmentSummary {
  notes: string | null; appliedBy: ActorRef | null; cancelledBy: ActorRef | null; cancelledAt: string | null;
  updatedAt: string; items: AdjustmentItemView[];
}

interface TransferItemView {
  id: string; line: number; variant: VariantRef; product: ProductRef; unit: StockUnit;
  quantity: Quantity; receivedQuantity: Quantity | null; shortageQuantity: Quantity | null;
  sentUnitCost?: Cost | null; shortageValue?: Amount | null; // †
}
interface TransferSummary {
  id: string; folio: string; source: WarehouseRef; destination: WarehouseRef;
  status: 'draft' | 'sent' | 'received' | 'cancelled'; itemCount: number;
  createdBy: ActorRef | null; createdAt: string; sentAt: string | null; receivedAt: string | null;
}
interface TransferDetail extends TransferSummary {
  notes: string | null; sentBy: ActorRef | null; receivedBy: ActorRef | null;
  cancelledBy: ActorRef | null; cancelledAt: string | null; updatedAt: string; items: TransferItemView[];
  shortageValueTotal?: Amount | null;  // † (null antes de recibir)
}
// AdjustmentPage y TransferPage: { items: Summary[]; total; page; pageSize }

interface MovementView {
  id: string; variantId: string; warehouseId: string; sequence: number; type: MovementType;
  quantity: Quantity; onHandAfter: Quantity; line: number | null;
  unitCost?: Cost | null; averageCostAfter?: Cost | null; // †
}
interface BalanceView { variantId: string; warehouseId: string; onHand: Quantity; averageCost?: Cost | null /* † */ }
interface OperationResult<T> { document: T; movements: MovementView[]; balances: BalanceView[] }
```

`OperationResult`: `movements` son los movimientos de la operación ordenados por partida y `balances` tiene **un
elemento por movimiento**, en el mismo orden, con el saldo y el promedio que dejó. Las partidas sin movimiento
(conteo sin diferencia, recepción en 0) no aparecen; un conteo sin diferencias responde `movements: []` y
`balances: []`. Ningún tipo incluye `organizationId`, `lastMovementSeq`, `requestHash` ni `tracksLots`.

## Idempotencia

- `POST /inventory/adjustments/:id/apply`, `POST /inventory/transfers/:id/send` y
  `POST /inventory/transfers/:id/receive` exigen la cabecera `Idempotency-Key` con un UUID (v4 o v7). Sin ella o
  con otro valor: 400 `validation_failed` ("Idempotency-Key es obligatoria y debe ser un UUID").
- **Cuándo generar una clave.** Una por confirmación del usuario. Si la petición falla por red o expira, el
  reintento usa **la misma** clave; una confirmación nueva (por ejemplo, después de corregir el borrador) usa una
  nueva.
- **Repetición.** La misma clave sobre el mismo documento y la misma operación (en la recepción, también las
  mismas cantidades: `"3"` y `"3.000"` cuentan igual) responde 200 con el mismo `movements` y `balances`, el
  documento en su estado actual y la cabecera `Idempotent-Replayed: true`. No crea movimientos ni auditoría. La
  primera respuesta no lleva la cabecera y el cuerpo nunca lleva `replayed`. El id del documento y los `itemId`
  se comparan sin mayúsculas.
- **409.** La misma clave en otro documento, otra operación u otras cantidades (`"1.2504"` frente a `"1.250"`):
  `idempotency_key_reused`. Una clave nueva sobre un documento ya aplicado, enviado o recibido:
  `invalid_document_state`. Dos peticiones con la misma clave en paralelo: la segunda espera a la primera y
  responde como repetición.
- La clave se guarda en la misma transacción que los movimientos: si la operación falla (409/400/500), no queda
  guardada y se puede reintentar con ella.
- Las claves no caducan en esta fase y son por organización.

CORS permite la cabecera `Idempotency-Key` y expone `Idempotent-Replayed`.

## Catálogo de `errorCode`

Los errores de una partida llevan `{ statusCode, error, message, errorCode, line, sku, available? }`, con `line`
= número de partida y `available` como texto con la precisión de la unidad. El del mínimo lleva `sku` sin `line`.

| `errorCode` | HTTP | Mensaje |
| --- | --- | --- |
| `warehouse_not_found` | 404 | El almacén no existe |
| `adjustment_not_found` | 404 | El ajuste no existe |
| `transfer_not_found` | 404 | La transferencia no existe |
| `variant_not_found` / `product_not_found` | 404 | La variante no existe / El producto no existe |
| `invalid_branch` | 400 | La sucursal no existe o está inactiva |
| `invalid_warehouse` | 400 en cuerpos / 409 al aplicar, enviar o fijar un mínimo | El almacén no existe o está inactivo |
| `invalid_warehouse` (predeterminado) | 409 | No se puede marcar como predeterminado un almacén inactivo; reactívalo primero |
| `invalid_transfer_warehouses` | 400 | El almacén de origen y el de destino deben ser distintos |
| `invalid_variant` | 400 | La partida {n}: la variante no existe (`line`) |
| `invalid_quantity_precision` | 400 | Partida {n} ({sku}): la unidad {símbolo} admite hasta {p} decimales (`line`, `sku`) |
| `invalid_quantity_precision` (mínimo) | 400 | {sku}: la unidad {símbolo} admite hasta {p} decimales (`sku`) |
| `insufficient_stock` | 409 | Partida {n} ({sku}): no hay existencia suficiente; disponible {x} (`line`, `sku`, `available`) |
| `unit_cost_required` | 409 | Partida {n} ({sku}): captura el costo unitario; la variante no tiene costo promedio en este almacén |
| `initial_stock_exists` | 409 | Partida {n} ({sku}): la variante ya tiene movimientos en este almacén; usa un ajuste de corrección |
| `invalid_document_state` | 409 | El documento está {en borrador\|aplicado\|enviado\|recibido\|cancelado} y no admite esta operación |
| `idempotency_key_reused` | 409 | Esa clave de idempotencia ya se usó en otra operación |
| `warehouse_code_taken` | 409 | Ya existe un almacén con ese código |
| `warehouse_is_default` | 409 | No se puede desactivar el almacén predeterminado; marca otro primero |
| `warehouse_has_stock` | 409 | El almacén tiene existencias o reservas; déjalas en cero antes de desactivarlo |
| `warehouse_has_open_transfers` | 409 | El almacén tiene transferencias enviadas sin recibir |
| `warehouse_in_use` | 409 | Una caja activa usa este almacén; cámbiale el almacén o desactívala primero |
| `concurrent_update` | 409 | Otra operación modificó las existencias al mismo tiempo; vuelve a intentarlo |
| `unit_change_blocked` | 409 | No se puede cambiar la unidad: el producto ya tiene movimientos de inventario (`PATCH /products/:id`) |
| `unit_in_use` | 409 | No se puede reducir la precisión: hay productos con esta unidad que ya tienen movimientos de inventario (`PATCH /units/:id`) |

Un `concurrent_update` (interbloqueo o transacción expirada) no guarda nada: se puede reintentar con la misma
`Idempotency-Key`.

## Ejemplos con curl (`demo-b`)

Preparación: `npm run db:seed:qa` (usuarios QA y existencias de ejemplo de `demo-b`). Los PIN están en
`QA_*_PIN` de `.env`; no los pegues en la terminal ni en reportes.

```bash
API=http://localhost:3000/api/v1
TOKEN=$(curl -s $API/auth/login -H 'Content-Type: application/json' \
  -d "{\"organizationCode\":\"demo-b\",\"username\":\"qa-admin\",\"pin\":\"$QA_ADMIN_PIN\"}" | jq -r .accessToken)
AUTH="Authorization: Bearer $TOKEN"

# Almacenes y alta de uno nuevo en la sucursal matriz
curl -s "$API/warehouses" -H "$AUTH" | jq '.[] | {id, code, isDefault}'
BRANCH=$(curl -s "$API/branches" -H "$AUTH" | jq -r '.[] | select(.code=="matriz") | .id')
curl -s "$API/warehouses" -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"code\":\"qa-tr\",\"name\":\"Tránsito QA\",\"branchId\":\"$BRANCH\"}"

PRINCIPAL=$(curl -s "$API/warehouses" -H "$AUTH" | jq -r '.[] | select(.code=="principal") | .id')
QA_TR=$(curl -s "$API/warehouses" -H "$AUTH" | jq -r '.[] | select(.code=="qa-tr") | .id')
VARIANT=$(curl -s "$API/inventory/warehouses/$PRINCIPAL/variants?search=DEMOB-SEM-1K" -H "$AUTH" | jq -r '.items[0].variant.id')

# Ajuste de corrección (entrada de 2) y aplicación con clave
ADJ=$(curl -s "$API/inventory/adjustments" -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"warehouseId\":\"$PRINCIPAL\",\"reason\":\"correction\",\"items\":[{\"variantId\":\"$VARIANT\",\"quantity\":\"2\",\"direction\":\"inbound\"}]}" | jq -r .id)
KEY=$(uuidgen)
curl -s -X POST "$API/inventory/adjustments/$ADJ/apply" -H "$AUTH" -H "Idempotency-Key: $KEY" | jq '.balances'
# Reintento con la misma clave: mismo cuerpo y la cabecera Idempotent-Replayed: true
curl -si -X POST "$API/inventory/adjustments/$ADJ/apply" -H "$AUTH" -H "Idempotency-Key: $KEY" | grep -i idempotent-replayed

# Transferencia de 3 a qa-tr, envío y recepción de 2 (faltante 1)
TR=$(curl -s "$API/inventory/transfers" -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"sourceWarehouseId\":\"$PRINCIPAL\",\"destinationWarehouseId\":\"$QA_TR\",\"items\":[{\"variantId\":\"$VARIANT\",\"quantity\":\"3\"}]}")
TR_ID=$(echo "$TR" | jq -r .id); ITEM=$(echo "$TR" | jq -r '.items[0].id')
curl -s -X POST "$API/inventory/transfers/$TR_ID/send" -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" | jq '.document.status'
curl -s -X POST "$API/inventory/transfers/$TR_ID/receive" -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d "{\"items\":[{\"itemId\":\"$ITEM\",\"receivedQuantity\":\"2\"}]}" \
  | jq '.document | {status, shortageValueTotal, items: [.items[] | {quantity, receivedQuantity, shortageQuantity}]}'

# Kardex de la variante en principal, del más reciente al más antiguo
curl -s "$API/inventory/variants/$VARIANT/warehouses/$PRINCIPAL/kardex?order=desc&pageSize=5" -H "$AUTH" \
  | jq '{balance: .balance.onHand, items: [.items[] | {sequence, type, quantity, onHandAfter, document}]}'
```
