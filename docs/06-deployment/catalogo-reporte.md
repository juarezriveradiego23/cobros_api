# Reporte: catálogo de productos (fase 4)

Fecha: 2026-12-23. Entorno: equipo Linux local (sin servidor). Repos:

- Backend: `/var/www/html/cobros/cobros_api` (NestJS 12, Prisma 7.10.1, PostgreSQL 18 en `127.0.0.1:5433`, Redis 8 en `127.0.0.1:6379`, MinIO en `127.0.0.1:9000`/`9001`).
- Frontend: `/var/www/html/cobros/cobros_front` (Flutter 3.50.3, `package:material_ui/material_ui.dart`).

Los dos repos se trabajaron en la rama `feature/catalogo`. En la API la rama ya existía en `0b86bbe` (Merge feature/auth); en el front se creó desde `develop` (`62f866c`, Merge feature/mejora-cambio-pin) después de comprobar que `feature/mejora-cambio-pin` estaba fusionada y el árbol limpio. No se hizo push y no se tocó `main`. La fusión a `develop` con `merge --no-ff` la hace el paso de finalización.

## 1. Decisiones tomadas con el usuario

| # | Decisión | Cómo quedó |
| --- | --- | --- |
| 1 | Login con usuario + PIN (fase 3) | Los usuarios de prueba `qa-admin`, `qa-cajero` y `qa-almacen` de `demo-b` entran con usuario + PIN; los PIN salen de `QA_*_PIN` del `.env`. `admin@demo` no se usa en pruebas. |
| 2 | Roles Administrador, Gerente, Cajero, Almacenista | Matriz de permisos del catálogo según la propuesta de RF-26 (D-09). |
| 3 | Precios con IVA incluido | El precio capturado es el final; base e IVA se calculan con redondeo a centavos y se guardan en cada fila de precio. |
| 4 | El administrador restablece el PIN | Sin cambios en esta fase; `db:seed:qa` restablece solo a los usuarios QA si están bloqueados. |

## 2. Qué se implementó

### Backend (`cobros_api`)

- **Migración `catalog`** (`20261223154936_catalog`): `pg_trgm`, enum `tax_profile`, tablas `units`, `categories`, `brands`, `products`, `product_variants`, `product_prices`, `barcodes`, `product_images` y `sequences`. PK UUID v7, `timestamptz(3)`, FK compuestas `(organization_id, x_id)`, índice `(organization_id, updated_at)` en cada tabla nueva, único parcial de precio vigente, GIN trigram en `products.search_name` y `barcodes.code`, y las CHECK de §4.3 del diseño escritas a mano.
- **Dominio** (`src/modules/catalog/domain`): `tax.ts` (perfiles `IVA_16`, `IVA_8`, `IVA_0`, `EXENTO`; IEPS previsto y apagado), `money.ts`, `ean13.ts`, `search-text.ts`, `category-tree.ts` (hasta 3 niveles, sin ciclos), `image-type.ts` (firma JPEG/PNG/WebP), `variant-name.ts` y `limits.ts` (50 variantes, 10 códigos, 10 imágenes, 5 atributos).
- **Módulo `catalog`**: unidades, categorías y marcas (alta, edición, desactivar, reactivar); productos con variantes (listado con búsqueda por nombre sin acentos, SKU o código, filtros por categoría con subcategorías, marca y estado; detalle; alta con hasta 50 variantes; edición; desactivar y reactivar); precios con historial (`PUT /variants/:id/price`, `GET /variants/:id/prices`); códigos de barras (agregar, generar EAN-13 interno, marcar principal, quitar) y `GET /products/by-barcode/:code` para el POS.
- **Imágenes**: subida multipart (`POST /products/:id/images`, una parte `file`, ≤ 5 MB, JPEG/PNG/WebP validados por firma), lectura por proxy autenticado (`GET …/images/:imageId/content` con ETag y `Cache-Control: private`), ordenar, marcar principal y quitar. Objetos en S3/MinIO con `@nestjs/storage` (`S3Disk`); claves `<organization_id>/products/<productId>/<uuid>.<ext>`.
- **Concurrencia**: `CatalogTx` con bloqueos en orden fijo (producto → variantes → `sequences` por código), timeout de transacción y conversión de interbloqueos (`P2034`, o `P2010` con `TransactionWriteConflict`) a 409 `concurrent_update`.
- **Errores**: 27 `errorCode` del catálogo con `{ statusCode, message, errorCode }`; las violaciones de únicos se traducen por nombre de restricción (`sku_taken`, `barcode_taken`, etc.).
- **Auditoría**: `products.*`, `product_variants.*`, `prices.changed` (antes y después con tasa, base e IVA), `barcodes.*`, `product_images.*`, `categories.*`, `brands.*`, `units.*`.
- **Permisos**: `products.read`, `products.create`, `products.update`, `products.deactivate`, `prices.update`, `categories.manage`, `brands.manage`, `units.manage`, con la matriz de roles en `ROLE_MATRIX`.
- **Seed**: `npm run db:seed` agrega 8 unidades por organización y un catálogo de ejemplo (5 productos en `demo`, 4 en `demo-b` con `SEED_EXTRA_ORGANIZATION=true`), idempotente. `npm run db:seed:qa` crea `qa-admin`, `qa-cajero` y `qa-almacen` en `demo-b` (se niega con `NODE_ENV=production`; nunca imprime PIN).
- **MinIO local**: servicio `minio` en `docker-compose.yml` con healthcheck que aprovisiona buckets (`cobros`, `cobros-test`), política y usuario de la API (`docker/minio/provision.sh`).
- **Documentación**: `docs/03-api/catalogo.md`, `docs/04-business-rules/{iva.md (Impuestos por producto), precios.md, catalogo.md, roles-y-permisos.md}`, `docs/02-architecture/almacenamiento.md`, `docs/04-database/README.md`, `docs/05-testing/README.md` (credenciales de prueba, bucket de pruebas) y `docs/06-deployment/README.md` (MinIO en Linux y Windows).

### Frontend (`cobros_front`)

- `features/catalog` (data/domain/presentation): `CatalogApi` y `TaxonomyApi` sobre Dio, modelos con importes en `Decimal` (ningún `double` para dinero) y el mismo cálculo de desglose que la API.
- Pantallas: lista de productos con búsqueda, filtros y "Cargar más"; alta y edición con varias variantes y desglose en vivo (Base · IVA · Total); detalle con variantes, cambio de precio, historial, códigos de barras (agregar, generar, principal, quitar) e imágenes (subir con `image_picker`, ver, ordenar, principal, quitar); escáner de códigos (cámara en web, Android, iOS y macOS; en Linux y Windows lector USB o teclado); páginas de categorías, marcas y unidades.
- Rutas protegidas por permisos (`authRedirect`) y botones del inicio según permisos. Los 25 `errorCode` que puede ver la app tienen mensaje en español.
- README: sección "Catálogo" con cómo levantar la API, validar en Chrome con `qa-admin` de `demo-b` y correr la integración.

## 3. Decisiones de diseño y su justificación

| # | Decisión | Justificación |
| --- | --- | --- |
| D-01 | Perfil fiscal como enum `tax_profile`; la tasa vive en código y se copia en cada fila de precio. | Las tasas cambian por ley muy rara vez y el historial ya guarda la tasa aplicada; una tabla de perfiles agregaría FK, seed y validación sin beneficio hoy. |
| D-02 | Historial en filas inmutables de `product_prices` con `valid_from`/`valid_to`, único parcial del vigente y bloqueo de la variante. | La BD garantiza un solo precio vigente y "precio en la fecha X" es una consulta directa. |
| D-03 | Cambiar el perfil de IVA cierra el precio vigente y abre uno nuevo con el mismo total y el desglose recalculado (`reason = tax_profile_changed`). | Recalcular al vuelo perdería el desglose histórico. |
| D-04 | Atributos de variante en `jsonb` (`[{ name, value }]`, máximo 5). | No hay consultas por atributo; simplifica el sync futuro. |
| D-05 | SKU opcional; si falta se genera `SKU-000001`… por organización, saltando los que existan. | Menos fricción para tiendas pequeñas con una clave estable para inventario y ventas. |
| D-06 | Código interno EAN-13 `20` + 10 dígitos + verificador, con secuencia en `sequences`. | El prefijo `20` es de circulación restringida y no choca con las etiquetas de báscula `21`–`29`; no requiere DDL por organización. |
| D-07 | MinIO `pgsty/minio` fijado por tag y digest, solo en `127.0.0.1`, con healthcheck que aprovisiona. | Un contenedor init rompe `--wait`; crear buckets desde la API le daría permisos de administración. |
| D-08 | Imágenes servidas por proxy autenticado de la API. | Las URL prefirmadas apuntan a un host que el emulador de Android y otros equipos no resuelven, exigen CORS en el bucket y no se pueden revocar. |
| D-09 | Matriz de permisos de RF-26 sin cambios. | Es la propuesta aceptada. |
| D-10 | Búsqueda por `search_name` normalizado con GIN trigram y `LIKE %texto%`; SKU y código exacto o prefijo; paginación por offset. | `unaccent` en índice exige funciones IMMUTABLE y SQL crudo; el listado es de administración y el cursor `updated_at` queda para el sync. |
| D-11 | `image_picker` para elegir imágenes. | Plugin de flutter.dev con soporte en las seis plataformas y cámara en Android/iOS; `file_picker` no ofrece cámara en Android. |
| D-12 | `FileInterceptor` con memoria (límite `IMAGE_MAX_BYTES`), validación por firma y `S3Disk.put()`. | Permite validar producto y límite de imágenes antes de escribir el objeto y responder 413/415 con `errorCode`. |
| D-13 | `/api/v1/health` no cambia. | Con MinIO caído respondería 503 aunque el resto funcione, y obligaría a cambiar el cliente de salud de Flutter. |

### Desviaciones documentadas

- **RNF-07 con un fork de MinIO**: se usa `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` fijado por digest (`sha256:b6bfe723…2372`) porque la imagen oficial ya no se puede descargar; aceptado en la revisión del diseño. Para cambiarla solo cambian `image:` y quizá `provision.sh`; tag y digest se actualizan juntos.
- **RF-04, entrada de dinero con 0–2 decimales**: la API acepta `"100"`, `"99.9"` y `"99.90"` y siempre responde con 2 decimales; la app siempre manda 2.
- **Seed QA**: `seedQaUsers` restablece a un usuario QA si tiene cualquier `locked_until` o `last_failed_pin_at`, aunque el bloqueo ya haya vencido.
- **Imágenes**: reordenar también mueve `products.updated_at` (el diseño solo lo pedía al marcar principal), por el mismo motivo de sync.

## 4. Resultados de la verificación

El detalle con comandos y salidas está en la evidencia de la tarea (`.agents/tasks/catalogo/evidence.md` de `cobros_front`, fuera de git).

- **API-ALL** (`npm run lint && npm run build && npm test && npm run test:e2e`): lint sin hallazgos, build ok, **34 archivos / 301 pruebas unitarias**, **18 archivos / 184 pruebas e2e**.
- **Migración**: `npx prisma migrate dev` dos veces; la segunda "Already in sync". `migrate diff` desde migraciones y desde la BD contra el esquema: migración vacía (sin drift).
- **Seed en `cobros` (AC 26, 27)**: primera corrida "catálogo: 5 creados", segunda "creado: nada", "actualizado: nada", "catálogo: 0 creados, 5 ya existían". `db:seed:qa`: primera crea los tres usuarios y 4 productos; segunda "sin cambios" en todo. La fila de `admin@demo` (md5 del hash, `must_change_pin`, `failed_pin_attempts`, `locked_until`, `session_version`, `updated_at`) es idéntica en la línea base, antes y después de los seeds y al final de la fase.
- **MinIO (AC 21)**: `docker compose ps` con minio, postgres y redis healthy; `mc ls local/` muestra `cobros/` y `cobros-test/`.
- **curl contra la API en el puerto 3100** con `qa-*` de `demo-b`:
  - AC 1: 401 sin token en `/products`, `/products/by-barcode/x` y la ruta de contenido de imagen.
  - Alta con 2 variantes, detalle y PATCH: 201/200/200.
  - AC 9, desglose de 99.90: `IVA_16` 86.12/13.78, `IVA_8` 92.50/7.40, `IVA_0` 99.90/0.00, `EXENTO` 99.90/0.00.
  - AC 11: 99.90 → 109.90 (94.74/15.16). El historial tiene 2 filas, la anterior cerrada, y hay 2 filas `prices.changed` en `audit_logs` (`initial`; `price_changed` 99.90 → 109.90, actor `qa-admin`).
  - AC 14/15: SKU repetido en minúsculas → 409 `sku_taken`; código de otra variante → 409 `barcode_taken`.
  - AC 16: código generado `2000000000015`, con el dígito verificador comprobado con `node -e`.
  - AC 17: `by-barcode` → 200 con precio y desglose.
  - AC 22: JPEG real → 201 (descargado por el proxy con el mismo md5); texto renombrado `.jpg` → 415 `unsupported_image_type`; 5 MB + 1 byte → 413 `image_too_large`.
  - AC 2: Cajero 200 en listado, detalle, `by-barcode` e imagen, y 403 `permission_denied` al crear, editar y cambiar precio. El Almacenista edita el nombre y recibe 403 en el precio.
  - AC 14 (aislamiento): con ids de `demo` sacados por psql, `qa-admin` de `demo-b` recibe 404 en detalle, imagen y subida, y 404 `barcode_not_found` con un código de `demo`.
- **AC 30**: editar un código mueve `updated_at` de los `barcodes` de la variante; cambiar el precio deja la fila cerrada y la vigente con `updated_at` nuevo.
- **AC 28**: conteos de todas las tablas de `cobros` y `mc ls --recursive local/cobros` idénticos antes y después de API-ALL; `local/cobros-test` vacío.
- **AC 29 / RNF-02**: el log de la API no tiene `X-Amz-Signature`, `AWS4`, JWT (`eyJ`), secretos JWT, claves S3 ni PIN de prueba.
- **EXPLAIN (ANALYZE)**: `by-barcode` usa Index Scan en `barcodes_org_code_key`. El listado combinado usa `products_organization_id_is_active_name_idx` y filtra; no usa `products_search_name_trgm_idx` con el volumen actual (ver pendientes).
- **Front**: `flutter analyze` sin problemas; `flutter test` **149 pruebas** (147 en la primera pasada; 149 tras `c6fc1a1`); sin `package:flutter/material.dart`; `flutter build web --dart-define-from-file=config/dev.json` y `flutter build linux` correctos (`build/` borrado después). Integración en Linux contra la API en 3100 con `qa-admin` de `demo-b`: `catalog_test.dart` y `auth_login_test.dart` pasan. La primera corrida de `catalog_test.dart` falló porque buscaba la tarjeta de la variante y la fila nueva fuera de la ventana (listas perezosas). Se corrigió la prueba para que se desplace hasta ellas (`fix:` en el front).
- **Al final**: la API de 3100 detenida, puerto libre; postgres, redis y minio corriendo.

## 5. Commits y ramas

### `cobros_api` (`feature/catalogo`, `git log --oneline develop..feature/catalogo`)

```
bcae01a fix: referencias del alta y edición de unidades con bloqueo dentro de la transacción
417290d docs: reporte del módulo de catálogo   (este documento)
70d2a23 docs: contrato del catálogo, impuestos, precios, permisos, almacenamiento, pruebas y despliegue
e18f1ea feat: usuarios QA de demo-b con PIN desde variables de entorno
ecb701e feat: seed de unidades y catálogo de ejemplo en demo y demo-b
1ed7e9e feat: imágenes de producto en S3/MinIO con proxy autenticado
c102a51 test: e2e del catálogo (permisos, aislamiento, productos, precios, códigos, taxonomía)
482c32e feat: productos, variantes, precios con historial y códigos de barras
c21b62a feat: módulo catalog con unidades, categorías y marcas
29bf1d2 feat: reglas de dominio del catálogo (IVA incluido, dinero, EAN-13, búsqueda, categorías)
7a823cd feat: permisos del catálogo y matriz de roles
76ed4bb feat: migración catalog con tablas, índices y CHECK del catálogo
2a0d615 chore: MinIO en docker-compose, variables S3 y disco de imágenes
```

### `cobros_front` (`feature/catalogo`, `git log --oneline develop..feature/catalogo`)

```
c6fc1a1 fix: la lista de productos descarta respuestas obsoletas y el límite de imagen sale de la API
0235e26 fix: integración del catálogo desplaza la lista y el detalle antes de buscar filas fuera de la ventana
d8614c6 docs: README del catálogo
1f5dde4 test: integración del catálogo y login con usuario QA de demo-b
6672e2f test: widgets del formulario y la lista del catálogo y redirecciones
b71c3de feat: pantallas del catálogo, rutas protegidas y menú
27d6ae5 feat: dominio y datos del catálogo con desglose de IVA en Decimal
0bab97e chore: image_picker y permisos de plataforma
```

## 6. Estado que queda

- `cobros` (desarrollo) tiene el catálogo de ejemplo de `demo` y `demo-b`, los usuarios QA y los productos de las pruebas en vivo en `demo-b` (prefijos "Prueba en vivo" y "Prueba integración"), más una imagen en el bucket `cobros`.
- Contenedores `cobros-postgres-1`, `cobros-redis-1` y `cobros-minio-1` corriendo; ninguna API levantada por el implementador.

## 7. Pendientes

- **Búsqueda combinada**: el `OR` de nombre con subconsultas de SKU y código no usa `products_search_name_trgm_idx` (medido con `EXPLAIN`). Con el volumen actual el índice por nombre es más barato; si con volumen real no cumple RNF-04, se separará en dos consultas.
- La búsqueda por prefijo de SKU no usa índice (aceptable para el listado de administración).
- El 409 `sku_taken`/`barcode_taken` no dice qué variante choca; en el alta con varias variantes el front marca todas las candidatas. Se puede agregar `field: 'variants[i].sku'`.
- Objetos huérfanos en S3 si falla el borrado después de quitar una imagen o revertir una subida: quedan en el log como `warn`; no hay limpieza periódica.
- La fila `sku` (e `internal_barcode`) de `sequences` queda bloqueada durante el alta, así que dos altas con SKU autogenerado en la misma organización se ejecutan una tras otra. Si el POS o una importación masiva lo necesitan, se reservarán números en una transacción corta aparte.
- `escapeLike`/`AtLeastOneOf` siguen duplicados en `users` (no se unificaron en esta fase).
- Las imágenes no se redimensionan; en Android/iOS `image_picker` reduce a 2000 px y calidad 85, en escritorio y web el límite de 5 MB lo aplica la API (413).
- Sin miniaturas en el servidor: las filas de la lista (48 px) y las miniaturas del detalle descargan la imagen original (hasta 5 MB en web y escritorio, donde `image_picker` no la reduce). Con `autoDispose`, en Linux y Windows una fila que vuelve a la vista la pide otra vez, porque Dio no usa la caché HTTP.
- La evidencia en vivo (curl) no ejercita desactivar/reactivar un producto ni leer desde `demo-b` una imagen real de `demo` (`demo` no tiene imágenes; el 404 se probó con el producto de `demo` y una imagen de `demo-b`). Los dos casos están cubiertos solo por e2e: `test/catalog-products.e2e-spec.ts` ("desactivar y reactivar el producto") y `test/catalog-tenancy.e2e-spec.ts` ("404 al subir, ver, ordenar, marcar y quitar imágenes de A").
- `db:seed:qa` se niega solo con `NODE_ENV=production`; contra otra base crearía `demo-b` y usuarios con los PIN de `.env.example`. Está documentado en `docs/05-testing/README.md` que se corre solo contra la base de desarrollo local.
- Cambiar la unidad de un producto: resuelto en la fase de inventario. Con movimientos de inventario la API responde
  409 `unit_change_blocked` (y bajar la precisión de una unidad usada, 409 `unit_in_use`); ver
  [reglas de inventario](../04-business-rules/inventario.md#unidad-bloqueada) y el reporte del inventario.
- `mobile_scanner` en web descarga ZXing de unpkg en tiempo de ejecución.
- Prisma 7.10.1 (`@prisma/adapter-pg`) imprime `DeprecationWarning: Calling client.query() when the client is already executing a query` al resolver `include` anidados dentro de `$transaction`; no afecta resultados y depende de una versión futura de la dependencia.
- Las respuestas 400 del `ValidationPipe` global no traen `statusCode` en el cuerpo (también en `/auth/login`, de la fase anterior).

Hallazgos no bloqueantes (NIT) de la segunda revisión del código:

- **Reporte desactualizado**: §4 decía 147 pruebas del front y §5 no listaba `bcae01a` (API) ni `c6fc1a1` (front). Corregido en este documento; los SHA de los merges a `develop` están en la evidencia de la tarea.
- **Bloqueos sin prueba automatizada**: el `FOR SHARE` de `assertReferences` (`src/modules/catalog/products.service.ts`) y el `FOR UPDATE` de `UnitsService.update` (`src/modules/catalog/units.service.ts`) solo se comprobaron a mano con dos sesiones de psql; ninguna prueba falla si se quitan. Opcional: agregar un caso en `test/catalog-tx.e2e-spec.ts`.
- **`IMAGE_MAX_MB` duplicado a mano**: la ayuda de la galería del front (`lib/app/config/app_config.dart`, `widgets/product_images_section.dart`) muestra el dart-define `IMAGE_MAX_MB` y no el límite de la API. Si cambia `IMAGE_MAX_BYTES` sin cambiar el dart-define, la ayuda da una cifra falsa (el 413 sí muestra la correcta).

NIT de la revisión del diseño aplicados:

- **N1**: `seedQaUsers(tx, pins, organizationCode = 'demo-b')` lanza si se llama con `demo`.
- **N2**: `catalog-tx.e2e-spec.ts` prepara los datos por HTTP y provoca el interbloqueo directamente con dos transacciones, sin HTTP.
- **N3**: `NewVariant.toJson` manda `'price': ?price?.toStringAsFixed(2)` y el diálogo "Agregar variante" usa `VariantDraftEditor`, con prueba del Almacenista sin campo de precio.
- **N4**: tipos `BarcodeView`/`ProductImageView` en la API y `BarcodeInfo` en Dart.

Hallazgos de la revisión del código corregidos:
- La lista de productos del front descarta la respuesta de una consulta anterior (contador de generación) y manda la nueva al cambiar un filtro o buscar con una carga pendiente; prueba de widget con una respuesta pendiente.
- El 413 `image_too_large` muestra el mensaje de la API (calculado desde `IMAGE_MAX_BYTES`); la ayuda de la galería toma la cifra de `IMAGE_MAX_MB` (dart-define, 5 por defecto).
- `ProductsService.create` valida unidad, categoría y marca activas dentro de la transacción con `FOR SHARE` (también la edición), así que una desactivación simultánea espera o el alta ve la fila inactiva.
- `UnitsService.update` lee la unidad con `FOR UPDATE` antes de validar `allowsFraction`/`precision`.
