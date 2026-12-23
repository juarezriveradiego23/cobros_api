# Almacenamiento de imágenes

Las imágenes de producto se guardan en un almacenamiento S3 o compatible. En local es MinIO en Docker; en
producción puede ser S3 de AWS u otro compatible (R2, Backblaze B2…). La base de datos guarda solo los
metadatos (`product_images`).

## `@nestjs/storage` y `S3Disk`

- Paquete oficial `@nestjs/storage` (una API para disco local, memoria y S3). La API usa un solo disco, `images`
  (`IMAGES_DISK`), que es el de por defecto.
- `src/storage/storage.config.ts` arma el disco con `createStorageOptions(config)`: `new S3Disk({ bucket,
  region, endpoint, forcePathStyle, credentials, timeout: '10s', retry: 2 })` con las variables `S3_*`.
  `AppModule` importa `StorageModule.forRootAsync({ inject: [AppConfig], useFactory: createStorageOptions })` y
  los servicios inyectan `StorageDisk`.
- Las credenciales se pasan explícitas (`S3_ACCESS_KEY`/`S3_SECRET_KEY`) para no depender de las `AWS_*` del
  entorno.
- Construir el `S3Disk` no hace red: **la API arranca con MinIO caído**. Solo fallan la subida y la lectura de
  imágenes, con 503 `storage_unavailable`; el resto del catálogo sigue funcionando. `/api/v1/health` no revisa el
  almacenamiento, para no responder 503 por algo que no impide operar.
- Los errores del almacenamiento se registran con `warn` y solo `{ code, operation, upstreamStatus }`, nunca el
  objeto de error completo ni URLs firmadas o credenciales.

Variables (validadas con zod al arrancar; si falta una obligatoria la API no arranca y el mensaje nombra la
clave sin mostrar valores):

| Variable | Obligatoria | Defecto | Uso |
| --- | :-: | --- | --- |
| `S3_ENDPOINT` | no | endpoint regional de AWS | `http://127.0.0.1:9000` en local (MinIO) |
| `S3_REGION` | no | `us-east-1` | región |
| `S3_BUCKET` | sí | — | bucket de imágenes (`cobros` en local) |
| `S3_TEST_BUCKET` | no | `<S3_BUCKET>-test` | bucket de las e2e y de docker-compose |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | sí | — | usuario de la API en el almacenamiento |
| `S3_FORCE_PATH_STYLE` | no | `false` | `true` para MinIO (`http://host/bucket/clave`) |
| `IMAGE_MAX_BYTES` | no | `5242880` (5 MB) | tamaño máximo de una imagen (hasta 20 MB) |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | solo compose | — | usuario root de MinIO; la API no las usa |
| `MINIO_PORT` / `MINIO_CONSOLE_PORT` | no | `9000` / `9001` | puertos de MinIO en `127.0.0.1` |

## MinIO en local: `pgsty/minio`

- MinIO dejó de publicar imágenes de Docker de la edición comunitaria. Se usa **`pgsty/minio`** ("Silo"), un
  fork comunitario con el mismo binario, las mismas variables y el mismo CLI (`mc`).
- La imagen está fijada por tag (`RELEASE.2026-08-04T00-00-00Z`) **y por digest** del índice multi-arch
  (amd64/arm64): un tag de terceros se puede volver a publicar con otro contenido, el digest no.
- Puertos solo en `127.0.0.1`: `9000` (API S3) y `9001` (consola web). Volumen `cobros_miniodata`.
- El healthcheck ejecuta `docker/minio/provision.sh` dentro del contenedor y **aprovisiona** de forma
  idempotente: crea los buckets `S3_BUCKET` y el de pruebas como **privados**, una política `cobros-api` limitada
  a esos dos buckets (`GetObject`, `PutObject`, `DeleteObject`, `ListBucket`, `GetBucketLocation`) y el usuario
  de la API con esa política. El servicio queda `healthy` solo cuando todo eso existe. No hay un contenedor
  "init" porque `docker compose up --wait` falla cuando un contenedor termina, aunque sea con código 0.
- La API usa ese usuario de mínimo privilegio, nunca el root: no puede crear buckets ni usuarios.

## Proxy autenticado de imágenes

El cliente nunca habla con MinIO. Las imágenes se suben y se leen **a través de la API**:

- Subida: `POST /api/v1/products/:id/images` (multipart). `FileInterceptor` de `@nestjs/platform-express` con
  memoria (`MulterModule` con `fileSize = IMAGE_MAX_BYTES`, `files: 1`, `fields: 0`), validación del tipo por la
  firma con `detectContentType()` de `@nestjs/storage` y `S3Disk.put()`. El orden es: firma → producto y
  límite de 10 → `put` → transacción con bloqueo del producto. Si la transacción falla, el objeto se borra.
  No se usa `uploadToDisk()` (streaming directo) porque guardaría el objeto antes de comprobar el producto y el
  límite, y sus 413/415 no traen `errorCode`. Con 5 MB por imagen, la memoria es aceptable.
- Lectura: `GET /api/v1/products/:id/images/:imageId/content` con `Authorization`. La API busca la fila por
  organización, producto e id y responde con `serveFile()` de `@nestjs/storage` (`Content-Type` guardado,
  `ETag`, `Cache-Control: private, max-age=86400, immutable`, `nosniff`, 304 con `If-None-Match`). Flutter
  descarga los bytes con Dio y los muestra con `Image.memory`.
- No hay URLs prefirmadas. El host firmado sería `S3_ENDPOINT` (`127.0.0.1:9000`), que el emulador de Android y
  otros equipos no resuelven; además exigirían un endpoint público, CORS en el bucket y no se podrían revocar. El
  catálogo es pequeño y el ancho de banda extra en la API es aceptable.

## Claves y aislamiento

- Clave del objeto: `{organization_id}/products/{product_id}/{uuid aleatorio}.{jpg|png|webp}`. No usa el nombre
  del archivo del cliente y nunca se reutiliza (por eso la caché puede ser `immutable`). El cliente nunca ve la
  clave: las respuestas no incluyen `objectKey`.
- La CHECK `product_images_object_key_check` exige que la clave empiece con el `organization_id` de la fila.
- La lectura filtra por `organizationId` (del token), `productId` e `id`: una imagen de otra organización da 404.
- El bucket es privado: un GET anónimo directo a MinIO responde 403 (lo prueba `storage-s3.e2e-spec.ts`).

## CORS

- La ruta de imágenes usa la misma política CORS que el resto de la API (`configureApp`): en development,
  cualquier `http://localhost:<puerto>`; además `CORS_ORIGINS`.
- Dio en web pide los bytes con XHR en modo CORS, al que no se aplica `Cross-Origin-Resource-Policy:
  same-origin` de helmet, así que helmet no cambia.
- El bucket no necesita CORS porque el navegador nunca habla con MinIO.

## Preparación offline

El catálogo se diseñó para el futuro `/sync/pull` del POS sin red. El cursor será `(updated_at, id)` por
organización, y todo cambio que el POS deba descargar mueve `updated_at`:

- Crear o editar cualquier fila: Prisma pone `updated_at` (`@updatedAt`). El SQL crudo de `sequences` lo pone a
  mano.
- Cambio de precio: la fila cerrada (`valid_to`) y la nueva quedan con `updated_at` nuevo.
- Quitar un código de barras o una imagen (borrado físico): en la misma transacción se "toca" el padre (la
  variante o el producto). El sync reemplazará el conjunto de códigos o imágenes del padre que cambió; no hacen
  falta lápidas.
- Cambio de principal (código o imagen) y reordenar imágenes: se actualizan las filas afectadas y se toca el
  padre.
- `sequences` no se sincroniza: es estado del servidor (contadores de SKU y de código interno).
- Las ocho tablas del catálogo (`units`, `categories`, `brands`, `products`, `product_variants`,
  `product_prices`, `barcodes`, `product_images`) tienen índice `(organization_id, updated_at)`.
