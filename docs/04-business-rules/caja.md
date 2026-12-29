# Caja

Reglas de las cajas, las sesiones de caja, los movimientos de efectivo, el cierre y el corte. El contrato HTTP está
en [`../03-api/ventas-y-caja.md`](../03-api/ventas-y-caja.md) y las ventas en [`ventas.md`](ventas.md).

## Cajas

- Una caja (`cash_registers`) es un punto de cobro de una sucursal, ligado a un almacén de esa sucursal: las ventas
  de la caja salen de ese almacén.
- Código `^[a-z0-9_-]{1,16}$` único en la organización (409 `cash_register_code_taken`), nombre de 1 a 60.
- Solo el Administrador (`cash_registers.manage`) las crea, edita, desactiva y reactiva. Se edita el nombre y el
  almacén; cambiar el almacén con una sesión abierta → 409 `cash_register_in_use`. El código y la sucursal no se
  editan.
- Desactivar una caja con sesión abierta → 409 `cash_register_in_use`. Reactivarla con su almacén inactivo → 409
  `invalid_warehouse` ("El almacén de la caja está inactivo; cámbialo antes de reactivarla"). Las cajas no se borran.
- Desactivar un almacén que usa una caja activa → 409 `warehouse_in_use`.
- Cajero y Gerente ven las cajas activas; solo el Administrador ve también las inactivas (`includeInactive`).
- El seed crea `caja-1` ("Caja 1") en la sucursal `matriz` con su almacén predeterminado, en `demo` y `demo-b`.

## Sesiones

- Abrir una sesión (`cash.open`) asigna la caja a un cajero con un **fondo inicial** (0 o más). La sesión copia la
  sucursal y el almacén de la caja.
- Una caja tiene a lo sumo una sesión abierta (409 `cash_register_busy`) y un usuario también (409
  `cash_session_already_open`). Una caja desactivada no se abre (409 `cash_register_inactive`).
- El dueño de la sesión es quien la abrió: solo él vende y registra entradas y retiros en ella.
- Una sesión cerrada no se reabre ni se edita.

## Movimientos de efectivo

- Entradas (`in`, por ejemplo cambio) y retiros (`out`, por ejemplo depósito al banco) con monto mayor que 0 y motivo
  (1 a 200). Solo el dueño (403 `cash_session_not_owner`) y con la sesión abierta (409 `cash_session_closed`).
- Un retiro mayor que el efectivo esperado → 409 `insufficient_cash` con el esperado.
- Las ventas y cancelaciones también mueven efectivo, solas: la venta suma su **efectivo aplicado** (recibido −
  cambio) y la cancelación lo resta (su reembolso en efectivo nace completado). Una venta sin efectivo no genera
  movimiento.
- Completar después un reembolso pendiente (de una transferencia) "en efectivo" **no mueve la caja**: si el dinero
  sale de una caja abierta, el cajero registra además un retiro en su sesión (ver ventas.md, "Reembolsos").

## Efectivo esperado

```
esperado = fondo + Σ efectivo aplicado de las ventas − Σ efectivo de las cancelaciones + Σ entradas − Σ retiros
diferencia = contado − esperado        (negativa: faltante; positiva: sobrante)
```

Ejemplo (RF-11):

| Operación | Efectivo |
| --- | --- |
| Fondo inicial | 500.00 |
| Venta A: total 252.40, recibe 300.00 en efectivo, cambio 47.60 | +252.40 |
| Venta B: tarjeta 100.00 + efectivo 50.00 | +50.00 |
| Entrada | +200.00 |
| Retiro | −150.00 |
| Cancelación de la venta A | −252.40 |
| **Esperado** | **600.00** |
| Contado | 590.00 |
| **Diferencia** | **−10.00** (faltante) |

Una cancelación puede dejar el esperado por debajo de cero: no se bloquea por falta de efectivo, y el cierre lo
muestra como faltante.

## Cierre

- El cajero cierra su sesión (`cash.close`) capturando el efectivo contado (0 o más) y, si quiere, notas (1 a 500).
- Un Gerente o Administrador (`cash.close_any`) cierra la sesión de otro cajero con un **motivo** obligatorio
  (400 sin él). Un Cajero no puede cerrar la de otro (403 `permission_denied`).
- Al cerrar se guardan el esperado, el contado, la diferencia, quién cerró y cuándo. Después, vender → 409
  `cash_session_required`; registrar efectivo o cerrar otra vez → 409 `cash_session_closed`.
- Una venta que llega mientras se cierra la sesión queda incluida en el esperado guardado o se rechaza sin guardar
  nada; nunca queda una venta en una sesión cerrada sin estar en su esperado.

## Corte

`GET /cash-sessions/:id/report` (el cajero, el suyo; `reports.cash`, todos). Con la sesión abierta es **preliminar**
(esperado en vivo, sin contado ni diferencia); cerrada, muestra lo guardado. Todas las cifras salen de la misma
instantánea:

- ventas completadas y canceladas (número e importe) y descuentos de las completadas;
- resumen por forma de pago de las ventas completadas, sin contar transferencias rechazadas (las tres formas, aunque
  estén en 0);
- transferencias pendientes, verificadas y rechazadas; tarjetas anuladas y transferencias canceladas de las ventas
  canceladas;
- desglose de IVA de las ventas completadas;
- efectivo: fondo, recibido, cambio entregado, ventas en efectivo (recibido − cambio), devoluciones, entradas,
  retiros y esperado;
- la lista de entradas y retiros, y el contado y la diferencia si ya cerró.

El PDF del corte lo genera la app con el mismo formato del ticket.

## Permisos

| Acción | Permiso | Roles |
| --- | --- | --- |
| Abrir caja | `cash.open` | Administrador, Gerente, Cajero |
| Cerrar su sesión y ver su corte | `cash.close` | Administrador, Gerente, Cajero |
| Entradas y retiros en su sesión | `cash.movements` | Administrador, Gerente, Cajero |
| Cerrar la sesión de otro | `cash.close_any` | Administrador, Gerente |
| Ver sesiones y cortes de todas las cajas | `reports.cash` | Administrador, Gerente |
| Administrar cajas | `cash_registers.manage` | Administrador |

## Auditoría

`cash_registers.created`, `.updated`, `.deactivated`, `.reactivated`; `cash_sessions.opened` (fondo),
`cash_sessions.closed` (esperado, contado, diferencia, si cerró otro y su motivo); `cash_movements.created` (tipo,
monto, motivo). Una repetición idempotente no audita.
