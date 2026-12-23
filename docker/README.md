# docker/

Archivos de apoyo para Docker. Los servicios se definen en `../docker-compose.yml`.

## Servicios

| Servicio   | Imagen               | Puerto en el host                  | Volumen            |
| ---------- | -------------------- | ---------------------------------- | ------------------ |
| `postgres` | `postgres:18-alpine` | `127.0.0.1:5433`                   | `cobros_pgdata`    |
| `redis`    | `redis:8-alpine`     | `127.0.0.1:6379`                   | `cobros_redisdata` |
| `minio`    | `pgsty/minio`        | `127.0.0.1:9000` y `127.0.0.1:9001` | `cobros_miniodata` |
| `api`      | `Dockerfile` local   | `127.0.0.1:3000`                   | (ninguno)          |

- Los puertos solo escuchan en `127.0.0.1`, así los servicios no quedan expuestos en la red local.
- PostgreSQL usa el puerto 5433 del host para no chocar con un PostgreSQL instalado en 5432.
- `api` solo se levanta con el perfil `api` (`npm run api:docker`). En desarrollo normal la API corre en el host con `npm run start:dev`.
- Las credenciales salen de `.env` (copia de `.env.example`).

## MinIO (imágenes del catálogo)

- `minio` es el almacenamiento S3 local de las imágenes de producto. La imagen es `pgsty/minio`, fork comunitario de MinIO (mismo binario y CLI `mc`), fijada por tag y digest.
- `9000` es la API S3 (la que usa la API con `S3_ENDPOINT=http://127.0.0.1:9000`) y `9001` la consola web.
- El healthcheck ejecuta `minio/provision.sh` dentro del contenedor: crea los buckets privados (`S3_BUCKET` y el de pruebas, `S3_TEST_BUCKET` o `<S3_BUCKET>-test`), una política limitada a ellos y el usuario de la API (`S3_ACCESS_KEY`/`S3_SECRET_KEY`). El servicio queda `healthy` solo cuando todo eso existe. Es idempotente.
- Consola: abre <http://127.0.0.1:9001> y entra con `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` de `.env`. Ese usuario root solo sirve para administrar MinIO; la API nunca lo usa.
- Desde la terminal: `docker exec cobros-minio-1 mc ls local/` lista los buckets (el alias `local` lo crea el healthcheck).

## Comandos

```bash
npm run db:up      # levanta postgres, redis y minio y espera a que estén sanos
npm run db:logs    # sigue los logs
npm run db:down    # detiene los contenedores (los datos quedan en los volúmenes)
docker compose down -v   # borra también los volúmenes (se pierden los datos)
```

## Pendiente

Aquí irá la configuración de nginx (proxy inverso) cuando exista un servidor.
