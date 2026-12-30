# 06 - Entorno de desarrollo y despliegue

Por ahora solo hay entorno local (no hay servidor). Se trabaja en dos equipos: uno con Linux y otro con Windows.

## Requisitos comunes

- Node.js 24 (la versión está en `.nvmrc`) y npm 11.
- Docker con Docker Compose v2 (`docker compose version`).
- Git reciente. Este repositorio usa **SHA-256** como formato de objetos; Git 2.42 o superior lo maneja bien.

## Linux

```bash
# Node con nvm
nvm install        # lee .nvmrc
nvm use

# Docker: el usuario debe poder usar docker sin sudo
sudo apt install docker.io docker-compose-v2
sudo usermod -aG docker "$USER"   # cerrar sesión y volver a entrar

git clone <url> cobros_api && cd cobros_api
cp .env.example .env
npm install            # también genera el cliente Prisma
npm run db:up          # postgres (5433), redis (6379) y minio (9000/9001)
npm run prisma:migrate
npm run start:dev      # http://localhost:3000/api/v1/health
```

Si en el equipo hay un PostgreSQL instalado en el puerto 5432, no hay conflicto: el de Docker usa 5433.

## Windows

1. Instalar **Docker Desktop** con el backend **WSL2** y dejarlo abierto.
2. Instalar Node 24 con **nvm-windows** (`nvm install 24` y `nvm use 24`) o con **fnm** (`fnm use`, lee `.nvmrc`).
3. Instalar **Git for Windows** reciente (2.42 o superior por los repos SHA-256) y configurar:
   ```powershell
   git config --global core.autocrlf false
   ```
   Los finales de línea los controla `.gitattributes` (LF en todo, CRLF solo en `.bat`, `.cmd`, `.ps1`).
4. En PowerShell:
   ```powershell
   git clone <url> cobros_api; cd cobros_api
   Copy-Item .env.example .env
   npm install
   npm run db:up
   npm run prisma:migrate
   npm run start:dev
   ```

Los scripts de `package.json` no usan sintaxis de bash, así que funcionan igual en PowerShell y CMD.
Las URLs usan `127.0.0.1` en vez de `localhost` para que Windows no intente conectar por IPv6 (`::1`).

## MinIO (imágenes del catálogo)

`npm run db:up` (`docker compose up -d --wait`) también levanta MinIO y espera a que quede `healthy`. Sirve
igual en Linux y en Docker Desktop de Windows (la ruta relativa `./docker/minio` del volumen funciona en los
dos; `start_interval` del healthcheck pide Docker Engine 25 o superior, que trae Docker Desktop actual).

| Qué | Dónde |
| --- | --- |
| API S3 | `http://127.0.0.1:9000` (`S3_ENDPOINT` de `.env`) |
| Consola web | <http://127.0.0.1:9001>, usuario `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` de `.env` |
| Buckets | `cobros` (`S3_BUCKET`, desarrollo) y `cobros-test` (pruebas e2e), privados |
| Usuario de la API | `S3_ACCESS_KEY` / `S3_SECRET_KEY`, con la política `cobros-api` (solo esos buckets) |
| Volumen | `cobros_miniodata` |

- Los puertos solo escuchan en `127.0.0.1`. Si 9000 o 9001 están ocupados, cambia `MINIO_PORT` /
  `MINIO_CONSOLE_PORT` y `S3_ENDPOINT` en `.env`.
- La imagen es `pgsty/minio` (fork comunitario; MinIO ya no publica imágenes de la edición comunitaria), fijada
  por tag y digest. Detalle en `../02-architecture/almacenamiento.md`.
- El healthcheck aprovisiona buckets, política y usuario una vez por contenedor (deja una marca en `/tmp`). Si
  cambias `S3_BUCKET`, `S3_TEST_BUCKET`, `S3_ACCESS_KEY` o `S3_SECRET_KEY` en `.env`, recrea el contenedor para
  que vuelva a aprovisionar (los objetos quedan en el volumen):
  ```bash
  docker compose up -d --force-recreate minio
  ```
- Revisar desde la terminal (Linux y PowerShell):
  ```bash
  docker exec cobros-minio-1 mc ls local/                     # buckets
  docker exec cobros-minio-1 mc ls --recursive local/cobros   # objetos de desarrollo
  ```
- La API arranca aunque MinIO esté caído; solo la subida y la lectura de imágenes responden 503
  `storage_unavailable`.

### Producción

- Usar un bucket **privado** (sin acceso anónimo ni política pública) de S3 u otro compatible. No hace falta
  CORS en el bucket: el navegador nunca habla con él, las imágenes pasan por la API.
- Crear una clave de acceso solo para la API con la misma política que `docker/minio/provision.sh`: `s3:GetObject`,
  `s3:PutObject`, `s3:DeleteObject`, `s3:ListBucket` y `s3:GetBucketLocation` sobre ese bucket
  (`arn:aws:s3:::<bucket>` y `arn:aws:s3:::<bucket>/*`), nada más. Nunca usar la cuenta root ni una clave con
  permisos de administración.
- Variables: `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` (fuera del repositorio), `S3_REGION`, `S3_ENDPOINT`
  solo si no es AWS, y `S3_FORCE_PATH_STYLE=true` solo si el proveedor lo pide. `MINIO_*` y `S3_TEST_BUCKET` no
  se usan en producción.
- El bucket lo crea la infraestructura, no la API (la API no tiene permiso para crear buckets).

## API en Docker (opcional)

```bash
npm run api:docker    # construye la imagen (Dockerfile multi-etapa) y levanta postgres, redis, minio y api
```

Dentro del perfil `api`, la API usa `S3_ENDPOINT=http://minio:9000` y espera a que MinIO esté sano.

La imagen no aplica migraciones al arrancar; aplícalas antes con `npm run prisma:deploy`.

## Reportes

- [Inventario (fase 4, existencias)](inventario-reporte.md): lo implementado, decisiones, verificación en vivo,
  commits y pendientes.
- [POS, ventas, pagos y cajas (fases 5 y 6)](pos-ventas-caja-reporte.md): lo implementado, decisiones (incluidas
  las existencias negativas), verificación, commits, pruebas manuales pendientes en Android y Windows y pendientes.
- [Compras y proveedores (fase 7)](compras-reporte.md): lo implementado, decisiones D1–D22 y R1–R4, verificación,
  commits, pruebas manuales pendientes en Android y Windows y pendientes.

## Pendiente (cuando haya servidor)

- nginx como proxy inverso con HTTPS.
- Sentry para errores.
- Secretos reales fuera del repositorio (los de `.env.example` son solo de desarrollo).
