# Compras y proveedores

Contrato de los endpoints de proveedores, órdenes de compra, recepciones y recepción directa. Prefijo de todas las
rutas: `/api/v1`. Swagger los muestra con la etiqueta `purchases` en `http://localhost:3000/api/docs`.

Las reglas de negocio están en [`../04-business-rules/compras.md`](../04-business-rules/compras.md) y los permisos en
[`../04-business-rules/roles-y-permisos.md`](../04-business-rules/roles-y-permisos.md). El diseño interno
(transacción de la recepción, bloqueos, idempotencia y conciliación) está en
[`../02-architecture/compras.md`](../02-architecture/compras.md).

## Reglas generales

- Todas las rutas piden `Authorization: Bearer <accessToken>`. Sin token → 401; sin alguno de los permisos de la
  ruta → 403 `permission_denied` (las rutas con dos permisos exigen los dos).
- La organización sale del token. Un id de otra organización en la ruta responde 404 (`supplier_not_found`,
  `purchase_order_not_found`), igual que uno inexistente; en un cuerpo responde 400 (`invalid_supplier`,
  `invalid_warehouse`, `invalid_variant`, `invalid_purchase_item`).
- Los ids de la ruta son UUID (si no, 400 `validation_failed`); se aceptan en mayúsculas o minúsculas.
- Campos no declarados → 400 `validation_failed` (`message` es una lista). Los textos se recortan; un opcional
  vacío queda `null`.
- Cantidades, costos e importes viajan como **texto**, con las mismas reglas que el inventario
  ([`inventario.md`](inventario.md#cantidades-costos-e-importes)): cantidades con la precisión de la unidad, costos
  con 4 decimales (`"310.0000"`), importes con 2 (`"1438.40"`). Un costo de compra debe ser mayor que 0. Las fechas
  de día van como `YYYY-MM-DD` y las fechas con hora en ISO 8601.

### Costos ocultos

Las claves marcadas con † solo aparecen con `inventory.read_costs`; sin él **se omiten** (no van en `null`):
`total` del listado, `unitCost`, `discount`, `grossAmount`, `discountAmount`, `netAmount`, `taxAmount`,
`totalAmount`, `inventoryUnitCost` de las partidas, `totals` de la orden y de cada recepción, y las claves de costo
de `movements` y `balances` (como en el inventario). Aplica también a una repetición idempotente.

Las rutas que **capturan** costos exigen `inventory.read_costs` en la ruta: crear y editar un borrador, autorizar y
la recepción directa. Recibir una orden autorizada no lo exige (recepción a ciegas): el cuerpo de la recepción no
tiene campos de costo, y mandar `unitCost` en una partida responde 400 `validation_failed` sin guardar nada.

## Endpoints

| Método y ruta | Permisos (todos) | `Idempotency-Key` | Respuesta |
| --- | --- | :-: | --- |
| `GET /suppliers` | `suppliers.read` | | 200 `SupplierPage` |
| `GET /suppliers/:id` | `suppliers.read` | | 200 `SupplierDetail` |
| `POST /suppliers` | `suppliers.manage` | | 201 `SupplierDetail` |
| `PUT /suppliers/:id` | `suppliers.manage` | | 200 `SupplierDetail` |
| `POST /suppliers/:id/deactivate` | `suppliers.manage` | | 200 `SupplierDetail` (idempotente) |
| `POST /suppliers/:id/reactivate` | `suppliers.manage` | | 200 `SupplierDetail` (idempotente) |
| `GET /purchase-orders` | `purchases.read` | | 200 `PurchaseOrderPage` |
| `GET /purchase-orders/:id` | `purchases.read` | | 200 `PurchaseOrderDetail` |
| `POST /purchase-orders` | `purchases.create`, `inventory.read_costs` | | 201 `PurchaseOrderDetail` (borrador) |
| `PUT /purchase-orders/:id` | `purchases.create`, `inventory.read_costs` | | 200 `PurchaseOrderDetail` |
| `POST /purchase-orders/:id/authorize` | `purchases.approve`, `inventory.read_costs` | ✔ | 200 `PurchaseOrderDetail` |
| `POST /purchase-orders/:id/close` | `purchases.cancel` | ✔ | 200 `PurchaseOrderDetail` |
| `POST /purchase-orders/:id/cancel` | `purchases.cancel` | ✔ | 200 `PurchaseOrderDetail` |
| `POST /purchase-orders/:id/receipts` | `purchases.receive` | ✔ | 200 `ReceiptOperationResult` |
| `POST /purchase-orders/direct` | `purchases.receive_direct`, `inventory.read_costs` | ✔ | 201 `ReceiptOperationResult` |

El formulario de la orden busca variantes con `GET /inventory/warehouses/:id/variants` (necesita `inventory.read`),
que ahora devuelve también `taxProfile` de cada variante.

## Entradas

### Proveedor (`POST /suppliers`, `PUT /suppliers/:id`)

| Campo | Regla |
| --- | --- |
| `legalName` | obligatorio, 1–150 |
| `tradeName` | opcional, ≤ 100 |
| `rfc` | opcional; se recorta y pasa a mayúsculas. Patrón de persona moral (12) o física (13) con fecha `AAMMDD` real → si no, 400 `invalid_rfc`. Repetido en la organización → 409 `supplier_rfc_taken` |
| `phone` | opcional, `^[0-9 +()-]{1,20}$` |
| `email` | opcional, correo válido, ≤ 254 |
| `address` | opcional, ≤ 300 |
| `creditDays` | opcional, entero 0–365 (0 si se omite o es `null`) |
| `notes` | opcional, ≤ 1000 |
| `contacts` | 0–10 de `{ name (1–100), jobTitle? (≤ 60), phone?, email? }`, en el orden de captura |

`PUT` reemplaza todo (no es un parche): un opcional omitido queda `null`, `creditDays` omitido queda 0 y `contacts`
omitido o `[]` deja al proveedor sin contactos. `isActive` no se manda (400): solo cambia con `deactivate` y
`reactivate`, que responden 200 sin cambios si ya estaba así.

### Borrador (`POST /purchase-orders`, `PUT /purchase-orders/:id`)

```json
{
  "supplierId": "…", "warehouseId": "…", "notes": "Entrega en andén 2", "expectedDate": "2027-01-10",
  "items": [
    { "variantId": "…", "quantity": "4", "unitCost": "310.0000", "taxProfile": "IVA_16",
      "discount": { "type": "percent", "value": "10" } }
  ]
}
```

- `items`: 1–200, sin variantes repetidas (400 "Hay variantes repetidas en las partidas"). La partida `n` es la
  posición en el arreglo.
- `quantity`: cantidad > 0 con la precisión de la unidad (400 `invalid_quantity_precision` con `line`).
- `unitCost`: costo sin IVA, > 0, hasta 4 decimales y 9999999.9999 (con 5 decimales → 400 `validation_failed`).
- `taxProfile`: opcional (`IVA_16`, `IVA_8`, `IVA_0`, `EXENTO`); si se omite, el del producto.
- `discount`: opcional, `{ type: 'percent' | 'amount', value }` con 2 decimales, > 0 y ≤ 100 si es porcentaje. Un
  monto mayor que el subtotal de la partida → 400 `invalid_discount` con `line`.
- `expectedDate`: opcional, `YYYY-MM-DD` real.
- Proveedor inactivo o ajeno → 400 `invalid_supplier`; almacén inactivo o ajeno → 400 `invalid_warehouse`;
  variante o producto inactivo → 400 `invalid_variant` con `line`. Al editar, el almacén debe ser de la sucursal de
  la orden (400 `invalid_warehouse` "El almacén destino debe ser de la misma sucursal de la orden").
- Total ≤ 0.00 → 400 `invalid_purchase_total`; un subtotal, total de partida o total > 9999999.99 → 400
  `purchase_amount_out_of_range`.
- El servidor calcula todos los importes; el cuerpo no los lleva. Crear asigna el folio `OC-<SUCURSAL>-000001` y
  la versión 1; editar reemplaza las partidas y suma 1 a `version` (solo en `draft`).

### Comandos

- **Autorizar** `{ "version": 3 }`: la versión que el autorizador revisó. Si cambió → 409 `purchase_order_changed`.
- **Cerrar** y **cancelar** `{ "reason": "…" }` (1–200, obligatorio).
- **Recibir** (`POST /purchase-orders/:id/receipts`):

  ```json
  {
    "items": [{ "itemId": "…", "quantity": "2" }],
    "invoiceFolio": "F-100", "invoiceDate": "2026-12-20", "paymentTerms": "credit", "creditDays": 30
  }
  ```

  `items`: 1–200, `itemId` de las partidas de la orden (si no, 400 `invalid_purchase_item`), cantidad ≥ 0 (las de 0
  no se guardan; todas en 0 → 400 "Captura al menos una cantidad recibida"). Más de lo pendiente → 409
  `receipt_exceeds_pending` con `line`, `sku` y `pending`. `invoiceFolio` 1–40 sin caracteres de control;
  `invoiceDate` no posterior a hoy. `paymentTerms` `cash | credit`; `creditDays` (1–365) **solo** con
  `paymentTerms: 'credit'` (si no, 400). Sin `paymentTerms`: crédito con los días del proveedor si tiene, si no
  contado. `credit` sin `creditDays` toma los del proveedor (0 → 400 "Captura los días de crédito").
- **Recepción directa** (`POST /purchase-orders/direct`): los campos del borrador (sin `expectedDate`) más
  `invoiceFolio`, `invoiceDate`, `paymentTerms` y `creditDays` con las reglas de la recepción. Cada partida se
  recibe completa.

### Listados

`GET /suppliers`: `search` (≤ 100; sin acentos ni mayúsculas, sobre razón social, nombre comercial y RFC),
`status` (`active` por defecto, `inactive`, `all`), `page`, `pageSize`. Orden por razón social.

`GET /purchase-orders`: `status` (lista separada por comas), `supplierId`, `warehouseId`, `from`/`to` (instantes ISO
8601 con zona, sobre la fecha de creación), `folio` (prefijo, sin distinguir mayúsculas), `origin` (`normal` |
`direct`), `dueStatus` (`overdue` | `due_soon`), `asOf` (`YYYY-MM-DD`, por defecto hoy en Ciudad de México) y `days`
(1–90, solo con `due_soon`, 7 si se omite), `page`, `pageSize`. `asOf` o `days` sin `dueStatus`, o `days` con
`overdue`, → 400 `validation_failed`. **Vencida**: alguna recepción a crédito con `dueDate < asOf`; **por vencer**:
`asOf ≤ dueDate ≤ asOf + days`. Orden del más reciente al más antiguo.

## Tipos de respuesta

```ts
SupplierSummary { id, legalName, tradeName, rfc, phone, email, creditDays, isActive, contactCount, updatedAt }
SupplierDetail extends SupplierSummary { address, notes, contacts: { id, name, jobTitle, phone, email }[], createdAt, deactivatedAt }
SupplierPage { items: SupplierSummary[], total, page, pageSize }

PurchaseOrderSummary {
  id, folio, status, origin, createdAt, authorizedAt, receivedAt, itemCount,
  supplier: { id, legalName, tradeName }, warehouse: { id, code, name }, branch: { id, code, name },
  earliestDueDate,                 // vencimiento más próximo de sus recepciones a crédito, o null
  total†
}
PurchaseOrderDetail extends PurchaseOrderSummary {
  version, notes, expectedDate, updatedAt,
  supplier: { id, legalName, tradeName, rfc, phone, email, creditDays, isActive, contacts },   // datos vigentes
  createdBy, authorizedBy, closedBy, cancelledBy, closedAt, closeReason, cancelledAt, cancelReason,
  header,                          // datos del ticket de la sucursal (nombre comercial, dirección, teléfono)
  items: {
    id, line, variantId, productId, sku, productName, variantName, unit: { code, symbol, precision },
    isActive,                      // variante y producto activos hoy
    quantity, receivedQuantity, pendingQuantity, notReceivedQuantity, taxProfile, taxRate,
    unitCost†, discount†, grossAmount†, discountAmount†, netAmount†, taxAmount†, totalAmount†, inventoryUnitCost†
  }[],
  totals†: { subtotal, discountTotal, taxTotal, total, taxDetails: { taxProfile, taxRate, base, tax }[] },
  history: { fromStatus, status, at, actor, reason, receipt: { id, folio } | null }[],
  receipts: {
    id, folio, receivedOn, createdAt, createdBy, invoiceFolio, invoiceDate, paymentTerms, creditDays, dueDate,
    paymentStatus, items: { itemId, line, quantity, unitCost†, grossAmount†, …, totalAmount† }[], totals†
  }[]
}
PurchaseOrderPage { items: PurchaseOrderSummary[], total, page, pageSize }   // total = número de órdenes
ReceiptOperationResult { document: PurchaseOrderDetail, receiptId, receiptFolio, movements, balances }
```

- `pendingQuantity` = pedida − recibida − no recibida (0 en una orden cerrada).
- `taxDetails` sigue el orden `IVA_16`, `IVA_8`, `IVA_0`, `EXENTO`, solo con los perfiles presentes.
- `history` va en orden de inserción. Crear da `null → draft`; editar no agrega evento; cada recepción agrega uno
  con su `receipt`, aunque el estado no cambie (`partially_received → partially_received`). La directa tiene un solo
  evento, `null → received`.
- `movements` y `balances` tienen el formato de `OperationResult` del inventario. En el kardex, un movimiento
  `purchase_receipt` lleva `document: { type: 'purchase_receipt', id, folio, purchaseOrder: { id, folio } }`.
- `paymentStatus` es siempre `pending` (lo usará cuentas por pagar).

## Idempotencia

Los comandos con `Idempotency-Key` (UUID; sin cabecera o con otro formato → 400 `validation_failed`) guardan la
clave en la misma transacción que el comando, en la tabla de claves del inventario: una clave usada en un ajuste y
luego en una compra es una clave reutilizada.

- La repetición (misma clave, mismo cuerpo y mismo usuario) responde **con el mismo código que la primera llamada**:
  200 en autorizar, cerrar, cancelar y recibir; 201 en la directa (como `POST /sales`). Siempre lleva
  `Idempotent-Replayed: true`; la primera respuesta no lleva la cabecera.
- La repetición no crea recepciones, movimientos, folios ni auditorías. `receiptId`, `receiptFolio`, `movements` y
  `balances` son los de la operación original; `document` es el detalle **vigente** de la orden.
- La repetición se resuelve antes de mirar el estado: si la orden ya se recibió completa, la misma clave sigue
  respondiendo como repetición; otra clave con el mismo cuerpo → 409 `invalid_document_state`.
- Misma clave con otro cuerpo, otro usuario u otra orden → 409 `idempotency_key_reused`.
- Un 409 `concurrent_update` no guarda nada: se reintenta con la **misma** clave.

## Catálogo de `errorCode`

| errorCode | HTTP | Mensaje |
| --- | --- | --- |
| `supplier_not_found` | 404 | El proveedor no existe |
| `purchase_order_not_found` | 404 | La orden de compra no existe |
| `invalid_rfc` | 400 | El problema del RFC (patrón o fecha) |
| `supplier_rfc_taken` | 409 | Ya existe un proveedor con ese RFC |
| `invalid_supplier` | 400 en cuerpos / 409 al autorizar | El proveedor no existe o está inactivo |
| `invalid_warehouse` | 400 / 409 | El almacén no existe o está inactivo; al editar, "El almacén destino debe ser de la misma sucursal de la orden" |
| `invalid_variant` | 400 en cuerpos / 409 al autorizar | Partida {n} ({sku}): la variante o su producto está inactivo (`line`) |
| `invalid_quantity_precision` | 400 | Partida {n} ({sku}): la unidad {símbolo} admite hasta {p} decimales (`line`, `sku`) |
| `invalid_purchase_item` | 400 | La partida {id} no es de esta orden de compra |
| `invalid_discount` | 400 | El descuento de la partida {n} debe ser mayor que 0 y no puede superar su importe (o, en porcentaje, mayor que 0 % y a lo sumo 100 %) (`line`) |
| `invalid_purchase_total` | 400 | El total de la orden de compra debe ser mayor que cero |
| `purchase_amount_out_of_range` | 400 | El importe de la partida {n} supera el máximo permitido (`line`) / El total de la orden de compra supera el máximo permitido (9,999,999.99) |
| `purchase_order_changed` | 409 | La orden cambió; revísala antes de autorizar |
| `receipt_exceeds_pending` | 409 | Partida {n} ({sku}): se reciben {x} y quedan pendientes {y} (`line`, `sku`, `pending`) |
| `duplicate_supplier_invoice` | 409 | Esa factura de ese proveedor ya está registrada en la recepción {folio} (`receiptFolio`; sin folio si chocaron dos al mismo tiempo) |
| `invalid_document_state` | 409 | La orden de compra está {en borrador\|autorizada\|parcialmente recibida\|recibida\|cerrada\|cancelada} y no admite esta operación |
| `warehouse_has_open_purchase_orders` | 409 | El almacén tiene órdenes de compra autorizadas sin recibir completas (`POST /warehouses/:id/deactivate`) |
| `idempotency_key_reused` | 409 | Esa clave de idempotencia ya se usó en otra operación |
| `concurrent_update` | 409 | Otra operación modificó las existencias al mismo tiempo; vuelve a intentarlo |
| `validation_failed` | 400 | Forma del cuerpo o de la query (lista de mensajes) |
| `permission_denied` | 403 | Falta un permiso de la ruta |

## Ejemplos con curl (`demo-b`)

Preparación: `npm run db:seed:qa` (usuarios QA, existencias, el proveedor "Mayorista del Norte" y la orden de ejemplo
`OC-MATRIZ-000001`, recibida 2 de 4). Los PIN están en `QA_*_PIN` de `.env`; no los pegues en la terminal ni en
reportes.

```bash
API=http://localhost:3000/api/v1
login() { curl -s $API/auth/login -H 'Content-Type: application/json' \
  -d "{\"organizationCode\":\"demo-b\",\"username\":\"$1\",\"pin\":\"$2\"}" | jq -r .accessToken; }
GER="Authorization: Bearer $(login qa-gerente "$QA_GERENTE_PIN")"
ALM="Authorization: Bearer $(login qa-almacen "$QA_WAREHOUSE_PIN")"
JSON='Content-Type: application/json'

# Proveedor nuevo (qa-gerente tiene suppliers.manage)
SUP=$(curl -s "$API/suppliers" -H "$GER" -H "$JSON" \
  -d '{"legalName":"Pinturas del Bajío, S.A. de C.V.","rfc":"PBA030303EF3","creditDays":15,
       "contacts":[{"name":"Ana Ruiz","jobTitle":"Ventas","phone":"4421234567"}]}' | jq -r .id)

# Borrador con qa-almacen: 3 DEMOB-PIN-HU a 50.0000 en principal
PRINCIPAL=$(curl -s "$API/warehouses" -H "$GER" | jq -r '.[] | select(.code=="principal") | .id')
VARIANT=$(curl -s "$API/inventory/warehouses/$PRINCIPAL/variants?search=DEMOB-PIN-HU" -H "$ALM" | jq -r '.items[0].variant.id')
PO=$(curl -s "$API/purchase-orders" -H "$ALM" -H "$JSON" \
  -d "{\"supplierId\":\"$SUP\",\"warehouseId\":\"$PRINCIPAL\",\"items\":[{\"variantId\":\"$VARIANT\",\"quantity\":\"3\",\"unitCost\":\"50.0000\"}]}")
PO_ID=$(echo "$PO" | jq -r .id); VERSION=$(echo "$PO" | jq -r .version); ITEM=$(echo "$PO" | jq -r '.items[0].id')

# qa-gerente autoriza la versión que revisó
curl -s -X POST "$API/purchase-orders/$PO_ID/authorize" -H "$GER" -H "$JSON" -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"version\":$VERSION}" | jq '{folio, status}'

# qa-almacen recibe 2 de 3 con factura, y repite con la misma clave (200 + Idempotent-Replayed: true)
KEY=$(uuidgen)
BODY="{\"items\":[{\"itemId\":\"$ITEM\",\"quantity\":\"2\"}],\"invoiceFolio\":\"F-$(date +%s)\"}"
curl -s -X POST "$API/purchase-orders/$PO_ID/receipts" -H "$ALM" -H "$JSON" -H "Idempotency-Key: $KEY" -d "$BODY" \
  | jq '{receiptFolio, status: .document.status, balances}'
curl -si -X POST "$API/purchase-orders/$PO_ID/receipts" -H "$ALM" -H "$JSON" -H "Idempotency-Key: $KEY" -d "$BODY" \
  | grep -i -E '^HTTP|idempotent-replayed'

# qa-gerente cierra la orden con lo pendiente como no recibido
curl -s -X POST "$API/purchase-orders/$PO_ID/close" -H "$GER" -H "$JSON" -H "Idempotency-Key: $(uuidgen)" \
  -d '{"reason":"El proveedor no surtirá el resto"}' | jq '{status, items: [.items[] | {quantity, receivedQuantity, notReceivedQuantity}]}'

# Recepción directa de 1 DEMOB-MAN-01 a 50.0000 de contado (201)
MAN=$(curl -s "$API/inventory/warehouses/$PRINCIPAL/variants?search=DEMOB-MAN-01" -H "$ALM" | jq -r '.items[0].variant.id')
curl -s -X POST "$API/purchase-orders/direct" -H "$ALM" -H "$JSON" -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"supplierId\":\"$SUP\",\"warehouseId\":\"$PRINCIPAL\",\"paymentTerms\":\"cash\",\"items\":[{\"variantId\":\"$MAN\",\"quantity\":\"1\",\"unitCost\":\"50.0000\"}]}" \
  | jq '{folio: .document.folio, origin: .document.origin, receiptFolio, history: .document.history}'

# Órdenes con recepciones a crédito por vencer en 30 días
curl -s "$API/purchase-orders?dueStatus=due_soon&days=30" -H "$GER" | jq '.items[] | {folio, earliestDueDate}'
```

El RFC del ejemplo choca en la segunda corrida (409 `supplier_rfc_taken`): cambia el RFC o reutiliza el proveedor
con `GET /suppliers?search=Bajio`.
