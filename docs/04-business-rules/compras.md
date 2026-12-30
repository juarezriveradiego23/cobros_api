# Compras

Reglas que aplica la API en proveedores, órdenes de compra y recepciones. El contrato HTTP está en
[`../03-api/compras.md`](../03-api/compras.md) y el diseño interno en
[`../02-architecture/compras.md`](../02-architecture/compras.md).

## Proveedores

- Razón social obligatoria; nombre comercial, RFC, teléfono, correo, dirección, notas y días de crédito (0–365)
  opcionales; hasta 10 contactos en el orden en que se capturan.
- **RFC.** Se guarda en mayúsculas. Persona moral: 3 letras + `AAMMDD` + 3 caracteres (12); persona física: 4 letras
  + `AAMMDD` + 3 (13). Las letras admiten `Ñ` y `&`, y la fecha debe existir (el 29 de febrero solo con `AA`
  divisible entre 4). Es único por organización; varios proveedores sin RFC no chocan.
- La búsqueda ignora acentos y mayúsculas sobre razón social, nombre comercial y RFC.
- Los proveedores no se borran: se desactivan y reactivan. Uno inactivo no se elige en un borrador nuevo ni en una
  recepción directa, y una orden en borrador con él no se autoriza; sus órdenes ya autorizadas **se siguen
  recibiendo**.

## Estados de la orden

```
draft ──autorizar──▶ authorized ──recibir (parcial)──▶ partially_received ──recibir (completa)──▶ received
  │                     │   └──────────recibir (completa)────────────────────────────────────▶ received
  └─cancelar─▶ cancelled ◀─cancelar─┘                    partially_received ──cerrar──▶ closed
recepción directa: ───────────────────────────────────────────────────────────────────────────▶ received (origin direct)
```

| Comando | Desde | Queda | Además |
| --- | --- | --- | --- |
| Crear | — | `draft` | folio `OC-`, versión 1 |
| Editar | `draft` | `draft` | reemplaza partidas, versión + 1 |
| Autorizar | `draft` | `authorized` | la versión del cuerpo debe ser la vigente |
| Recibir | `authorized`, `partially_received` | `partially_received` o `received` | recepción `RC-` y entradas al inventario |
| Cerrar | `partially_received` | `closed` | lo pendiente queda como "no recibido"; motivo obligatorio |
| Cancelar | `draft`, `authorized` | `cancelled` | motivo obligatorio; una autorizada nunca tiene recepciones |
| Recepción directa | — | `received` (`origin = direct`) | orden y recepción completa en un paso |

`received`, `closed` y `cancelled` son finales. Una orden autorizada no regresa a borrador: se cancela (si no tiene
recepciones) o se cierra y se hace otra. Cualquier otra combinación responde 409 `invalid_document_state`.

**Historial.** Cada cambio de estado y **cada recepción** guardan un evento (estado anterior, estado nuevo, quién,
cuándo, motivo y recepción). Dos recepciones parciales dan `authorized → partially_received` y
`partially_received → partially_received`. Editar el borrador no agrega evento. La recepción directa tiene un solo
evento, `null → received`.

**Ninguna orden mueve existencias** al crearse, editarse, autorizarse, cerrarse o cancelarse: solo las recepciones
(y la directa) registran entradas.

## Borrador y autorización

- La orden tiene un proveedor, un almacén destino (que fija la sucursal y el folio) y de 1 a 200 partidas, sin
  variantes repetidas. Cada partida guarda una **fotografía** del catálogo (SKU, nombres, unidad) al guardar el
  borrador; el detalle muestra si la variante o su producto están inactivos hoy.
- Al editar, el almacén solo puede cambiar por otro de la misma sucursal (el folio ya lleva su código).
- El borrador se guarda sin control de versión (la última edición gana). La **autorización** sí exige la versión que
  el autorizador revisó: si alguien editó en medio, 409 `purchase_order_changed` y hay que volver a revisarla.
- Al autorizar se revisa otra vez que el proveedor, el almacén, las variantes y sus productos sigan activos (409 con
  la partida) y se vuelve a fotografiar SKU, nombres y unidad. El costo, el descuento y el perfil de IVA de cada
  partida **no** se releen del catálogo: se autoriza lo que se capturó y se ve.
- Una variante desactivada **después** de autorizar se sigue recibiendo.

## Recepciones

- Se recibe una orden `authorized` o `partially_received`, una o varias veces. Cada recepción indica cuánto llega
  de cada partida (0 = nada; al menos una > 0) y no puede pasar de lo pendiente: **no hay excedentes** (409
  `receipt_exceeds_pending`). Lo que llegue de más va en una recepción directa.
- La recepción usa el costo autorizado de cada partida: quien recibe no captura ni ve costos si no tiene
  `inventory.read_costs` (recepción a ciegas).
- Cuando todas las partidas están completas, la orden queda `received`; si no, `partially_received`.
- **Cerrar** una orden parcialmente recibida guarda en cada partida `no recibido = pedida − recibida` y no ajusta
  importes ni costos de lo que ya entró.

### Recepción directa

`purchases.receive_direct` registra mercancía que llegó **sin orden**: crea una orden `received` con
`origin = direct`, sin autorización (`authorizedBy` nulo), y su recepción completa en un solo comando. **Evade la
autorización a propósito**: la tiene el Almacenista, que es quien recibe. Se compensa con el origen visible en la
orden, la auditoría `purchase_orders.received_direct` y el filtro "Recepciones directas" del listado
(`origin=direct`). Exige `inventory.read_costs`, porque se capturan costos.

## Cálculo de la compra

El costo se captura **sin IVA** y el IVA se suma por partida. Todo se calcula en el servidor con aritmética exacta y
redondeo al medio hacia arriba (`ROUND_HALF_UP`).

Por partida, con cantidad `q`, costo `c` (4 decimales), descuento y tasa `r` de su perfil de IVA:

| Importe | Regla |
| --- | --- |
| `G` | `q × c` exacto |
| Subtotal `S` | `redondear(G, 2)` |
| Descuento `D` | porcentaje: `redondear(S × p / 100, 2)` con `0 < p ≤ 100`; monto: el valor, con `0 < D ≤ S` |
| Neto `N` | `S − D` |
| IVA | `redondear(N × r, 2)` (IVA acreditable) |
| Total `T` | `N + IVA` |
| Costo al inventario `u` | `0.0000` si `N = 0.00`; si no, `redondear((G − D) / q, 4)` |

El documento suma `S`, `D`, IVA y `T` de sus partidas y muestra el desglose por tasa (base = Σ `N`, IVA = Σ IVA de
la partida; no se redondea de nuevo). El total debe ser mayor que 0.00 y ningún importe puede pasar de
9,999,999.99. Sin descuento, `u = c`. `q × u` puede diferir de `N` por redondeo; esa diferencia no se concilia.

**`u` = 0 con neto 0.00.** Una partida bonificada (descuento del 100 % o igual al subtotal) entra al inventario a
costo 0.0000. La fórmula `(G − D)/q` no lo garantiza porque `S` y `D` están en centavos y `G` no: si `S` redondeó
hacia arriba daría un costo negativo (P-G) y si redondeó hacia abajo dejaría valor con un neto de 0.00 (P-J).

Casos (los mismos que prueban la API y la app, `src/modules/purchases/domain/purchase-cases.json`):

| Caso | Partidas | Resultado |
| --- | --- | --- |
| P-A | 2 × 116.5000 IVA 16 % −10 %; 1.250 × 92.3333 IVA 0 %; 3 × 10.0000 IVA 8 % −1.00; 5 × 3.3333 exento | subtotal 395.09, descuento 24.30, IVA 35.87, total 406.66; `u` 104.8500, 92.3333, 9.6667, 3.3333 |
| P-B | 1 × 0.0300 y 1 × 0.0400, IVA 16 % | IVA 0.00 y 0.01; total 0.08 |
| P-C | 2 × 50.0000 al 100 % como única partida | 400 `invalid_purchase_total` |
| P-D | 5 × 15.0000 IVA 16 % −10 % | 75.00 / 7.50 / 67.50 / IVA 10.80 / 78.30; `u` 13.5000 |
| P-G | 1 × 0.0050 al 100 % + 1 × 10.0000 | subtotal 10.01, descuento 0.01, IVA 1.60, total 11.60; `u` 0.0000 y 10.0000 |
| P-I | 1 × 9999999.9999; o 3 × 10.0000 con descuento de 30.01 | 400 `purchase_amount_out_of_range`; 400 `invalid_discount` con `line` |
| P-J | 1 × 10.0040 al 100 % (o −10.00) + 1 × 10.0000 | subtotal 20.00, descuento 10.00, IVA 1.60, total 11.60; `u` 0.0000 y 10.0000 |

### Importes de cada recepción

Los importes de una recepción se calculan **acumulados** por partida: con `Sacum(Q) = redondear(Q × c, 2)` y el
descuento acumulado `Dacum(Q)` (porcentaje: `redondear(Sacum × p / 100, 2)`; monto: `redondear(D × Sacum / S, 2)`),
la recepción de `qᵣ` sobre `Q0` ya recibidas vale `Sᵣ = Sacum(Q0 + qᵣ) − Sacum(Q0)`, `Dᵣ` igual, `Nᵣ = Sᵣ − Dᵣ`, IVA
`redondear(Nᵣ × r, 2)` y `Tᵣ = Nᵣ + IVA`. Así ningún importe es negativo y la recepción que completa la partida
deja `Σ Sᵣ = S` y `Σ Dᵣ = D`. La suma del IVA de las recepciones puede diferir del de la orden por centavos.

| Caso | Partida | Recepciones |
| --- | --- | --- |
| P-E | 3 × 10.0000 IVA 8 % −1.00 | 1 pza: 10.00 / 0.33 / 9.67 / 0.77 / 10.44; 2 pza: 20.00 / 0.67 / 19.33 / 1.55 / 20.88 |
| P-F | 4 × 0.0050 IVA 16 % | cuatro de 1 pza: subtotal 0.01, 0.00, 0.01, 0.00 (Σ 0.02); una recepción puede sumar 0.00 |
| P-H | la de P-D en 2 y 3 pza | 30.00 / 3.00 / 27.00 / 4.32 / 31.32 y 45.00 / 4.50 / 40.50 / 6.48 / 46.98 (Σ IVA 10.80) |

## Costo promedio y ventas en negativo

Cada partida recibida entra al inventario como movimiento `purchase_receipt` al costo `u` (sin IVA) y recalcula el
promedio con la regla de [`inventario.md`](inventario.md) (`redondear((Q·P + q·u)/(Q + q), 4)`; sobre existencia ≤ 0
el promedio pasa a `u`). Como entrada con costo del documento, **resuelve las ventas pendientes de costo** (FIFO), igual
que una existencia inicial:

- **C1:** 10 a 12.0000 + 5 a 15.0000 IVA 16 % → **13.0000** (el IVA no entra al costo).
- **C2:** 10 a 12.0000 + P-D (`u` 13.5000) → **12.5000**.
- **C3:** −2 sin promedio (venta pendiente de costo) + 5 a 12.0000 → 3 a 12.0000; la venta queda resuelta a 24.00
  por la recepción.
- **C4:** −2 a 12.0000 (la venta salió con costo provisional) + 5 a 15.0000 → 3 a 15.0000; nada que resolver.
- **C5 (bonificación sobre negativo):** −2 sin promedio + 2 pza bonificadas (`u` 0.0000, en una orden con otra
  partida de total > 0) → 0 pza a 0.0000 y la venta queda **resuelta a 0.00** de costo: la mercancía regalada repuso
  lo vendido. Es el comportamiento esperado, no un error.

## Contado, crédito y vencimiento

- Cada recepción guarda su condición de pago: **contado** o **crédito** con días (1–365). Si no se indica, crédito
  con los días del proveedor si tiene, si no contado.
- La **fecha de negocio** de la recepción es la de Ciudad de México. La fecha de la factura no puede ser posterior.
- Vencimiento (solo crédito) = fecha de la factura, o la de la recepción si no hay factura, + días naturales.
  Ejemplos: factura 2026-12-20 + 30 → 2027-01-19; sin factura, recibida 2026-12-31 + 15 → 2027-01-15.
- Filtros del listado: **vencida** si alguna recepción a crédito vence antes de `asOf`; **por vencer** si vence
  entre `asOf` y `asOf + días` (7 por defecto). No miran el estado de pago: hoy toda recepción queda `pending`
  hasta que exista cuentas por pagar.

## Folios

- Orden: `OC-<SUCURSAL>-000001`, por sucursal del almacén destino, asignado al **crear** el borrador.
- Recepción: `RC-<SUCURSAL>-000001`, por sucursal, uno por recepción. La directa consume un folio de cada uno.
- Una operación que falla no consume folio. Dos altas simultáneas en la misma sucursal reciben folios consecutivos.

## Facturas del proveedor

El folio de la factura es opcional (1–40 caracteres) y **único por proveedor** sin distinguir mayúsculas: registrar
otra vez la misma factura del mismo proveedor responde 409 `duplicate_supplier_invoice` con el folio de la recepción
que ya la tiene. Proveedores distintos pueden tener el mismo folio; las recepciones sin factura no chocan.

## Permisos

| Permiso | Para qué | Adm | Ger | Alm | Caj |
| --- | --- | :-: | :-: | :-: | :-: |
| `suppliers.read` | Ver y buscar proveedores y sus contactos | ✔ | ✔ | ✔ | |
| `suppliers.manage` | Alta, edición, desactivar y reactivar proveedores | ✔ | ✔ | | |
| `purchases.read` | Ver órdenes, recepciones e historial | ✔ | ✔ | ✔ | |
| `purchases.create` | Crear y editar borradores | ✔ | ✔ | ✔ | |
| `purchases.approve` | Autorizar órdenes | ✔ | ✔ | | |
| `purchases.receive` | Recibir órdenes autorizadas | ✔ | ✔ | ✔ | |
| `purchases.receive_direct` | Recepciones directas sin orden | ✔ | ✔ | ✔ | |
| `purchases.cancel` | Cancelar y cerrar órdenes | ✔ | ✔ | | |
| `inventory.read_costs` | Ver y capturar costos de inventario y de compras | ✔ | ✔ | ✔ | |

- No hay `purchases.read_costs`: el costo de compra es el que entra al promedio, así que se protege con
  `inventory.read_costs`. Sin él, las respuestas omiten costos, descuentos, IVA e importes; crear, editar, autorizar
  y la directa responden 403.
- Todo rol con algún comando de compras tiene `purchases.read` (los comandos responden el detalle de la orden).
- `purchases.cancel` cubre cancelar y cerrar.
- El Cajero no tiene ningún permiso de compras ni de proveedores.
- Desactivar un almacén destino de órdenes autorizadas o parcialmente recibidas responde 409
  `warehouse_has_open_purchase_orders`.
