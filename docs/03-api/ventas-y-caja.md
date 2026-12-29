# Ventas, pagos y caja

Contrato de los endpoints del punto de venta: POS (ajustes, formas de pago, búsqueda y cotización), ventas,
cancelación, transferencias por verificar, cajas, sesiones de caja, movimientos de efectivo, cortes y datos del
ticket. Todas las rutas empiezan con `/api/v1` y piden `Authorization: Bearer`.

Las reglas de negocio están en [`../04-business-rules/ventas.md`](../04-business-rules/ventas.md) y
[`../04-business-rules/caja.md`](../04-business-rules/caja.md); los permisos en
[`../04-business-rules/roles-y-permisos.md`](../04-business-rules/roles-y-permisos.md); el diseño interno en
[`../02-architecture/ventas-y-caja.md`](../02-architecture/ventas-y-caja.md).

## Reglas generales

- La organización sale del token. Ningún cuerpo ni query acepta `organizationId`, precios, tasas ni importes
  calculados: `forbidNonWhitelisted` responde 400.
- Importes como texto con 2 decimales (`"252.40"`), cantidades con la precisión de la unidad (`"5"` en `pza`,
  `"1.250"` en `kg`), porcentajes con 2 decimales (`"10.00"`), tasas con 2 decimales (`"0.16"`). En la entrada,
  importes con `^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$` y mayores que 0 (salvo fondo y contado, que admiten 0).
- Los listados paginados usan `page` (≥ 1) y `pageSize` (1 a 100, 20 por defecto) y responden
  `{ items, page, pageSize, total }`. `from`/`to` son instantes ISO con zona, inclusivos (`from > to` → 400). Las
  banderas admiten `true` o `false` (otro valor → 400). Un id de filtro de otra organización no da error: no
  devuelve filas.
- Un id de otra organización en la **ruta** responde 404 igual que uno inexistente; en un **cuerpo**, 400
  (`invalid_variant`, `invalid_branch`, `invalid_warehouse`, `invalid_cash_register`).
- Errores con el formato vigente `{ statusCode, error, message, errorCode, ...detalles }` y mensajes en español.

## Endpoints

| Método y ruta | Permiso | Regla adicional | Éxito |
| --- | --- | --- | --- |
| `GET /pos/settings` | `sales.create` | — | 200 `{ allowNegativeStock, discountLimitPercent, canAuthorizeDiscount }` |
| `GET /payment-methods` | `sales.create` | solo activas, por `sort_order` | 200 `[{ code, name }]` |
| `GET /pos/variants?search&page&pageSize` | `sales.create` | sesión abierta del usuario (si no, 409 `cash_session_required`) | 200 página de `PosVariant` |
| `GET /pos/variants/by-code/:code` | `sales.create` | igual; código de barras exacto o SKU exacto | 200 `PosVariant` o 404 `variant_not_found` |
| `POST /pos/quote` | `sales.create` | igual; sin escrituras | 200 `Quote` |
| `POST /sales` (`Idempotency-Key`) | `sales.create` | sesión abierta del usuario | 201 `SaleDetail` |
| `GET /sales` | `sales.read` | sin `sales.read_all`, solo las propias | 200 página de `SaleRow` |
| `GET /sales/:id` | `sales.read` | ajena sin `sales.read_all` → 404 `sale_not_found` | 200 `SaleDetail` |
| `POST /sales/:id/cancel` (`Idempotency-Key`) | `sales.read` | `sales.cancel` o supervisor con `sales.cancel` | 200 `SaleDetail` |
| `GET /payments/pending-transfers` | `payments.verify` | — | 200 página de `PendingTransfer` |
| `POST /payments/:id/verify` (`Idempotency-Key`) | `payments.verify` | solo `pending_verification`; sin cuerpo | 200 `PaymentView` |
| `POST /payments/:id/reject` (`Idempotency-Key`) | `payments.verify` | `{ reason }` obligatorio | 200 `PaymentView` |
| `GET /refunds?status&method&from&to` | `payments.refund` | — | 200 página de `RefundView` |
| `POST /refunds/:id/complete` (`Idempotency-Key`) | `payments.refund` | solo `pending`; `{ method, reference?, notes? }` | 200 `RefundView` |
| `POST /refunds/:id/reject` (`Idempotency-Key`) | `payments.refund` | solo `pending`; `{ reason }` obligatorio | 200 `RefundView` |
| `GET /cash-registers?branchId&includeInactive` | cualquiera de `cash.open`, `cash_registers.manage`, `reports.cash` | `includeInactive=true` exige `cash_registers.manage` (si no, 403) | 200 `CashRegisterView[]` (sin paginar) |
| `GET /cash-registers/:id` | igual | — | 200 `CashRegisterView` |
| `POST /cash-registers` | `cash_registers.manage` | — | 201 `CashRegisterView` |
| `PATCH /cash-registers/:id` | `cash_registers.manage` | solo `name` y `warehouseId` | 200 |
| `POST /cash-registers/:id/deactivate` \| `/reactivate` | `cash_registers.manage` | idempotentes por estado | 200 |
| `POST /cash-sessions` (`Idempotency-Key`) | `cash.open` | — | 201 `CashSessionView` |
| `GET /cash-sessions/current` | `cash.open` | — | 200 o 404 `cash_session_not_found` |
| `GET /cash-sessions?status&cashRegisterId&cashierId&from&to` | cualquiera de `reports.cash`, `cash.close` | sin `reports.cash`, solo las propias | 200 página de `CashSessionView` |
| `GET /cash-sessions/:id` | igual | ajena sin `reports.cash` → 403 `permission_denied` | 200 `CashSessionView` |
| `GET /cash-sessions/:id/report` | igual | igual | 200 `CashReport` |
| `POST /cash-sessions/:id/movements` (`Idempotency-Key`) | `cash.movements` | solo el dueño (si no, 403 `cash_session_not_owner`) | 201 `CashMovementView` |
| `POST /cash-sessions/:id/close` (`Idempotency-Key`) | cualquiera de `cash.close`, `cash.close_any` | propia: `cash.close`; ajena: `cash.close_any` y `reason` | 200 `CashSessionView` |
| `GET /ticket-settings` | `ticket_settings.manage` | — | 200 `TicketSettings` |
| `PUT /ticket-settings` | `ticket_settings.manage` | parcial | 200 `TicketSettings` |
| `PUT /ticket-settings/branches/:branchId` | `ticket_settings.manage` | sucursal activa de la organización | 200 `TicketSettings` |

Sin token, todas responden 401. Una ruta con permisos alternativos usa `@RequireAnyPermission(...)`.

## Entradas

### Venta (`POST /sales`) y cotización (`POST /pos/quote`)

```jsonc
{
  "items": [                                   // 1 a 200, sin variantes repetidas
    { "variantId": "<uuid>", "quantity": "2",
      "discount": { "type": "percent", "value": "10" } },   // opcional; percent 0 < v ≤ 100, amount > 0
    { "variantId": "<uuid>", "quantity": "1.250" }
  ],
  "globalDiscount": { "type": "amount", "value": "5.00" },  // opcional
  // Solo en POST /sales:
  "payments": [                                // 1 a 5, a lo sumo un efectivo
    { "method": "card", "amount": "200.00", "reference": "AUT-123456" },
    { "method": "cash", "amount": "100.00" }   // efectivo: lo que entrega el cliente, sin referencia
  ],
  "expectedTotal": "252.40",                   // el total que mostró la app
  "supervisor": { "username": "qa-gerente", "pin": "<6 dígitos>" },  // opcional
  "clientCreatedAt": "2026-12-28T19:00:53.584Z",                     // opcional, ISO con zona
  "deviceId": "<uuid>"                                               // opcional
}
```

- `quantity`: texto > 0 y ≤ 9999999.999; los decimales no pueden pasar la precisión de la unidad (400
  `invalid_quantity_precision` con `line`).
- `reference`: efectivo, prohibida; tarjeta, obligatoria `^[A-Za-z0-9-]{1,32}$` (13 a 19 dígitos que pasan Luhn →
  400 `card_data_not_allowed` con `paymentLine`); transferencia, obligatoria, 1 a 64 caracteres imprimibles.
- `supervisor`: `username` `^[a-z0-9._-]{3,32}$` (se pasa a minúsculas) y `pin` de 6 dígitos. Solo se verifica si el
  operador no tiene el permiso que hace falta; si lo tiene, se ignora. Nunca entra al hash de idempotencia ni a los
  logs.

### Cancelar (`POST /sales/:id/cancel`)

`{ "reason": "1 a 200 caracteres", "supervisor": { "username", "pin" } }` (`supervisor` opcional).

### Reembolsos (`POST /refunds/:id/complete` y `/reject`)

- Completar: `{ "method": "transfer" | "cash", "reference"?: "1 a 64", "notes"?: "1 a 500" }` (textos con `trim`).
  Con `transfer` la referencia (clave de rastreo de la devolución) es obligatoria; con `cash` es opcional (folio o
  recibo). Completar "en efectivo" **no mueve ninguna caja**: si el dinero sale de una caja abierta, el cajero
  registra además un retiro en su sesión.
- Rechazar ("no procede"): `{ "reason": "1 a 200" }`.
- No dependen de que la sesión de la venta siga abierta. Hoy solo la transferencia verificada de una venta cancelada
  crea un reembolso pendiente; el efectivo de la cancelación nace `completed` (completarlo → 409
  `invalid_refund_state`) y la tarjeta se anula sin reembolso.

### Cajas

- `POST /cash-registers`: `{ code, name, branchId, warehouseId? }`. `code` `^[a-z0-9_-]{1,16}$` (se pasa a
  minúsculas, único en la organización), `name` 1 a 60. Sin `warehouseId` se usa el almacén predeterminado de la
  sucursal; debe estar activo y ser de esa sucursal.
- `PATCH /cash-registers/:id`: `{ name?, warehouseId? }`. Cambiar el almacén con una sesión abierta → 409
  `cash_register_in_use`. `code` y `branchId` no se editan (400).

### Sesiones y efectivo

- Abrir: `{ cashRegisterId, openingFloat }` (fondo ≥ 0, `"0"` admitido).
- Movimiento: `{ type: "in" | "out", amount, reason }` (`reason` 1 a 200).
- Cerrar: `{ countedCash, notes?, reason? }`. `notes` 1 a 500 tras `trim` (cadena vacía → 400); `reason` 1 a 200,
  obligatorio si la sesión es de otro cajero ("Indica el motivo para cerrar la caja de otro cajero").

### Datos del ticket

- `PUT /ticket-settings`: `{ tradeName?, footer? }`. `PUT /ticket-settings/branches/:branchId`: `{ address?, phone? }`.
- Son parciales: un campo ausente no cambia; `null` o cadena vacía lo borra. `tradeName` 1 a 80; `footer` hasta 300
  caracteres y 5 renglones (`\r\n` se guarda como `\n`); `address` hasta 200; `phone` `^[0-9 +()-]{1,20}$`.

### Listados

```
GET /sales?from&to&cashRegisterId&cashSessionId&status&paymentMethod&hasRejectedPayment&hasPendingTransfer&folio
  status            completed | cancelled
  paymentMethod     cash | card | transfer   (la venta tiene algún pago con esa forma)
  folio             1 a 40; se pasa a mayúsculas y filtra por prefijo ("matriz-0001" → MATRIZ-000123, …)
  Orden: createdAt desc, id desc.

GET /payments/pending-transfers?branchId&cashRegisterId&from&to
  Solo transferencias pending_verification. from/to sobre la fecha del pago. Orden: createdAt asc (las más viejas
  primero).

GET /refunds?status&method&from&to
  status            pending (por defecto) | completed | rejected
  method            cash | transfer   (forma del pago original)
  from/to sobre la fecha de la cancelación. Orden: pending, createdAt asc (los más viejos primero); completed y
  rejected, createdAt desc. Incluye los reembolsos en efectivo de las cancelaciones (ya completed).

GET /cash-sessions?status&cashRegisterId&cashierId&from&to
  status open | closed; from/to sobre openedAt. Sin reports.cash, siempre las propias. Orden: openedAt desc.

GET /pos/variants?search
  search 1 a 60 tras trim (vacío → 400): nombre sin acentos, SKU o código de barras. Sin search, todas las
  variantes activas por nombre.
```

`GET /pos/variants/by-code/:code`: el código se recorta; si no cumple `^[A-Za-z0-9._-]{1,40}$` responde 404
`variant_not_found` sin buscar (nunca 400). Busca primero el código de barras exacto y después el SKU (sin
mayúsculas).

## Tipos de respuesta

```ts
type Amount = string; type Quantity = string; type Percent = string;
interface Ref { id: string; code: string; name: string }
interface UserRef { id: string; username: string }
interface CashierRef extends UserRef { displayName: string }   // "Nombre Apellido" del empleado, o username
interface Discount { type: 'percent' | 'amount'; value: Percent | Amount; amount: Amount }

interface PosSettings { allowNegativeStock: boolean; discountLimitPercent: Percent; canAuthorizeDiscount: boolean }
interface PosVariant {
  variantId: string; sku: string; productName: string; variantName: string;
  unit: { code: string; symbol: string; precision: number; allowsFraction: boolean };
  primaryBarcode: string | null; price: Amount | null;   // null: sin precio, no se puede vender
  taxProfile: 'IVA_16' | 'IVA_8' | 'IVA_0' | 'EXENTO' | null; onHand: Quantity;   // en el almacén de la sesión
}

interface QuoteLine {
  line: number; variantId: string; sku: string; productName: string; variantName: string;
  unit: { code: string; symbol: string; precision: number }; quantity: Quantity; unitPrice: Amount;
  taxProfile: string; taxRate: string; grossAmount: Amount; lineDiscount: Discount | null;
  globalDiscountAmount: Amount; totalAmount: Amount; baseAmount: Amount; taxAmount: Amount;
  onHand: Quantity; stockWarning: boolean;               // quantity > onHand
}
interface Quote {
  lines: QuoteLine[]; subtotal: Amount; globalDiscount: Discount | null; discountTotal: Amount; taxTotal: Amount;
  total: Amount; taxDetails: { taxProfile: string; taxRate: string; baseAmount: Amount; taxAmount: Amount }[];
  maxDiscountPercent: Percent; discountLimitPercent: Percent;
  requiresAuthorization: boolean;                        // ya considera sales.authorize_discount del usuario
  allowNegativeStock: boolean;
}

interface PaymentView {
  id: string; line: number; method: 'cash' | 'card' | 'transfer'; methodName: string; amount: Amount;
  tendered: Amount; changeAmount: Amount; reference: string | null;
  status: 'completed' | 'pending_verification' | 'verified' | 'rejected' | 'voided' | 'cancelled' | 'refunded'
    | 'refund_pending' | 'refund_rejected';
  statusChangedAt: string;
}
interface SaleDetail {
  id: string; folio: string; status: 'completed' | 'cancelled'; origin: 'pos'; createdAt: string;
  clientCreatedAt: string | null; deviceId: string | null; branch: Ref; cashRegister: Ref;
  cashSession: { id: string; isOpen: boolean }; warehouse: Ref; cashier: CashierRef; customer: null;
  // Con inventory.read_costs: unitCost efectivo (el de la salida; si salió sin costo, el resuelto cuando las entradas
  // cubrieron toda la cantidad; si no, null, nunca "0") y costStatus. Si salió sin costo y la venta está cancelada:
  // unitCost null y costStatus 'cancelled' (ya no está pendiente, como en el kardex).
  lines: (Omit<QuoteLine, 'onHand'> & {
    unitCost?: string | null; costStatus?: 'costed' | 'resolved' | 'partial' | 'pending' | 'cancelled' })[];
  globalDiscount: Discount | null; subtotal: Amount; discountTotal: Amount; taxTotal: Amount; total: Amount;
  cashReceived: Amount; changeAmount: Amount; taxDetails: Quote['taxDetails']; payments: PaymentView[];
  refunds: SaleRefund[];                                 // los de la cancelación, por pago
  balanceDue: Amount;                                    // Σ pagos rechazados
  flags: { hasRejectedPayment: boolean; hasPendingTransfer: boolean;
           hasPendingRefund: boolean };                  // algún pago en refund_pending
  discountAuthorization: { authorizedBy: UserRef; maxDiscountPercent: Percent; limitPercent: Percent } | null;
  cancellation: { cancelledAt: string; cancelledBy: UserRef; authorizedBy: UserRef; reason: string } | null;
  ticket: { tradeName: string; footer: string | null; branchName: string; address: string | null;
            phone: string | null };                     // datos vigentes, no los del día de la venta
}
interface SaleRow {
  id: string; folio: string; createdAt: string; cashRegister: { id: string; name: string }; cashier: UserRef;
  total: Amount; status: string; paymentMethods: string[]; flags: SaleDetail['flags'];
}
interface PendingTransfer {
  id: string; saleId: string; folio: string; createdAt: string; branch: { id: string; name: string };
  cashRegister: { id: string; name: string }; cashier: UserRef; amount: Amount; reference: string;
}
// verify / reject responden PaymentView + { saleId, folio }.
interface SaleRefund {
  id: string; paymentId: string; paymentLine: number; method: 'cash' | 'transfer'; amount: Amount;
  status: 'pending' | 'completed' | 'rejected';
  completionMethod: 'transfer' | 'cash' | null;         // null en el efectivo de la cancelación
  completionReference: string | null; completedAt: string | null;
  rejectedAt: string | null; rejectionReason: string | null;
}
interface RefundView extends SaleRefund {
  saleId: string; folio: string; reason: string;         // motivo de la cancelación
  createdAt: string; createdBy: UserRef; branch: { id: string; name: string };
  cashRegister: { id: string; name: string }; paymentReference: string | null;
  completionNotes: string | null; completedBy: UserRef | null; rejectedBy: UserRef | null;
}

interface CashRegisterView {
  id: string; code: string; name: string; isActive: boolean; deactivatedAt: string | null; branch: Ref;
  warehouse: Ref; openSession: { id: string; cashier: CashierRef; openedAt: string } | null;
  createdAt: string; updatedAt: string;
}
interface CashSessionView {
  id: string; status: 'open' | 'closed'; cashRegister: Ref; branch: Ref; warehouse: Ref; cashier: CashierRef;
  openedAt: string; openingFloat: Amount; salesCount: number; salesTotal: Amount;
  expectedCash: Amount;                                  // en vivo si está abierta; el guardado si está cerrada
  closedAt: string | null; closedBy: UserRef | null; closeReason: string | null; countedCash: Amount | null;
  difference: Amount | null; closeNotes: string | null;
}
interface CashMovementView {
  id: string; cashSessionId: string; type: 'in' | 'out'; amount: Amount;   // sin signo
  reason: string; createdAt: string; createdBy: UserRef;
}
interface CashReport {
  session: CashSessionView; preliminary: boolean;        // true mientras la sesión está abierta
  ticket: SaleDetail['ticket'];
  sales: { completedCount: number; completedTotal: Amount; cancelledCount: number; cancelledTotal: Amount;
           discountTotal: Amount };
  payments: { method: string; name: string; count: number; amount: Amount }[];   // las tres formas, aunque en 0
  transfers: { pending: CountAmount; verified: CountAmount; rejected: CountAmount };
  voided: { cards: CountAmount; transfers: CountAmount };  // transfers: las de ventas canceladas en cancelled,
                                                         // refund_pending, refunded o refund_rejected (decidir
                                                         // el reembolso no cambia el corte)
  taxDetails: Quote['taxDetails'];
  cash: { openingFloat; cashReceived; changeGiven; cashSales; cashRefunds; deposits; withdrawals; expectedCash };
  movements: Omit<CashMovementView, 'cashSessionId'>[];  // solo entradas y retiros, en orden de creación
  countedCash: Amount | null; difference: Amount | null;
}
interface TicketSettings {
  tradeName: string | null; effectiveTradeName: string;  // tradeName o, si es null, el nombre de la organización
  footer: string | null; branches: { id: string; code: string; name: string; address: string | null;
                                     phone: string | null }[];
}
```

## Idempotencia

- Confirmar y cancelar ventas, abrir y cerrar sesión, entradas y retiros, verificar y rechazar pagos, completar y
  rechazar reembolsos exigen la cabecera `Idempotency-Key` con un UUID (400 `validation_failed` si falta).
- Una clave por confirmación del usuario. Si la petición falla por red, el reintento usa **la misma** clave.
- La repetición (misma clave, mismo usuario, mismo cuerpo) responde el mismo código y cuerpo con la cabecera
  `Idempotent-Replayed: true`, sin escribir nada. En confirmar y cancelar la repetición se detecta antes de
  verificar el PIN del supervisor y aunque la sesión ya esté cerrada.
- La misma clave con otro cuerpo, en otra operación o de otro usuario → 409 `idempotency_key_reused`. El
  `supervisor` no forma parte del cuerpo comparado: tras un 403 `discount_authorization_required`, la app reenvía
  la misma clave con usuario y PIN.
- La clave se guarda en la misma transacción que la operación: si la operación falla, se puede reintentar con ella.

## Autorización de supervisor

Un descuento sobre el límite (`sales.authorize_discount`) o una cancelación (`sales.cancel`) que el operador no puede
hacer solo se autoriza con `supervisor: { username, pin }` de un usuario activo de la misma organización con ese
permiso. Usuario desconocido, inactivo, sin el permiso, con cambio de PIN pendiente, bloqueado o PIN incorrecto →
**403** `invalid_supervisor_credentials` con el mismo mensaje ("Usuario o PIN del supervisor incorrectos. Después de 5
intentos fallidos la cuenta se bloquea 15 minutos."). Nunca 401. Solo el PIN incorrecto de un supervisor válido cuenta
intento; cinco seguidos lo bloquean 15 minutos (también para iniciar sesión). Cada fallo se audita
(`sales.supervisor_auth_failed`).

## Catálogo de `errorCode`

| `errorCode` | HTTP | Cuándo | Detalles |
| --- | --- | --- | --- |
| `permission_denied` | 403 | Falta el permiso de la ruta, `includeInactive` sin `cash_registers.manage`, sesión ajena sin `reports.cash` / `cash.close_any` | — |
| `cash_session_required` | 409 | Vender, buscar o cotizar sin caja abierta (también justo después de cerrar la propia) | — |
| `cash_session_closed` | 409 | La sesión se cerró mientras se esperaba; movimiento, cierre o cancelación sobre una sesión cerrada | — |
| `invalid_variant` | 400 | Variante inexistente, inactiva o de otra organización | `line` |
| `variant_without_price` | 409 | La variante no tiene precio | `line`, `sku` |
| `invalid_quantity_precision` | 400 | Más decimales que la unidad | `line` |
| `invalid_discount` | 400 | Monto mayor que el bruto (o global mayor que Σ netos), porcentaje fuera de rango | `line?` |
| `invalid_sale_total` | 400 | Total 0, o subtotal o total mayor que 9999999.99 | — |
| `total_mismatch` | 409 | `expectedTotal` distinto del total del servidor | `total`, `quote` |
| `discount_authorization_required` | 403 | Descuento sobre el límite sin permiso ni supervisor | `maxDiscountPercent`, `limitPercent` |
| `invalid_supervisor_credentials` | 403 | Supervisor inválido o bloqueado | — |
| `insufficient_payment` | 400 | Los pagos no cubren el total | `missing` |
| `non_cash_overpayment` | 400 | Tarjeta o transferencia por más del total (o cambio mayor que el efectivo) | — |
| `cash_not_needed` | 400 | Los otros pagos ya cubren el total y además hay efectivo | — |
| `card_data_not_allowed` | 400 | La referencia de tarjeta parece un número de tarjeta (Luhn) | `paymentLine` |
| `invalid_payment_method` | 400 | Forma de pago desactivada o inexistente | `paymentLine` |
| `validation_failed` | 400 | Formato, dos efectivos, seis pagos, referencia de efectivo, motivo faltante… | `message: [..]`, `paymentLine?` |
| `insufficient_stock` | 409 | Sin existencia con `allow_negative_stock` apagado | `line`, `sku`, `available` |
| `invalid_warehouse` | 409 / 400 | Almacén inactivo al vender o al reactivar la caja (409); almacén ajeno, inactivo o de otra sucursal en el cuerpo de una caja (400) | — |
| `idempotency_key_reused` | 409 | Clave usada con otro cuerpo, operación o usuario | — |
| `concurrent_update` | 409 | Interbloqueo o tiempo agotado; nada guardado, se reintenta con la misma clave | — |
| `sale_not_found` | 404 | Venta inexistente, de otra organización o ajena sin `sales.read_all` | — |
| `cancel_authorization_required` | 403 | Cancelar sin `sales.cancel` ni supervisor | — |
| `sale_already_cancelled` | 409 | La venta ya está cancelada | — |
| `payment_not_found` | 404 | Pago inexistente o de otra organización | — |
| `invalid_payment_state` | 409 | El pago no es una transferencia pendiente | `status` |
| `refund_not_found` | 404 | Reembolso inexistente o de otra organización | — |
| `invalid_refund_state` | 409 | El reembolso ya no está `pending` (completado, rechazado o el efectivo de la cancelación); también el segundo de dos completar simultáneos | `status` |
| `cash_register_not_found` | 404 | Caja de la ruta inexistente o de otra organización | — |
| `cash_register_code_taken` | 409 | Código de caja repetido | — |
| `cash_register_in_use` | 409 | Desactivar o cambiar el almacén con una sesión abierta | — |
| `cash_register_inactive` | 409 | Abrir una caja desactivada | — |
| `invalid_cash_register` | 400 | `cashRegisterId` del cuerpo inexistente o de otra organización | — |
| `invalid_branch` | 400 | Sucursal ajena o inactiva al crear una caja | — |
| `cash_session_not_found` | 404 | Sesión de la ruta inexistente o de otra organización; `current` sin sesión | — |
| `cash_session_not_owner` | 403 | Movimiento en la sesión de otro cajero | — |
| `cash_register_busy` | 409 | La caja ya tiene una sesión abierta | — |
| `cash_session_already_open` | 409 | El usuario ya tiene una sesión abierta | — |
| `insufficient_cash` | 409 | Retiro mayor que el efectivo esperado | `expectedCash` |
| `variant_not_found` | 404 | `by-code` sin variante activa o código fuera de formato | — |
| `branch_not_found` | 404 | Datos del ticket de una sucursal ajena o inactiva | — |
| `warehouse_in_use` | 409 | Desactivar un almacén que usa una caja activa (`POST /warehouses/:id/deactivate`) | — |

## Ejemplos con curl (`demo-b`)

Preparación: `npm run db:seed:qa` (usuarios QA, `caja-1`, formas de pago y datos del ticket de `demo-b`). Los PIN
están en `QA_*_PIN` de `.env`; no los pegues en la terminal ni en reportes.

```bash
API=http://127.0.0.1:3000/api/v1
login() {  # login <usuario> <variable del PIN>
  curl -s "$API/auth/login" -H 'Content-Type: application/json' \
    -d "{\"organizationCode\":\"demo-b\",\"username\":\"$1\",\"pin\":\"${!2}\"}" | jq -r .accessToken
}
set -a; . ./.env; set +a
CAJERO=$(login qa-cajero QA_CASHIER_PIN)
GERENTE=$(login qa-gerente QA_GERENTE_PIN)
H=(-H 'Content-Type: application/json')

# Abrir caja-1 con fondo 500.00
CAJA=$(curl -s "$API/cash-registers" -H "Authorization: Bearer $CAJERO" | jq -r '.[] | select(.code=="caja-1") | .id')
curl -s "$API/cash-sessions" "${H[@]}" -H "Authorization: Bearer $CAJERO" -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"cashRegisterId\":\"$CAJA\",\"openingFloat\":\"500.00\"}"

# Buscar por código y cotizar
VAR=$(curl -s "$API/pos/variants/by-code/DEMOB-SEM-1K" -H "Authorization: Bearer $CAJERO" | jq -r .variantId)
curl -s "$API/pos/quote" "${H[@]}" -H "Authorization: Bearer $CAJERO" \
  -d "{\"items\":[{\"variantId\":\"$VAR\",\"quantity\":\"2\"}]}" | jq .total

# Venta con tarjeta + efectivo (expectedTotal = el total de la cotización)
KEY=$(uuidgen)
curl -si "$API/sales" "${H[@]}" -H "Authorization: Bearer $CAJERO" -H "Idempotency-Key: $KEY" \
  -d "{\"items\":[{\"variantId\":\"$VAR\",\"quantity\":\"2\"}],\"expectedTotal\":\"<total>\",
       \"payments\":[{\"method\":\"card\",\"amount\":\"100.00\",\"reference\":\"AUT-1\"},{\"method\":\"cash\",\"amount\":\"200.00\"}]}"
# Reintento con la misma clave: el mismo cuerpo y la cabecera Idempotent-Replayed: true

# Descuento del 15 % autorizado por qa-gerente (usuario y PIN en el cuerpo, sin imprimirlos)
curl -s "$API/sales" "${H[@]}" -H "Authorization: Bearer $CAJERO" -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"items\":[{\"variantId\":\"$VAR\",\"quantity\":\"1\"}],\"globalDiscount\":{\"type\":\"percent\",\"value\":\"15\"},
       \"expectedTotal\":\"<total>\",\"payments\":[{\"method\":\"cash\",\"amount\":\"<total>\"}],
       \"supervisor\":{\"username\":\"qa-gerente\",\"pin\":\"$QA_GERENTE_PIN\"}}"

# Cancelar (el gerente tiene sales.cancel)
curl -s "$API/sales/<id>/cancel" "${H[@]}" -H "Authorization: Bearer $GERENTE" -H "Idempotency-Key: $(uuidgen)" \
  -d '{"reason":"El cliente devolvió el producto"}'

# Entrada y retiro de efectivo, cierre con contado y corte
SES=$(curl -s "$API/cash-sessions/current" -H "Authorization: Bearer $CAJERO" | jq -r .id)
curl -s "$API/cash-sessions/$SES/movements" "${H[@]}" -H "Authorization: Bearer $CAJERO" \
  -H "Idempotency-Key: $(uuidgen)" -d '{"type":"in","amount":"200.00","reason":"Cambio"}'
curl -s "$API/cash-sessions/$SES/movements" "${H[@]}" -H "Authorization: Bearer $CAJERO" \
  -H "Idempotency-Key: $(uuidgen)" -d '{"type":"out","amount":"150.00","reason":"Depósito al banco"}'
curl -s "$API/cash-sessions/$SES/close" "${H[@]}" -H "Authorization: Bearer $CAJERO" \
  -H "Idempotency-Key: $(uuidgen)" -d '{"countedCash":"590.00","notes":"Faltó cambio"}'
curl -s "$API/cash-sessions/$SES/report" -H "Authorization: Bearer $CAJERO" | jq '.cash, .difference'

# Transferencias por verificar (gerente)
curl -s "$API/payments/pending-transfers" -H "Authorization: Bearer $GERENTE"
curl -s -X POST "$API/payments/<id>/verify" -H "Authorization: Bearer $GERENTE" -H "Idempotency-Key: $(uuidgen)"

# Sin token → 401; venta de demo con un token de demo-b → 404 sale_not_found
curl -s -o /dev/null -w '%{http_code}\n' "$API/sales"
```
