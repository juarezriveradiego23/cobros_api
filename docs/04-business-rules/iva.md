# IVA

Regla para el catálogo y las ventas (todavía no hay endpoints que la usen).

- Los precios se capturan y se muestran **con IVA incluido**.
- País: México. Tasa general: **16 %**.
- La base se obtiene del precio: `base = precio / 1.16`.
- El IVA es la diferencia: `iva = precio - base`. Así `base + iva` siempre da el precio capturado.
- Los importes se redondean a **2 decimales** con `Decimal` (Prisma `Decimal`, columnas `@db.Decimal(14, 2)`),
  nunca con `number`/`Float`. Se redondea la base y el IVA sale por diferencia.

Ejemplos:

| Precio con IVA | Base | IVA |
| --: | --: | --: |
| 116.00 | 100.00 | 16.00 |
| 99.90 | 86.12 | 13.78 |
| 10.00 | 8.62 | 1.38 |

Todavía no hay tabla de configuración por organización (`organization_settings`). Dónde se guarda la tasa se
decide con el módulo de catálogo.
