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
