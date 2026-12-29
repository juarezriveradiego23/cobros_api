# Ventas

Reglas del punto de venta: cálculo con IVA incluido, descuentos y su límite, autorización de supervisor, formas de
pago, transferencias, cancelaciones, folios y ticket. El contrato HTTP está en
[`../03-api/ventas-y-caja.md`](../03-api/ventas-y-caja.md), la caja en [`caja.md`](caja.md) y el IVA de cada producto
en [`iva.md`](iva.md).

## Venta general

- Toda venta es a "Público en general" (`customer_id` NULL). No hay clientes ni CFDI en esta fase; el ticket dice
  "Este ticket no es un comprobante fiscal".
- Solo se vende con una **sesión de caja abierta** del propio usuario. La venta toma la caja, la sucursal, el almacén
  y el cajero de esa sesión (la BD lo garantiza con una FK compuesta).
- La venta guarda una fotografía de cada partida (SKU, nombres, unidad, precio, perfil y tasa de IVA, base, IVA y
  total). Cambiar después el precio, el nombre o el perfil del producto no cambia la venta ni su ticket.
- Las ventas no se editan ni se borran: solo se cancelan.

## Cálculo (IVA incluido)

Los precios del catálogo ya incluyen IVA. Todo se calcula con decimales exactos y redondeo a 2 decimales **de la mitad
hacia arriba** (`ROUND_HALF_UP`). La misma función existe en la API (`sales/domain/sale-calculator.ts`) y en la app
(vista previa); las dos pasan los casos A a L del archivo compartido `sale-cases.json`.

1. **Bruto** de la partida: `redondear(precio × cantidad)`. Ej.: 25.50 × 1.250 kg = 31.875 → **31.88**.
2. **Descuento de partida**: porcentaje → `redondear(bruto × p / 100)`; monto → el monto, que no puede pasar el bruto
   (400 `invalid_discount`). **Neto** = bruto − descuento.
3. **Descuento global** sobre `S = Σ netos`: porcentaje → `redondear(S × p / 100)`; monto → el monto (≤ S).
4. **Prorrateo** del global en centavos enteros, proporcional al neto: cada partida recibe `piso(G × neto / S)` y los
   centavos que faltan se dan de uno en uno a las partidas con mayor residuo (en empate, la de menor número).
5. **Total de la partida** = neto − su parte del global.
6. **Base e IVA** por partida: tasa 0 → base = total; si no, `base = redondear(total / (1 + tasa))` e `IVA = total −
   base`.
7. **Totales**: subtotal = Σ brutos; descuentos = Σ de partida + global; total = Σ totales de partida; IVA = Σ IVA.
   Desglose por perfil (`IVA_16`, `IVA_8`, `IVA_0`, `EXENTO`). Siempre `Σ base + Σ IVA = total` y `subtotal −
   descuentos = total`, sin ajustes de centavos.
8. Total 0 → 400 `invalid_sale_total` ("El total de la venta debe ser mayor que cero"); subtotal o total mayor que
   9 999 999.99 → 400 `invalid_sale_total`.

La app manda el total que mostró (`expectedTotal`); si no coincide con el del servidor (por ejemplo, cambió un precio),
la venta no se guarda y responde 409 `total_mismatch` con el total y la cotización vigentes.

### Casos (`sale-cases.json`)

Partidas: `bruto / descuento de partida / neto / parte del global / total / base / IVA`. Límite 10 %.

| Caso | Entrada | Partidas | Venta (subtotal, global, descuentos, IVA, total; desglose; `maxDiscountPercent`; autorización) |
| --- | --- | --- | --- |
| A | IVA_16 116.00 × 2 con 10 %; IVA_0 25.50 × 1.250; IVA_8 10.00 × 3 con monto 5.00; global 5 % | 232.00 / 23.20 / 208.80 / 10.44 / 198.36 / 171.00 / 27.36; 31.88 / 0.00 / 31.88 / 1.59 / 30.29 / 30.29 / 0.00; 30.00 / 5.00 / 25.00 / 1.25 / 23.75 / 21.99 / 1.76 | 293.88, 13.28, 41.48, 29.12, **252.40**; IVA_16 171.00 / 27.36, IVA_8 21.99 / 1.76, IVA_0 30.29 / 0.00; "20.83"; **sí** |
| B | IVA_16 99.90 × 1, global 10 % | 99.90 / 0.00 / 99.90 / 9.99 / 89.91 / 77.51 / 12.40 | 99.90, 9.99, 9.99, 12.40, 89.91; "10.00"; no |
| C | IVA_16 100.00, partida 5 %, global 5 % | 100.00 / 5.00 / 95.00 / 4.75 / 90.25 / 77.80 / 12.45 | 100.00, 4.75, 9.75, 12.45, 90.25; "9.75"; no |
| D | IVA_16 100.00, partida 10 %, global 1 % | 100.00 / 10.00 / 90.00 / 0.90 / 89.10 / 76.81 / 12.29 | 100.00, 0.90, 10.90, 12.29, 89.10; "10.90"; **sí** |
| E | IVA_16 0.05, partida 10 % | 0.05 / 0.01 / 0.04 / 0.00 / 0.04 / 0.03 / 0.01 | 0.05, 0.00, 0.01, 0.01, 0.04; "20.00"; no |
| F (empate) | dos IVA_16 10.00; global monto 0.01 | 10.00 / 0.00 / 10.00 / 0.01 / 9.99 / 8.61 / 1.38; 10.00 / 0.00 / 10.00 / 0.00 / 10.00 / 8.62 / 1.38 | 20.00, 0.01, 0.01, 2.76, 19.99; "0.10"; no (el centavo va a la partida 1) |
| G (100 %) | IVA_16 50.00 con partida 100 %; IVA_0 20.00; global monto 2.00 | 50.00 / 50.00 / 0.00 / 0.00 / 0.00 / 0.00 / 0.00; 20.00 / 0.00 / 20.00 / 2.00 / 18.00 / 18.00 / 0.00 | 70.00, 2.00, 52.00, 0.00, 18.00; "100.00"; **sí** |
| H (kg) | IVA_16 25.50 × 1.255 kg | 32.00 / 0.00 / 32.00 / 0.00 / 32.00 / 27.59 / 4.41 | 32.00, 0.00, 0.00, 4.41, 32.00; "0.00"; no |
| I (residuo) | IVA_16 10.04 e IVA_16 10.11; global 10 % | 10.04 / 0.00 / 10.04 / 1.01 / 9.03 / 7.78 / 1.25; 10.11 / 0.00 / 10.11 / 1.01 / 9.10 / 7.84 / 1.26 | 20.15, 2.02, 2.02, 2.51, 18.13; "10.06"; **no** |
| J (dos redondeos) | IVA_16 0.11, partida 5 %, global 5 % | 0.11 / 0.01 / 0.10 / 0.01 / 0.09 / 0.08 / 0.01 | 0.11, 0.01, 0.02, 0.01, 0.09; "18.18"; **no** |
| K (se guarda en 0) | IVA_16 0.04, partida 11 % | 0.04 / 0.00 / 0.04 / 0.00 / 0.04 / 0.03 / 0.01 | 0.04, 0.00, 0.00, 0.01, 0.04; "0.00"; **no** |
| L (monto contra el límite) | IVA_16 99.95, partida monto 10.00 | 99.95 / 10.00 / 89.95 / 0.00 / 89.95 / 77.54 / 12.41 | 99.95, 0.00, 10.00, 12.41, 89.95; "10.01"; **sí** |

D: 89.10 / 1.16 = 76.8103 → base 76.81, IVA 12.29. E: 0.05 × 10 % = 0.005 → 0.01.

## Descuentos, límite y autorización

- `organizations.discount_limit_percent` (10.00 por defecto) es el descuento máximo que puede dar un usuario sin
  `sales.authorize_discount`. Se compara **por partida**: descuento de partida más su parte del global, contra el
  bruto de la partida.
- La decisión se toma con los descuentos **pedidos**, sin redondear, en aritmética entera exacta. Un descuento pedido
  exactamente igual al límite (de partida, global o la suma de los dos) nunca exige autorización por efecto del
  redondeo:
  - **Caso I**: global 10 % sobre 10.04 y 10.11. La partida 1 guarda 1.01 (más del 10 % de 10.04) solo por el centavo
    del residuo del prorrateo: no exige autorización.
  - **Caso J**: 5 % de partida + 5 % global sobre 0.11. Los dos redondeos suben lo guardado a 0.02 (18.18 %), pero lo
    pedido (0.0105) no pasa el límite (0.011): no exige autorización.
  - Por eso `maxDiscountPercent` (lo guardado) puede pasar el límite por un centavo sin autorización. La app decide
    con `requiresAuthorization`, nunca comparando `maxDiscountPercent` con el límite.
- **El límite tampoco se redondea.** Un descuento de partida de 10.00 sobre 99.95 (caso L) es 10.005 %: pasa el
  límite exacto de 9.995 aunque `redondear(9.995) = 10.00`, y **exige autorización**.
- **Un descuento que se guarda en 0.00 no exige autorización** (caso K: 11 % sobre 0.04 da 0.0044 → 0.00). Así
  "exige autorización" siempre implica "hay descuento guardado".
- Quién autoriza:
  - el operador con `sales.authorize_discount` (Gerente, Administrador) descuenta sin límite y sin PIN; si pasó el
    límite, la venta guarda al operador como autorizador;
  - un Cajero manda `supervisor: { username, pin }` de un usuario con ese permiso; la venta guarda al supervisor;
  - si no → 403 `discount_authorization_required` con `maxDiscountPercent` y `limitPercent`. Nada se guarda.
- Cada autorización se audita (`sales.discount_authorized`, con operador, autorizador, `viaSupervisor` y porcentajes).
- Ejemplos: Cajero con 10 % global sobre 99.90 (caso B) → se vende sin PIN; con 15 % → 403; con 15 % y el PIN del
  Gerente → 201; un Gerente con 30 % → 201 sin supervisor.

### Supervisor

- El supervisor es cualquier usuario activo de la misma organización con el permiso (`sales.authorize_discount` para
  descuentos, `sales.cancel` para cancelar), distinto del operador y sin cambio de PIN pendiente.
- Error único: 403 `invalid_supervisor_credentials` (nunca 401, que cerraría la sesión del cajero). Solo un PIN
  incorrecto de un supervisor válido cuenta intento. Con 5 fallos seguidos el supervisor queda bloqueado 15 minutos,
  igual que en el login ([`pin-y-bloqueo.md`](pin-y-bloqueo.md)): no autoriza ni inicia sesión, aunque su sesión
  abierta sigue viva. El intento cuenta aunque la venta no se guarde.
- El PIN del supervisor no se guarda, no entra al hash de idempotencia y no sale en logs ni auditoría.

## Formas de pago y pagos combinados

- Formas por organización (`payment_methods`, sembradas): Efectivo (`cash`), Tarjeta (`card`) y Transferencia
  (`transfer`). Una forma desactivada → 400 `invalid_payment_method` con el número de pago.
- Una venta lleva de 1 a 5 pagos, con **a lo sumo un efectivo**. En efectivo se captura lo que entrega el cliente;
  en tarjeta y transferencia, el importe aplicado.
- Reglas, en orden (con `noEfectivo` = Σ tarjeta + transferencia):
  1. Σ pagos < total → 400 `insufficient_payment` con lo que falta.
  2. `noEfectivo` > total → 400 `non_cash_overpayment` (solo el efectivo da cambio).
  3. Hay efectivo y `noEfectivo` = total → 400 `cash_not_needed` (el efectivo aplicado sería 0).
  4. Si no: cambio = Σ pagos − total; efectivo aplicado = efectivo − cambio. Σ aplicados = total.
- Ejemplos con total 252.40:

  | Pagos | Resultado |
  | --- | --- |
  | tarjeta 200.00 + efectivo 100.00 | cambio 47.60; efectivo aplicado 52.40 |
  | tarjeta 260.00 + efectivo 10.00 | 400 `non_cash_overpayment` |
  | efectivo 250.00 | 400 `insufficient_payment` (faltan 2.40) |
  | tarjeta 252.40 + efectivo 20.00 | 400 `cash_not_needed` |
  | transferencia 152.40 + tarjeta 100.00 | exacto; la transferencia queda pendiente de verificar |

- **Referencias.** Tarjeta: solo el número de autorización (`^[A-Za-z0-9-]{1,32}$`); si son 13 a 19 dígitos que pasan
  la prueba de Luhn (parece un número de tarjeta), 400 `card_data_not_allowed`. Nunca se guardan número de tarjeta,
  CVV ni vencimiento. Transferencia: 1 a 64 caracteres (clave de rastreo). En auditoría, logs y ticket la referencia
  se muestra como `•••` + los últimos 4 caracteres; el detalle de la venta y la lista de pendientes la muestran
  completa para conciliar.

## Transferencias pendientes y rechazadas

| Forma | Al confirmar | Verificación | Al cancelar la venta |
| --- | --- | --- | --- |
| Efectivo | `completed` | — | `refunded`, con reembolso y salida de efectivo |
| Tarjeta | `completed` | — | `voided` (hay que anularla también en la terminal) |
| Transferencia | `pending_verification` | `verified` o `rejected` (con motivo) | pendiente → `cancelled`; verificada → `refund_pending` con reembolso pendiente (después `refunded` o `refund_rejected`, ver "Reembolsos"); rechazada → sin cambio |

- Verificar o rechazar exige `payments.verify` (Gerente, Administrador) y no depende de que la sesión siga abierta.
  Solo se decide una transferencia pendiente; otra vez → 409 `invalid_payment_state`.
- Una transferencia rechazada deja la venta `completed` con la bandera "con pago rechazado" y saldo pendiente
  (`balanceDue`). Cobrar ese saldo queda para la fase de pagos parciales. Cada decisión deja un evento en
  `payment_transactions` y auditoría.

## Cancelaciones

- Cancela quien tiene `sales.cancel` (Gerente, Administrador) o un Cajero con usuario y PIN de un supervisor con ese
  permiso; si no, 403 `cancel_authorization_required`. El motivo es obligatorio (1 a 200).
- Solo mientras la **sesión de la venta siga abierta** (si no, 409 `cash_session_closed`). Una venta ya cancelada →
  409 `sale_already_cancelled`.
- Efectos: cada partida regresa al almacén con una entrada `sale_cancellation` al costo de la salida original (si la
  salida no lo tuvo, al costo resuelto o, si ninguna entrada la costeó, sin costo; ver inventario.md); el efectivo aplicado sale de la caja (puede dejar el esperado en negativo); los
  pagos cambian según la tabla de arriba; la venta queda `cancelled` con quién canceló, quién autorizó y el motivo.
  El folio no se libera. Se audita `sales.cancelled`.

## Reembolsos

Cancelar una venta deja un registro en `refunds` por cada pago que hay que devolver:

| Pago al cancelar | Reembolso | Qué pasa después |
| --- | --- | --- |
| Efectivo | `completed` al cancelar | El efectivo aplicado sale de la caja (`cash_movements` `sale_cancellation`, puede dejar el esperado en negativo). Sin cambio respecto a antes. |
| Tarjeta | ninguno | El pago pasa a `voided`; hay que anular el cargo en la terminal. |
| Transferencia por verificar | ninguno | El pago pasa a `cancelled`: el dinero no se había confirmado. |
| Transferencia verificada | `pending` | El pago queda `refund_pending` hasta completar o rechazar el reembolso. |
| Transferencia rechazada | ninguno | Sin cambio. |

- **Quién.** `payments.refund` ("Completar o rechazar reembolsos"): Administrador y Gerente; Cajero y Almacenista no.
  Es distinto de `payments.verify` (que confirma dinero que entra) para poder darlos por separado.
- **Completar.** Se captura cómo se devolvió: transferencia de regreso (clave de rastreo obligatoria, 1 a 64) o
  efectivo (referencia opcional); nota opcional (1 a 500). El reembolso pasa a `completed` y el pago a `refunded`.
  Completar "en efectivo" no mueve ninguna caja: si el dinero sale de una caja abierta, el cajero registra además
  un retiro en su sesión.
- **No procede.** Con motivo (1 a 200): el cliente aceptó otro arreglo, se devolvió por fuera del sistema o se
  registró por error. El reembolso pasa a `rejected` y el pago a `refund_rejected` (no regresa a `verified`, que se
  leería como un pago vigente de una venta cancelada).
- **Una sola vez.** Solo se decide un reembolso `pending`; otra vez → 409 `invalid_refund_state`. Dos decisiones a la
  vez se serializan en la venta: una gana y la otra recibe 409. Con la misma `Idempotency-Key` y el mismo cuerpo la
  segunda es una repetición.
- No dependen de que la sesión de la venta siga abierta. Cada decisión deja un evento en `payment_transactions`
  (`refunded` o `refund_rejected`) y auditoría (`refunds.completed` con la referencia enmascarada, o
  `refunds.rejected` con el motivo; las notas no se auditan).
- **Dónde se ve.** "Reembolsos" en la app (con filtro de estado) para quien tiene el permiso; el detalle de la venta
  y su ticket muestran el estado de cada reembolso; el listado de ventas marca las que esperan uno.

## Existencias al vender

- Cada partida genera una salida `sale` en el almacén de la sesión, con el folio como documento, al costo promedio
  vigente.
- Con `allow_negative_stock` encendido (por defecto en `demo` y `demo-b` por el seed) se vende aunque no haya
  existencia: el saldo queda negativo y la partida lleva `stockWarning`. Con el flag apagado → 409
  `insufficient_stock`. Detalle y ejemplos N1 a N11 en [`inventario.md`](inventario.md#existencias-negativas).

## Sin sesión frente a sesión cerrada

- `cash_session_required` (409): el usuario no tiene una sesión abierta al vender, buscar o cotizar. También justo
  después de cerrar su propia sesión, o si un cierre confirmó antes de que la venta buscara la sesión.
- `cash_session_closed` (409): la sesión se cerró mientras la venta esperaba su turno, o un comando nombra una sesión
  ya cerrada (movimientos, cierre, cancelación).
- En los dos casos no se guarda nada. Una venta que sí se guardó siempre está incluida en el esperado del cierre.

## Folios

- Por sucursal, consecutivos y sin huecos: código de la sucursal en mayúsculas, guion y al menos 6 dígitos
  (`MATRIZ-000001`, `MATRIZ-1000000`).
- El número se toma después de todas las validaciones y dentro de la transacción: una venta que falla (409
  `total_mismatch`, `insufficient_stock`…) no consume folio. Dos cajas de la misma sucursal que venden a la vez
  reciben números consecutivos.

## Ticket

- El PDF lo genera la app (80 mm, sin impresora): se descarga, se comparte o se manda por WhatsApp.
- Contenido: nombre comercial, sucursal, dirección y teléfono; folio, fecha y hora, cajero, "Cliente: Público en
  general"; partidas (cantidad con su unidad, producto y variante, precio, descuento y total); subtotal, descuentos,
  "Precios con IVA incluido" y desglose por tasa; total; pagos (forma, monto, referencia enmascarada), efectivo
  recibido y cambio; pie; "Este ticket no es un comprobante fiscal". Una venta cancelada lleva la banda "CANCELADA" y
  el motivo.
- Datos del ticket (`ticket_settings.manage`, solo Administrador): nombre comercial (si está vacío se usa el nombre de
  la organización), pie (hasta 300 caracteres y 5 renglones), dirección y teléfono de cada sucursal. Reimprimir un
  ticket usa los datos **vigentes**; las partidas y los importes son los de la venta. Los cambios se auditan
  (`ticket_settings.updated`, `ticket_settings.branch_updated`).

## Auditoría

`sales.completed` (folio, total, pagos con referencia enmascarada, sesión, partidas que quedaron negativas),
`sales.discount_authorized`, `sales.cancelled`, `sales.supervisor_auth_failed`, `payments.verified`,
`payments.rejected`, `ticket_settings.updated` y `ticket_settings.branch_updated`, en la misma transacción. Nunca
llevan PIN, tokens ni referencias completas. Las de caja están en [`caja.md`](caja.md#auditoría).
