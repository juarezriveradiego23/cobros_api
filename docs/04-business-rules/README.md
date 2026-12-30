# 04 - Reglas de negocio

Reglas que la API aplica y que el front y los módulos siguientes deben respetar.

- [PIN y bloqueo](pin-y-bloqueo.md): política del PIN, intentos fallidos, bloqueo, restablecimiento y
  límites de peticiones (rate limiting).
- [Roles y permisos](roles-y-permisos.md): convención de permisos, matriz de los roles de sistema,
  regla anti-escalada y "siempre queda un administrador".
- [Impuestos por producto](iva.md): perfiles de IVA (16 %, 8 %, 0 %, exento), precio con IVA incluido, cálculo
  de la base y redondeo, IEPS deshabilitado.
- [Precios](precios.md): historial de precios, cambio de perfil de IVA, "precio en la fecha X" y precio por
  organización.
- [Catálogo](catalogo.md): variantes y atributos, SKU, códigos de barras y EAN-13 interno, unidades,
  categorías y límites.
- [Inventario](inventario.md): libro y saldo, precisión por unidad, costo promedio ponderado y redondeo,
  existencias negativas por ventas (N1 a N11), reservas, almacenes, ajustes y conteo, transferencias y faltantes,
  mínimos, unidad bloqueada y lotes deshabilitados.
- [Ventas](ventas.md): cálculo con IVA incluido y prorrateo (casos A a L), descuentos, límite y autorización de
  supervisor, formas de pago y pagos combinados, transferencias pendientes y rechazadas, cancelaciones, folios y
  contenido del ticket.
- [Caja](caja.md): cajas, sesiones, entradas y retiros, fórmula del efectivo esperado (ejemplo de RF-11), cierre y
  corte.
- [Compras](compras.md): proveedores y RFC, estados de la orden, autorización, recepciones parciales, recepción
  directa, cálculo con IVA sobre el costo (casos P-A a P-J), importes de cada recepción, costo promedio y ventas en
  negativo (C1 a C5), contado y crédito, vencimientos, folios, facturas duplicadas y matriz de permisos.
