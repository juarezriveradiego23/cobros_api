# Impuestos por producto

Cada producto tiene un **perfil de IVA** y todos sus precios se capturan y se muestran **con IVA incluido**.
País: México. Fuente: `src/modules/catalog/domain/tax.ts` (API) y `lib/features/catalog/domain/tax.dart`
(Flutter), con las mismas pruebas.

## Perfiles

| Perfil (`taxProfile`) | Tasa | Uso |
| --- | --: | --- |
| `IVA_16` (defecto) | 16 % | Tasa general |
| `IVA_8` | 8 % | Región fronteriza (estímulo fiscal) |
| `IVA_0` | 0 % | Productos gravados a tasa 0 % (alimentos básicos, medicinas, …) |
| `EXENTO` | — (0) | Actos exentos de IVA (libros, periódicos, …) |

- El perfil es un enum de PostgreSQL (`tax_profile`). La tasa vive en el código (`TAX_RATES`) y **se copia en
  cada fila de precio** (`product_prices.tax_rate`), así el historial conserva la tasa que se aplicó aunque una
  ley futura la cambie.
- **0 % y exento no son lo mismo.** Dan el mismo importe (IVA 0.00), pero se guardan distintos porque el CFDI
  los declara distinto: un producto a tasa 0 % lleva IVA trasladado con tasa 0.000000; uno exento se declara
  como exento, sin tasa.
- Cambiar el perfil de un producto exige `prices.update` y reprecia sus variantes conservando el precio final
  (ver [precios.md](precios.md)).

## Cálculo de la base y del IVA

Con `precio` ya validado (texto, mayor que 0, a lo sumo 2 decimales) y `tasa` del perfil:

- Si la tasa es 0 (`IVA_0`, `EXENTO`): `base = precio` e `iva = 0.00`.
- Si no: `base = precio / (1 + tasa)` redondeada a **2 decimales, mitad hacia arriba** (`ROUND_HALF_UP`), e
  `iva = precio - base`. Así `base + iva` siempre da el precio capturado.
- Los importes son `Decimal` (Prisma `Decimal`, columnas `@db.Decimal(14, 2)`; `decimal` en Dart), nunca
  `number`/`Float`/`double`. Con precios de hasta 9 999 999.99, los 20 dígitos significativos de decimal.js
  sobran para que el cociente no afecte el redondeo.
- La base de datos lo respalda con CHECK: `base + tax = price` y tasa acorde al perfil.

Ejemplos (los mismos casos están en `tax.spec.ts`, en una e2e por tasa y en `tax_test.dart`):

| Perfil | Precio | Base | IVA |
| --- | --: | --: | --: |
| IVA_16 | 116.00 | 100.00 | 16.00 |
| IVA_16 | 99.90 | 86.12 | 13.78 |
| IVA_16 | 10.00 | 8.62 | 1.38 |
| IVA_16 | 1.00 | 0.86 | 0.14 |
| IVA_16 | 0.05 | 0.04 | 0.01 |
| IVA_16 | 0.01 | 0.01 | 0.00 |
| IVA_16 | 9999999.99 | 8620689.65 | 1379310.34 |
| IVA_8 | 108.00 | 100.00 | 8.00 |
| IVA_8 | 99.90 | 92.50 | 7.40 |
| IVA_8 | 10.00 | 9.26 | 0.74 |
| IVA_8 | 33.33 | 30.86 | 2.47 |
| IVA_8 | 0.05 | 0.05 | 0.00 |
| IVA_0 | 99.90 | 99.90 | 0.00 |
| EXENTO | 99.90 | 99.90 | 0.00 |

En la API, `taxRate` sale como texto con 2 decimales (`"0.16"`, `"0.08"`, `"0.00"`) y los importes con 2
decimales (`"86.12"`).

## IEPS (deshabilitado)

La tabla `products` tiene `ieps_factor` (`tasa` o `cuota`) e `ieps_value`, previstos para el IEPS, pero en esta
fase están deshabilitados: siempre son `NULL`, ninguna ruta los lee ni los escribe y mandarlos en un cuerpo
(`iepsFactor`, `iepsValue`) responde 400 `validation_failed`. Una CHECK exige que los dos vayan juntos y que el
valor no sea negativo, para cuando se habilite.
