# 07 - Manual de usuario

Manual de uso de la plataforma para el usuario final, por módulo. Las reglas completas están en
[`../04-business-rules/`](../04-business-rules/README.md).

## Manual breve del cajero

Para vender necesitas una **caja abierta** a tu nombre. Todo lo que cobras queda en esa caja hasta que la cierras.

### 1. Abrir caja

1. Inicia sesión con tu organización, tu usuario y tu PIN.
2. Entra a **Caja**, elige la caja (por ejemplo "Caja 1") y escribe el **fondo inicial**: el efectivo con el que
   empiezas para dar cambio (puede ser 0).
3. Pulsa **Abrir caja**. Solo puedes tener una caja abierta, y una caja solo la puede tener abierta una persona.

### 2. Vender

1. Entra a **Punto de venta**. Escanea el código de barras o escribe el SKU y pulsa Enter; si escribes un nombre,
   elige el producto de la lista.
2. Ajusta la cantidad de cada partida (en productos por kilo, con decimales: `0.500`).
3. Si hace falta, aplica un descuento a una partida o a toda la venta (porcentaje o monto). Hasta el **10 %** lo
   puedes dar tú; más que eso necesita que un gerente escriba su usuario y PIN en tu pantalla.
4. "Sin existencia registrada" es solo un aviso: la venta se puede hacer y el almacén captura la entrada después.
   Un producto "Sin precio" no se puede vender.
5. El total ya incluye IVA.

### 3. Cobrar

1. Pulsa **Cobrar** (o F9).
2. Agrega uno o más pagos: **Efectivo** (lo que te entrega el cliente; la app calcula el cambio), **Tarjeta** (captura
   solo el número de autorización del voucher, nunca el número de la tarjeta) o **Transferencia** (la clave de
   rastreo). Puedes combinar, por ejemplo tarjeta 200.00 y efectivo 100.00 en una venta de 252.40: el cambio es 47.60.
3. Pulsa **Confirmar cobro**. Si se va la red, vuelve a intentarlo: la venta no se duplica.
4. Una transferencia queda "pendiente de verificar" hasta que un gerente confirme que llegó.

### 4. Compartir el ticket

En **Venta terminada** puedes **Descargar PDF**, **Compartir** (WhatsApp, correo u otra app del teléfono) o enviarlo
por **WhatsApp** a un número. El ticket no es un comprobante fiscal. Para volver a enviarlo después, búscalo en
**Ventas** (solo ves tus propias ventas).

### 5. Cancelar una venta

1. Abre la venta en **Ventas** y pulsa **Cancelar**. Solo se puede mientras tu caja siga abierta.
2. Escribe el motivo. Como cajero, un gerente debe escribir su usuario y PIN para autorizarlo.
3. Los productos regresan al almacén y el efectivo de la venta sale de tu caja (devuélveselo al cliente). Si se pagó
   con tarjeta, anula también el cargo en la terminal.

### 6. Entradas y retiros de efectivo

En **Caja** registra cada **entrada** (por ejemplo, más cambio) y cada **retiro** (por ejemplo, un depósito al banco)
con su motivo. No puedes retirar más del efectivo que debería haber en la caja.

### 7. Cerrar caja

1. Cuenta el efectivo de la caja y pulsa **Cerrar caja**.
2. Escribe el **contado**. La app muestra el **esperado** (fondo + efectivo de las ventas − cancelaciones + entradas −
   retiros) y la diferencia: "Faltante" si contaste menos, "Sobrante" si contaste más. Agrega una nota si hace falta.
3. Confirma. Ve el **corte** (ventas, formas de pago, efectivo y diferencia) y descárgalo o compártelo en PDF.
4. Una caja cerrada no se reabre: para seguir vendiendo, abre otra sesión.

Si te vas sin cerrar, un gerente puede cerrar tu caja con un motivo.

## Manual breve de compras

Una **orden de compra** es lo que le pides a un proveedor. El Almacenista la captura, un Gerente o Administrador la
**autoriza** y, cuando llega la mercancía, el Almacenista la **recibe**: en ese momento suben las existencias. Los
costos se capturan **sin IVA**; el IVA se muestra aparte y no entra al costo del producto.

| Quién | Puede |
| --- | --- |
| Almacenista | Ver proveedores; crear y editar órdenes en borrador; recibir; recepción directa; PDF y WhatsApp |
| Gerente y Administrador | Todo lo anterior, más dar de alta y editar proveedores, autorizar, cerrar y cancelar órdenes |
| Cajero | Nada de compras |

### 1. Dar de alta un proveedor

1. Entra a **Proveedores** y pulsa **Nuevo proveedor** (solo Gerente o Administrador).
2. Escribe la **razón social**; lo demás es opcional: nombre comercial, **RFC** (12 caracteres para persona moral,
   13 para persona física; se guarda en mayúsculas), teléfono, correo, dirección, **días de crédito** (0 = de
   contado) y notas.
3. Agrega sus contactos con **Agregar contacto** (nombre, puesto, teléfono y correo; hasta 10).
4. Pulsa **Guardar**. Un RFC repetido en tu organización no se acepta. Un proveedor que ya no usas se
   **desactiva** (no se borra): deja de aparecer al crear órdenes, pero sus órdenes autorizadas se siguen
   recibiendo.

### 2. Crear una orden de compra

1. Entra a **Compras** y pulsa **Nueva orden**.
2. Pulsa **Elegir proveedor** y búscalo por nombre o RFC; elige el **almacén destino** donde llegará la mercancía.
3. Pulsa **Agregar partida**, busca el producto por SKU o nombre y captura la **cantidad** y el **costo sin IVA**.
   Si el proveedor te da descuento, elige porcentaje o monto en la partida. La tasa de IVA viene del producto y se
   puede cambiar.
4. Abajo ves el subtotal, el descuento, el IVA por tasa y el total. Pulsa **Guardar**: la orden queda en
   **Borrador** con su folio (`OC-MATRIZ-000002`, por ejemplo). Mientras siga en borrador la puedes **Editar**.

### 3. Autorizar la orden

1. El Gerente o Administrador abre la orden en **Compras** y revisa partidas, costos y total.
2. Pulsa **Autorizar** y confirma. Si alguien editó la orden mientras la revisabas, la app avisa y recarga: revísala
   otra vez antes de autorizar.
3. Una orden autorizada ya no se edita. Si hay que cambiarla, se **cancela** con un motivo y se crea otra.

### 4. Recibir la mercancía

1. Abre la orden autorizada y pulsa **Recibir**. Cada partida trae lo que falta por llegar; corrígelo si llegó menos.
2. Si traes la factura, captura su **folio** y fecha, y elige **Contado** o **Crédito** (con crédito, la app calcula
   el vencimiento con los días del proveedor).
3. Pulsa **Confirmar recepción** y confirma. Las existencias suben y el kardex muestra "Recepción de compra" con el
   folio `RC-…` y su orden. Si llegó solo una parte, la orden queda **Parcialmente recibida** y la puedes volver a
   recibir cuando llegue el resto. Si se va la red, vuelve a intentarlo: la recepción no se duplica.
4. Si el proveedor ya no enviará lo que falta, el Gerente **cierra** la orden con un motivo; lo pendiente queda como
   no recibido.

### 5. Recepción directa (sin orden previa)

Para mercancía que llegó sin orden (por ejemplo, una compra urgente en mostrador):

1. En **Compras** pulsa **Recepción directa**.
2. Elige proveedor y almacén, agrega las partidas con cantidad y costo sin IVA, y captura la factura y si es de
   contado o a crédito.
3. Pulsa **Registrar recepción** y confirma. Se crea una orden ya **Recibida** (con la etiqueta "Recepción directa"
   y sin autorizador) y las existencias suben de inmediato. El filtro **Recepciones directas** de la lista las
   muestra.

### 6. Mandar la orden por WhatsApp

1. Abre la orden en **Compras**.
2. **Enviar por WhatsApp** propone el teléfono del proveedor y el de cada contacto; elige uno (o escribe otro) y se
   abre WhatsApp con el resumen de la orden: folio, partidas, cantidades y total.
3. Para mandar el documento completo usa **Compartir** (elige WhatsApp en el teléfono) o **Descargar PDF** y
   adjúntalo; **Imprimir** abre la impresión si tu equipo tiene impresora. El PDF es `orden-compra-<FOLIO>.pdf`,
   en tamaño carta. Un borrador sale marcado como "BORRADOR" y una orden cancelada como "CANCELADA".
