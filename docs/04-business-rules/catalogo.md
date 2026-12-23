# Catálogo

Reglas de productos, variantes, códigos de barras, unidades y categorías. El contrato HTTP está en
[`../03-api/catalogo.md`](../03-api/catalogo.md); los precios en [precios.md](precios.md) y los impuestos en
[iva.md](iva.md).

## Productos y variantes

- Un producto tiene nombre, descripción, categoría y marca opcionales, una unidad de medida, un perfil de IVA,
  claves SAT opcionales (`satProductKey` de 8 dígitos y `satUnitKey` de hasta 3 letras o dígitos) e imágenes.
- Lo que se vende es la **variante**: cada una tiene su SKU, sus atributos, su precio y sus códigos de barras.
  Todo producto tiene al menos una.
- Alta sin `variants`: se crea una variante `Única` sin atributos.
- **Atributos**: de 0 a 5 pares `{ name, value }` (1–40 caracteres cada uno, con trim), por ejemplo
  `talla = M` y `color = Blanco`. Los nombres no se repiten en una variante (sin distinguir mayúsculas). Se
  guardan en el orden recibido. No hay catálogo de atributos.
- **Nombre por defecto** de una variante que no trae `name`:
  - con atributos: sus valores unidos con `" / "` (`M / Blanco`), hasta 80 caracteres;
  - sin atributos y única en la petición: `Única`;
  - sin atributos y con varias en la petición: `Variante 1`, `Variante 2`, … en el orden de la petición;
  - alta posterior (`POST /products/:id/variants`) sin nombre ni atributos: `Variante N`, con N = número de
    variantes del producto (activas e inactivas) + 1.
- Las variantes se guardan en el orden de la petición; el detalle las devuelve en ese orden y `primarySku` es
  el de la primera activa.
- Desactivar el producto no toca sus variantes. No se puede desactivar la última variante activa (409
  `last_active_variant`). Productos y variantes no se borran: se desactivan y se reactivan.
- El Almacenista crea y edita productos, variantes y códigos, pero no fija precio ni perfil de IVA ni
  desactiva (ver [roles-y-permisos.md](roles-y-permisos.md)).

## SKU

- Texto `^[A-Za-z0-9._-]{1,40}$`, con trim. Se guarda con la capitalización recibida, pero es **único por
  organización sin distinguir mayúsculas** (`citext`), también contra variantes inactivas: `abc` y `ABC` chocan
  (409 `sku_taken`). El mismo SKU en otra organización se acepta.
- Si no se captura, se genera `SKU-` + un número de 6 dígitos como mínimo (`SKU-000001`), de una secuencia por
  organización, saltando los que ya existan y los que vienen capturados en otras variantes de la misma
  petición.
- Dos variantes de la misma petición con el mismo SKU (sin distinguir mayúsculas) → 400 `validation_failed`.

## Códigos de barras

- Texto `^[A-Za-z0-9.-]{4,32}$`, con trim. No se valida el dígito verificador de los capturados. De 0 a 10 por
  variante (409 `too_many_barcodes`) y únicos por organización (409 `barcode_taken`).
- **Mayúsculas**: los códigos se guardan y se comparan **tal como se capturan**. EAN y UPC son numéricos, pero
  Code 128 distingue mayúsculas y un lector USB escribe el valor exacto. `ABC-1` y `abc-1` son códigos
  distintos y pueden estar en variantes distintas; `GET /products/by-barcode/:code` busca exacto. Solo el
  listado de administración (`GET /products?search=`) busca por prefijo sin distinguir mayúsculas, porque ahí es
  una búsqueda de texto.
- **Principal**: cada variante con códigos tiene exactamente uno principal. El primero que se agrega lo es; con
  `isPrimary: true` el nuevo pasa a serlo. Al quitar el principal, pasa a principal el restante más antiguo.
- **EAN-13 interno**: `POST /variants/:id/barcodes/generate` (o `generateBarcode: true` en el alta) genera
  `20` + un número de 10 dígitos de una secuencia por organización + el dígito verificador EAN-13 (pesos 1, 3,
  1, 3… desde la izquierda; `(10 - suma % 10) % 10`). El primero es `2000000000015`. El prefijo `20` es de
  circulación restringida de GS1 (uso interno de la tienda); no se usan `21`–`29` porque las básculas los suelen
  usar para etiquetas de peso o precio variable. Se saltan los que ya existan. Pasado 9 999 999 999 → 409
  `barcode_sequence_exhausted`.
- Diez generaciones simultáneas en la misma organización dan diez códigos distintos: la fila de la secuencia se
  bloquea hasta el commit.

## Unidades de medida

- `code` `^[a-z0-9_-]{1,16}$` (trim y minúsculas), único por organización (409 `unit_code_taken`) y **no
  editable** después del alta. `name` 1–40, `symbol` 1–10, `satUnitKey` opcional (`^[A-Z0-9]{1,3}$`).
- `allowsFraction` y `precision` (decimales permitidos en la cantidad, 0–3) van juntos: con fracción la
  precisión es 1–3; sin fracción es 0 (400 `validation_failed`, y una CHECK en la base).
- La precisión todavía no se aplica a nada: la usarán inventario y ventas al capturar cantidades (por ejemplo
  `1.250 kg`).
- El seed crea en cada organización (sin pisar las que ya existan):

  | code | name | symbol | Fracción | Precisión | satUnitKey |
  | --- | --- | --- | :-: | :-: | --- |
  | `pza` | Pieza | pza | no | 0 | H87 |
  | `kg` | Kilogramo | kg | sí | 3 | KGM |
  | `g` | Gramo | g | no | 0 | GRM |
  | `l` | Litro | l | sí | 3 | LTR |
  | `ml` | Mililitro | ml | no | 0 | MLT |
  | `m` | Metro | m | sí | 3 | MTR |
  | `caja` | Caja | caja | no | 0 | XBX |
  | `paq` | Paquete | paq | no | 0 | XPK |

## Categorías y marcas

- Categoría: nombre 1–60 y padre opcional. Hasta **3 niveles** (la raíz es el nivel 1). El nombre no se repite
  entre hermanas ni entre raíces, sin distinguir mayúsculas (409 `category_name_taken`).
- No se permiten ciclos ni pasar de 3 niveles al mover una categoría con sus subcategorías (400
  `invalid_category_parent`). Las escrituras de categorías de una organización se serializan con un bloqueo
  consultivo de PostgreSQL.
- Desactivar una categoría **no cambia a sus hijas**. Una hija activa de un padre inactivo se puede seguir
  asignando a productos, pero no se le pueden crear hijas nuevas ni mover otras bajo el padre inactivo (400
  `invalid_category_parent`). Reactivar el padre tampoco cambia a las hijas.
- `path` es la ruta de la raíz a la categoría unida con `" › "` (`Bebidas › Refrescos`).
- Marca: nombre 1–60, único por organización sin distinguir mayúsculas (409 `brand_name_taken`).
- Asignar a un producto una categoría, marca o unidad inactiva o de otra organización → 400 `invalid_category` /
  `invalid_brand` / `invalid_unit`. Conservar la que ya tiene aunque se haya desactivado es válido.

## Búsqueda

- El nombre se busca sin distinguir acentos ni mayúsculas: se guarda normalizado en `search_name` (sin marcas
  diacríticas, en minúsculas y con espacios simples) con un índice trigram. "jamon" encuentra "Jamón"; "pina"
  encuentra "Piña".
- SKU y código de barras se buscan exacto o por prefijo, sin distinguir mayúsculas.
- `%` y `_` en el término se buscan como texto.
- El filtro por categoría incluye todas sus subcategorías, activas o no.

## Límites

| Límite | Valor | Error |
| --- | --: | --- |
| Variantes por producto | 50 | 409 `too_many_variants` (400 si vienen más de 50 en el alta) |
| Atributos por variante | 5 | 400 `validation_failed` |
| Códigos por variante | 10 | 409 `too_many_barcodes` (400 si el alta pide más) |
| Imágenes por producto | 10 | 409 `too_many_images` |
| Tamaño de imagen | `IMAGE_MAX_BYTES` (5 MB) | 413 `image_too_large` |
| Niveles de categoría | 3 | 400 `invalid_category_parent` |
| Precio | 0.01 – 9 999 999.99 | 400 `validation_failed` |

## Imágenes

JPEG, PNG o WebP (por firma), hasta 10 por producto, una principal. Se guardan en S3/MinIO y se leen solo por
la API con token. Detalle en [`../02-architecture/almacenamiento.md`](../02-architecture/almacenamiento.md).

## Auditoría

Se audita en `audit_logs`, dentro de la misma transacción: `products.created`, `.updated`,
`.tax_profile_changed`, `.deactivated`, `.reactivated`; `product_variants.created`, `.updated`, `.deactivated`,
`.reactivated`; `prices.changed` (también el precio inicial, con `before: null`); `barcodes.added`,
`.generated`, `.removed`, `.primary_changed`; `product_images.uploaded`, `.removed`, `.reordered`,
`.primary_changed`; y las altas, ediciones y cambios de estado de categorías, marcas y unidades. La metadata
nunca lleva claves de objeto, URLs ni cuerpos de petición. Lo que crea el seed no se audita.
