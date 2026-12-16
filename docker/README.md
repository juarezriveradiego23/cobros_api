# docker/

Archivos de apoyo para Docker. Los servicios se definen en `../docker-compose.yml`.

## Servicios

| Servicio   | Imagen               | Puerto en el host  | Volumen            |
| ---------- | -------------------- | ------------------ | ------------------ |
| `postgres` | `postgres:18-alpine` | `127.0.0.1:5433`   | `cobros_pgdata`    |
| `redis`    | `redis:8-alpine`     | `127.0.0.1:6379`   | `cobros_redisdata` |
| `api`      | `Dockerfile` local   | `127.0.0.1:3000`   | (ninguno)          |

- Los puertos solo escuchan en `127.0.0.1`, así los servicios no quedan expuestos en la red local.
- PostgreSQL usa el puerto 5433 del host para no chocar con un PostgreSQL instalado en 5432.
- `api` solo se levanta con el perfil `api` (`npm run api:docker`). En desarrollo normal la API corre en el host con `npm run start:dev`.
- Las credenciales salen de `.env` (copia de `.env.example`).

## Comandos

```bash
npm run db:up      # levanta postgres y redis y espera a que estén sanos
npm run db:logs    # sigue los logs
npm run db:down    # detiene los contenedores (los datos quedan en los volúmenes)
docker compose down -v   # borra también los volúmenes (se pierden los datos)
```

## Pendiente

Aquí irá la configuración de nginx (proxy inverso) cuando exista un servidor.
