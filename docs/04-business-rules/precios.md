# Precios

Cada variante tiene a lo sumo un precio vigente, con IVA incluido (ver [iva.md](iva.md)). Una variante puede
no tener precio ("sin precio"): el Almacenista da de alta productos sin precio y el Gerente o el Administrador
lo fija después. Fijar o cambiar precios y el perfil de IVA exige `prices.update`.

## Historial (tabla `product_prices`)

Los precios no se editan: cada cambio **cierra** la fila vigente y **abre** una nueva.

- Cada fila guarda `price`, `tax_profile`, `tax_rate`, `base`, `tax`, `reason`, `valid_from`, `valid_to` y
  `created_by` (quién lo cambió; `NULL` en los precios del seed).
- La vigente tiene `valid_to IS NULL`. El índice único parcial `product_prices_one_current_key (variant_id)
  WHERE valid_to IS NULL` garantiza que no haya dos.
- `reason`: `initial` (primer precio), `price_changed` (cambio de precio) o `tax_profile_changed` (cambio del
  perfil de IVA del producto).

`PUT /variants/:id/price` (`PricesService.setPrice`), dentro de una transacción:

1. Bloquea la variante (`SELECT … FOR UPDATE`) y, **después** del bloqueo, lee el perfil de IVA del producto.
   Así un cambio de perfil ya confirmado siempre se ve, y uno en curso espera y reprecia con el precio nuevo.
2. Si el precio vigente tiene el mismo precio y el mismo perfil, no hace nada (200, sin fila nueva ni
   auditoría).
3. Con un solo instante `now`: pone `valid_to = now` en la vigente y crea la nueva con `valid_from = now` y el
   desglose de `computeBreakdown`.
4. Audita `prices.changed` con el precio, el perfil y la tasa de antes (`null` si no tenía) y de después.

Dos cambios simultáneos de la misma variante se serializan por el bloqueo: al final hay exactamente una fila
vigente. `GET /variants/:id/prices` devuelve el historial del más nuevo al más viejo (`valid_from DESC, id DESC`).

## Cambio de perfil de IVA

`PATCH /products/:id` con un `taxProfile` distinto del actual:

1. Bloquea el producto y cambia `tax_profile`.
2. Para cada variante del producto (activas e inactivas), en orden de `id`: la bloquea, lee su precio vigente
   después del bloqueo y, si tiene, abre una fila nueva con el **mismo precio final**, la tasa nueva y el
   desglose recalculado (`reason = tax_profile_changed`).
3. Audita `products.tax_profile_changed` con `{ before, after, repricedVariants }`.

Ejemplo: 116.00 con `IVA_16` (base 100.00, IVA 16.00) pasa a `IVA_0` como 116.00 (base 116.00, IVA 0.00). El
cliente sigue pagando lo mismo; cambia el desglose. La fila anterior queda en el historial con su desglose.

## Precio en la fecha X

Una fila estuvo vigente en el instante `X` si `valid_from <= X AND (valid_to IS NULL OR valid_to > X)`. Como
cada cambio cierra y abre con el mismo instante, hay a lo sumo una fila por variante para cualquier `X`.

```sql
SELECT pv.sku, pp.price, pp.base, pp.tax, pp.tax_profile, pp.tax_rate, pp.reason
FROM product_prices pp
JOIN product_variants pv
  ON pv.organization_id = pp.organization_id AND pv.id = pp.variant_id
WHERE pp.organization_id = $1::uuid
  AND pp.variant_id = $2::uuid
  AND pp.valid_from <= $3::timestamptz
  AND (pp.valid_to IS NULL OR pp.valid_to > $3::timestamptz);
```

Sin `$2` (todas las variantes de la organización) da la lista de precios de ese momento. El índice
`(organization_id, variant_id, valid_from DESC)` cubre la consulta.

## Precio por organización

El precio es de la **organización**, no de la sucursal: todas las sucursales venden la variante al mismo
precio. No hay listas de precios, mayoreo, promociones, descuentos ni precios programados a futuro en esta fase.

Cuando se agreguen listas de precios (por ejemplo mayoreo) o precios por sucursal, `product_prices` recibirá
`price_list_id` (y/o `branch_id`) con un valor por defecto para las filas existentes, y el único parcial pasará a
`(variant_id, price_list_id) WHERE valid_to IS NULL`. Nada del modelo actual lo impide.
