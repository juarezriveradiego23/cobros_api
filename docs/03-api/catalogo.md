# Catálogo de productos

Contrato de los endpoints del catálogo: productos, variantes, precios, códigos de barras, imágenes,
categorías, marcas y unidades. Prefijo de todas las rutas: `/api/v1`. Swagger los muestra con la etiqueta
`catalog` en `http://localhost:3000/api/docs`.

Las reglas de negocio están en `../04-business-rules/`: [impuestos](../04-business-rules/iva.md),
[precios](../04-business-rules/precios.md), [catálogo](../04-business-rules/catalogo.md) y
[roles y permisos](../04-business-rules/roles-y-permisos.md). El almacenamiento de imágenes está en
[`../02-architecture/almacenamiento.md`](../02-architecture/almacenamiento.md).

## Reglas generales

- Todas las rutas piden `Authorization: Bearer <accessToken>` y declaran un permiso. Sin token → 401; sin el
  permiso → 403 `permission_denied`.
- La organización sale del token. Ningún cuerpo ni query acepta `organizationId` (400). Un id de otra
  organización responde 404, igual que uno inexistente.
- Los ids en la ruta son UUID; si no, 400 `validation_failed`.
- Campos no declarados en el DTO → 400 `validation_failed`. Por eso `organizationId`, `iepsFactor` e
  `iepsValue` dan 400: el IEPS está previsto en la base pero deshabilitado.
- Formato de error, igual que en `auth.md`:
  ```json
  { "statusCode": 409, "message": "Ya existe una variante con ese SKU en la organización", "error": "Conflict", "errorCode": "sku_taken" }
  ```
  Los 400 de validación traen `message` como lista: `{ "message": ["price debe ser un importe …"], "errorCode": "validation_failed" }`.
- **Dinero.** Los importes viajan como texto, nunca como número JSON. Entrada: `^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$`
  y mayor que 0, es decir de `0.01` a `9999999.99` con 0, 1 o 2 decimales (`"100"`, `"99.9"` y `"99.90"` se
  aceptan; `"10.001"`, `"0"`, `"-1.00"`, `"01.00"` y `99.9` como número dan 400). Salida: siempre 2 decimales
  (`"99.90"`). `taxRate` sale como `"0.16"`, `"0.08"` o `"0.00"`.
- Las respuestas nunca incluyen `searchName`, `iepsFactor`, `iepsValue`, `objectKey` ni `organizationId`.
- Desactivar y reactivar son `POST` que responden 200 y son idempotentes: si ya estaba en ese estado no cambia
  nada ni se audita.
- Las sub-operaciones de variante devuelven la `Variant` completa y las de imágenes la lista completa de
  imágenes, para no tener que volver a pedir el detalle.

## Endpoints

"Extra" = permiso que el servicio exige además del de la ruta, según los campos que trae la petición.

| Método y ruta | Permiso | Extra | Entrada | 2xx | Errores propios |
| --- | --- | --- | --- | --- | --- |
| `GET /products` | `products.read` | — | query `ListProductsQuery` | 200 `ProductPage` | 400 |
| `GET /products/by-barcode/:code` | `products.read` | — | `code` en la ruta | 200 `BarcodeLookup` | 404 `barcode_not_found` |
| `GET /products/:id` | `products.read` | — | — | 200 `ProductDetail` | 404 `product_not_found` |
| `POST /products` | `products.create` | `prices.update` si trae `taxProfile` o algún `variants[].price` | `CreateProductDto` | 201 `ProductDetail` | 400 `invalid_unit` / `invalid_category` / `invalid_brand` · 409 `sku_taken` / `barcode_taken` / `barcode_sequence_exhausted` |
| `PATCH /products/:id` | `products.update` | `prices.update` si trae `taxProfile` | `UpdateProductDto` | 200 `ProductDetail` | 400 `invalid_*` · 404 |
| `POST /products/:id/deactivate` · `/reactivate` | `products.deactivate` | — | — | 200 `ProductDetail` | 404 |
| `POST /products/:id/variants` | `products.update` | `prices.update` si trae `price` | `CreateVariantDto` | 201 `Variant` | 404 · 409 `too_many_variants` / `sku_taken` / `barcode_taken` |
| `PATCH /variants/:id` | `products.update` | — | `UpdateVariantDto` | 200 `Variant` | 404 `variant_not_found` · 409 `sku_taken` |
| `POST /variants/:id/deactivate` · `/reactivate` | `products.deactivate` | — | — | 200 `Variant` | 404 · 409 `last_active_variant` |
| `PUT /variants/:id/price` | `prices.update` | — | `SetPriceDto` | 200 `Variant` | 404 |
| `GET /variants/:id/prices` | `products.read` | — | — | 200 `PriceHistoryEntry[]` | 404 |
| `POST /variants/:id/barcodes` | `products.update` | — | `AddBarcodeDto` | 201 `Variant` | 404 · 409 `barcode_taken` / `too_many_barcodes` |
| `POST /variants/:id/barcodes/generate` | `products.update` | — | — | 201 `Variant` | 404 · 409 `too_many_barcodes` / `barcode_sequence_exhausted` |
| `POST /variants/:id/barcodes/:barcodeId/primary` | `products.update` | — | — | 200 `Variant` | 404 `variant_not_found` / `barcode_not_found` |
| `DELETE /variants/:id/barcodes/:barcodeId` | `products.update` | — | — | 200 `Variant` | 404 `variant_not_found` / `barcode_not_found` |
| `POST /products/:id/images` | `products.update` | — | multipart, campo `file` | 201 `ProductImageView` | 400 · 404 · 409 `too_many_images` · 413 `image_too_large` · 415 `unsupported_image_type` · 503 `storage_unavailable` |
| `GET /products/:id/images/:imageId/content` | `products.read` | — | — | 200 bytes / 304 | 404 `image_not_found` · 503 `storage_unavailable` |
| `PUT /products/:id/images/order` | `products.update` | — | `ReorderImagesDto` | 200 `ProductImageView[]` | 400 · 404 |
| `POST /products/:id/images/:imageId/primary` | `products.update` | — | — | 200 `ProductImageView[]` | 404 `product_not_found` / `image_not_found` |
| `DELETE /products/:id/images/:imageId` | `products.update` | — | — | 200 `ProductImageView[]` | 404 `product_not_found` / `image_not_found` |
| `GET /categories` | `products.read` | — | query `status` | 200 `CategoryInfo[]` | 400 |
| `POST /categories` · `PATCH /categories/:id` | `categories.manage` | — | `Create/UpdateCategoryDto` | 201 / 200 `CategoryInfo` | 400 `invalid_category_parent` · 404 `category_not_found` · 409 `category_name_taken` |
| `POST /categories/:id/deactivate` · `/reactivate` | `categories.manage` | — | — | 200 `CategoryInfo` | 404 |
| `GET /brands` | `products.read` | — | query `status` | 200 `BrandInfo[]` | 400 |
| `POST /brands` · `PATCH /brands/:id` · `/deactivate` · `/reactivate` | `brands.manage` | — | `Create/UpdateBrandDto` | 201 / 200 `BrandInfo` | 404 `brand_not_found` · 409 `brand_name_taken` |
| `GET /units` | `products.read` | — | query `status` | 200 `UnitInfo[]` | 400 |
| `POST /units` · `PATCH /units/:id` · `/deactivate` · `/reactivate` | `units.manage` | — | `Create/UpdateUnitDto` | 201 / 200 `UnitInfo` | 404 `unit_not_found` · 409 `unit_code_taken` |

Además, cualquier escritura puede responder 409 `concurrent_update` (ver la tabla de `errorCode`).

`GET /products/by-barcode/:code` es la búsqueda del punto de venta: hace trim y busca el código **exacto**
(distingue mayúsculas). Si el código no cumple `^[A-Za-z0-9.-]{1,32}$`, no existe, o su variante o su producto
están inactivos, responde 404 `barcode_not_found`. `price` es `null` si la variante no tiene precio.

## Validación de entradas

Todo error de validación responde 400 `validation_failed`. Todo texto se recorta (trim). `satUnitKey` pasa a
mayúsculas y `unit.code` a minúsculas. En `description`, `satProductKey` y `satUnitKey`, la cadena vacía tras
el trim cuenta como `null`.

| DTO / campo | Requerido | Regla |
| --- | --- | --- |
| **ListProductsQuery** `search` | no | texto 1–60. Busca en el nombre sin distinguir acentos ni mayúsculas (contiene), y por prefijo en SKU y códigos sin distinguir mayúsculas. `%` y `_` se buscan como texto |
| `categoryId` / `brandId` | no | UUID. La categoría incluye sus subcategorías. Un id de otra organización o inexistente da lista vacía, no 400 |
| `status` | no | `active` (defecto) · `inactive` · `all` |
| `page` / `pageSize` | no | entero ≥ 1 (defecto 1) / 1–100 (defecto 20). Orden: `name`, `id` |
| **CreateProductDto** `name` | sí | 1–120 |
| `description` | no | ≤ 1000, nullable |
| `categoryId` / `brandId` | no | UUID nullable; existente, de la organización y activa, si no 400 `invalid_category` / `invalid_brand` |
| `unitId` | sí | UUID de una unidad activa de la organización, si no 400 `invalid_unit` |
| `taxProfile` | no | `IVA_16` (defecto) · `IVA_8` · `IVA_0` · `EXENTO`; exige `prices.update` |
| `satProductKey` | no | `^[0-9]{8}$`, nullable |
| `satUnitKey` | no | `^[A-Z0-9]{1,3}$`, nullable |
| `variants` | no | 1–50 `CreateVariantDto`. Sin `variants` se crea una variante `Única`. SKU sin repetir entre las variantes de la petición sin distinguir mayúsculas ("Hay SKU repetidos en las variantes") y códigos sin repetir entre todas, comparados tal cual ("Hay códigos de barras repetidos en las variantes") |
| **CreateVariantDto** `name` | no | 1–80; por defecto, ver `../04-business-rules/catalogo.md` |
| `sku` | no | `^[A-Za-z0-9._-]{1,40}$`; si falta se genera `SKU-000001`, … |
| `attributes` | no | 0–5 `{ name: 1–40, value: 1–40 }`, nombres sin repetir sin distinguir mayúsculas |
| `price` | no | dinero (arriba); exige `prices.update`. Sin precio, la variante queda "sin precio" |
| `barcodes` | no | 0–10 textos `^[A-Za-z0-9.-]{4,32}$` sin repetir; el primero queda principal |
| `generateBarcode` | no | booleano; genera un EAN-13 interno (principal si no hay `barcodes`). `barcodes` + generado ≤ 10, si no 400 "Una variante admite hasta 10 códigos de barras" |
| **UpdateProductDto** | al menos uno | los campos del alta salvo `variants`. `description`, `categoryId`, `brandId`, `satProductKey` y `satUnitKey` aceptan `null` para quitar; `name`, `unitId` y `taxProfile` no. `{ "categoryId": null }` es válido. Asignar una categoría, marca o unidad inactiva → 400; conservar la que ya tiene aunque esté inactiva es válido. `taxProfile` exige `prices.update` aunque sea igual al actual |
| **UpdateVariantDto** | al menos uno | `name`, `sku`, `attributes` (reemplaza el arreglo; `[]` quita todos). Ninguno acepta `null` |
| **SetPriceDto** `price` | sí | dinero |
| **AddBarcodeDto** `code` | sí | `^[A-Za-z0-9.-]{4,32}$`; `isPrimary` booleano opcional |
| **ReorderImagesDto** `imageIds` | sí | UUID sin repetir; exactamente las imágenes actuales del producto, en el orden nuevo. Otro conjunto → 400 |
| **CreateCategoryDto** | `name` sí, `parentId` no | 1–60; UUID nullable (`null` = raíz) |
| **UpdateCategoryDto** | al menos uno | `name`, `parentId` (`null` = raíz) |
| **Create/UpdateBrandDto** | `name` | 1–60 |
| **CreateUnitDto** | `code`, `name`, `symbol`, `allowsFraction`, `precision` sí; `satUnitKey` no | `code` `^[a-z0-9_-]{1,16}$` (no editable después); `name` 1–40; `symbol` 1–10; `precision` 0–3 con `allowsFraction` ⇔ `precision` ≥ 1 |
| **UpdateUnitDto** | al menos uno | `name`, `symbol`, `allowsFraction`, `precision`, `satUnitKey` (sin `code`); la combinación final se valida igual |
| `status` (`GET /categories`, `/brands`, `/units`) | no | `active` (defecto) · `inactive` · `all` |

## Tipos de respuesta

Fuente: `src/modules/catalog/catalog.types.ts`.

```ts
type Money = string;                       // "99.90"
type TaxProfile = 'IVA_16' | 'IVA_8' | 'IVA_0' | 'EXENTO';
interface CurrentPrice { price: Money; base: Money; tax: Money; taxProfile: TaxProfile; taxRate: string; validFrom: string }
interface UnitRef { id: string; code: string; name: string; symbol: string; allowsFraction: boolean; precision: number }
interface CategoryRef { id: string; name: string; path: string }            // path: "Bebidas › Refrescos"
interface BrandRef { id: string; name: string }
interface BarcodeView { id: string; code: string; isPrimary: boolean; source: 'captured' | 'generated'; createdAt: string }
interface VariantAttribute { name: string; value: string }
interface Variant {
  id: string; productId: string; name: string; sku: string; attributes: VariantAttribute[];
  isActive: boolean; price: CurrentPrice | null;
  barcodes: BarcodeView[];                 // principal primero, luego por created_at
  createdAt: string; updatedAt: string;
}
interface ProductImageView { id: string; contentType: string; sizeBytes: number; position: number; isPrimary: boolean; createdAt: string }
interface ProductDetail {
  id: string; name: string; description: string | null;
  category: CategoryRef | null; brand: BrandRef | null; unit: UnitRef;
  taxProfile: TaxProfile; satProductKey: string | null; satUnitKey: string | null;
  isActive: boolean;
  variants: Variant[];                     // todas (activas e inactivas), por created_at
  images: ProductImageView[];              // por position
  createdAt: string; updatedAt: string;
}
interface ProductSummary {
  id: string; name: string; category: CategoryRef | null; brand: BrandRef | null;
  unit: { id: string; symbol: string }; taxProfile: TaxProfile; isActive: boolean;
  variantCount: number;                    // activas
  primarySku: string | null;               // primera variante activa
  priceMin: Money | null; priceMax: Money | null;   // entre variantes activas con precio
  unpricedVariants: number;                // activas sin precio
  primaryImageId: string | null; updatedAt: string;
}
interface ProductPage { items: ProductSummary[]; total: number; page: number; pageSize: number }
interface BarcodeLookup {
  product: { id: string; name: string; taxProfile: TaxProfile; unit: UnitRef };
  variant: { id: string; name: string; sku: string; attributes: VariantAttribute[] };
  barcode: { code: string; isPrimary: boolean };
  price: CurrentPrice | null;
}
interface PriceHistoryEntry {               // orden: valid_from DESC, id DESC
  id: string; price: Money; base: Money; tax: Money; taxProfile: TaxProfile; taxRate: string;
  reason: 'initial' | 'price_changed' | 'tax_profile_changed';
  validFrom: string; validTo: string | null; createdBy: { id: string; username: string } | null;
}
interface CategoryInfo { id: string; name: string; parentId: string | null; path: string; depth: 1 | 2 | 3; isActive: boolean; updatedAt: string }  // orden por path
interface BrandInfo { id: string; name: string; isActive: boolean; updatedAt: string }                       // orden por name
interface UnitInfo extends UnitRef { satUnitKey: string | null; isActive: boolean; updatedAt: string }      // orden por name
```

Los tipos de código e imagen se llaman `BarcodeView` y `ProductImageView` (no `Barcode`/`ProductImage`) para no
chocar con los modelos de Prisma. En el cliente Flutter el código es `BarcodeInfo`.

## Imágenes

### Subir

`POST /products/:id/images` con `Content-Type: multipart/form-data` y **una sola parte**, el archivo en el
campo `file`, sin otros campos.

- El tipo se decide por la **firma** del archivo (primeros bytes), no por el nombre ni por el `Content-Type` que
  declare el cliente. Solo JPEG, PNG y WebP; lo demás (GIF, SVG, texto renombrado, archivo vacío) → 415
  `unsupported_image_type`.
- Tamaño máximo: `IMAGE_MAX_BYTES` (5 MB = 5 242 880 bytes por defecto). Más → 413 `image_too_large`.
- Sin archivo, con dos archivos, con otro nombre de campo, con campos de texto o sin `multipart/form-data` →
  400 `validation_failed` ("Envía una sola imagen en el campo \"file\"").
- Hasta 10 imágenes por producto (409 `too_many_images`). La primera queda principal y cada nueva va al final
  (`position` = máximo + 1).
- La clave del objeto es `{organizationId}/products/{productId}/{uuid}.{jpg|png|webp}`; no usa el nombre del
  archivo y el cliente nunca la ve.
- Si el almacenamiento no responde → 503 `storage_unavailable` y no queda fila. Si la transacción falla
  después de subir el objeto, el objeto se borra.
- Los permisos se revisan antes de leer el cuerpo: sin token (401) o sin `products.update` (403) el archivo no
  se procesa.
- Responde 201 con el `ProductImageView` nuevo.

### Ver

`GET /products/:id/images/:imageId/content` devuelve los bytes de la imagen (proxy autenticado: el bucket es
privado y no hay URLs firmadas). Cabeceras:

- `Content-Type`: el tipo guardado (`image/jpeg`, `image/png`, `image/webp`).
- `Content-Disposition: inline; filename="<imageId>.<ext>"`.
- `ETag` y `Cache-Control: private, max-age=86400, immutable` (la clave nunca se reutiliza).
- `X-Content-Type-Options: nosniff`.
- Con `If-None-Match` igual al `ETag` responde 304 sin cuerpo.

La imagen de otra organización, de otro producto o inexistente → 404 `image_not_found`. Si la fila existe pero
el objeto no está en el almacenamiento, también 404 `image_not_found` (y la API registra un `error`).

### Ordenar, principal y quitar

- `PUT /products/:id/images/order` con `{ "imageIds": [...] }`: asigna `position` 0..n-1 en ese orden. La
  principal no cambia.
- `POST /products/:id/images/:imageId/primary`: deja esa imagen como la única principal.
- `DELETE /products/:id/images/:imageId`: borra la fila, renumera `position` y, si era la principal, pasa a
  principal la de menor `position`. El objeto se borra después de confirmar la transacción; si ese borrado
  falla, la respuesta sigue siendo 200 y la API registra un `warn` con la clave (objeto huérfano).

Todas responden la lista completa de imágenes del producto, por `position`, y mueven `updated_at` del producto.

## Catálogo de `errorCode`

| HTTP | `errorCode` | Cuándo | Mensaje |
| --- | --- | --- | --- |
| 400 | `validation_failed` | DTO, dinero, campos IEPS, `organizationId`, id que no es UUID, multipart mal formado, `imageIds` que no son las imágenes actuales | lista de mensajes |
| 400 | `invalid_category` | categoría inexistente, de otra organización o inactiva | "La categoría no existe o está inactiva" |
| 400 | `invalid_brand` | marca inexistente, de otra organización o inactiva | "La marca no existe o está inactiva" |
| 400 | `invalid_unit` | unidad inexistente, de otra organización o inactiva | "La unidad no existe o está inactiva" |
| 400 | `invalid_category_parent` | padre inexistente, inactivo o de otra organización, ciclo o más de 3 niveles | "La categoría padre no es válida: …" con el motivo (`no existe`, `está inactiva`, `es la misma categoría o una de sus subcategorías`, `se pasaría de 3 niveles`) |
| 403 | `permission_denied` | falta el permiso de la ruta, o `prices.update` para `price`/`taxProfile` | "No tienes permiso para esta operación" |
| 404 | `product_not_found` | producto inexistente o de otra organización | "El producto no existe" |
| 404 | `variant_not_found` | variante inexistente o de otra organización | "La variante no existe" |
| 404 | `image_not_found` | imagen inexistente, de otro producto o de otra organización; o su objeto no está | "La imagen no existe" |
| 404 | `category_not_found` | categoría inexistente o de otra organización | "La categoría no existe" |
| 404 | `brand_not_found` | marca inexistente o de otra organización | "La marca no existe" |
| 404 | `unit_not_found` | unidad inexistente o de otra organización | "La unidad no existe" |
| 404 | `barcode_not_found` | `by-barcode` sin producto activo con ese código; o `:barcodeId` que no es de la variante | "No hay un producto activo con ese código" / "El código no existe" |
| 409 | `sku_taken` | el SKU ya existe en la organización (sin distinguir mayúsculas, también en variantes inactivas) | "Ya existe una variante con ese SKU en la organización" |
| 409 | `barcode_taken` | el código ya está asignado en la organización | "Ese código de barras ya está asignado a otra variante" |
| 409 | `last_active_variant` | desactivar la última variante activa | "El producto debe conservar al menos una variante activa" |
| 409 | `too_many_variants` | más de 50 variantes | "Un producto admite hasta 50 variantes" |
| 409 | `too_many_barcodes` | más de 10 códigos en una variante | "Una variante admite hasta 10 códigos de barras" |
| 409 | `too_many_images` | más de 10 imágenes en un producto | "Un producto admite hasta 10 imágenes" |
| 409 | `barcode_sequence_exhausted` | la secuencia de códigos internos pasó de 9 999 999 999 | "Se agotaron los códigos internos de la organización" |
| 409 | `category_name_taken` | nombre repetido entre hermanas o entre raíces (sin distinguir mayúsculas) | "Ya existe una categoría con ese nombre en el mismo nivel" |
| 409 | `brand_name_taken` | nombre de marca repetido | "Ya existe una marca con ese nombre" |
| 409 | `unit_code_taken` | código de unidad repetido | "Ya existe una unidad con ese código" |
| 409 | `concurrent_update` | dos cambios chocaron (interbloqueo, conflicto de escritura o un índice parcial de "uno vigente / uno principal"). No debería pasar; nada queda guardado y se puede reintentar | "Otro usuario modificó el producto al mismo tiempo; vuelve a intentarlo" |
| 413 | `image_too_large` | la imagen pasa de `IMAGE_MAX_BYTES` | "La imagen supera el máximo de 5 MB" (el número sale de `IMAGE_MAX_BYTES`) |
| 415 | `unsupported_image_type` | la firma no es JPEG, PNG ni WebP | "Solo se aceptan imágenes JPEG, PNG o WebP" |
| 503 | `storage_unavailable` | el almacenamiento S3/MinIO no responde al guardar o leer una imagen | "El almacenamiento de imágenes no está disponible; intenta más tarde" |

## Ejemplos con curl

Con la API en `http://localhost:3000` y los usuarios de prueba de `demo-b` (`npm run db:seed:qa`, ver
`../05-testing/README.md`). Los PIN salen de `.env` (`QA_ADMIN_PIN`); nunca se usa `admin` de `demo`.

```bash
API=http://localhost:3000/api/v1
TOKEN=$(curl -s "$API/auth/login" -H 'Content-Type: application/json' \
  -d "{\"organizationCode\":\"demo-b\",\"username\":\"qa-admin\",\"pin\":\"$QA_ADMIN_PIN\"}" | jq -r .accessToken)

# Unidad "pza" de la organización
PZA=$(curl -s "$API/units" -H "Authorization: Bearer $TOKEN" | jq -r '.[] | select(.code=="pza") | .id')

# Alta con dos variantes, precio con IVA incluido y un código interno generado
curl -s "$API/products" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "{
  \"name\": \"Martillo de uña\", \"unitId\": \"$PZA\", \"taxProfile\": \"IVA_16\",
  \"variants\": [
    { \"sku\": \"MAR-16\", \"price\": \"189.00\", \"attributes\": [{ \"name\": \"peso\", \"value\": \"16 oz\" }], \"generateBarcode\": true },
    { \"sku\": \"MAR-20\", \"price\": \"219.00\", \"attributes\": [{ \"name\": \"peso\", \"value\": \"20 oz\" }] }
  ]
}" | jq '{id, variants: [.variants[] | {sku, price: .price.price, base: .price.base, tax: .price.tax}]}'

# Buscar y leer por código de barras (POS)
curl -s "$API/products?search=martillo" -H "Authorization: Bearer $TOKEN" | jq '.items[] | {id, name, priceMin, priceMax}'
curl -s "$API/products/by-barcode/7508880000019" -H "Authorization: Bearer $TOKEN" | jq .

# Cambiar precio e historial
curl -s -X PUT "$API/variants/$VARIANT_ID/price" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"price":"199.00"}' | jq .price
curl -s "$API/variants/$VARIANT_ID/prices" -H "Authorization: Bearer $TOKEN" | jq .

# Subir una imagen y descargarla
curl -s "$API/products/$PRODUCT_ID/images" -H "Authorization: Bearer $TOKEN" -F "file=@foto.jpg" | jq .
curl -s "$API/products/$PRODUCT_ID/images/$IMAGE_ID/content" -H "Authorization: Bearer $TOKEN" -o copia.jpg -D -
```
