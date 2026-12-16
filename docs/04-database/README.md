# 04 - Base de datos

PostgreSQL 18 en Docker (`postgres:18-alpine`), puerto `5433` del host. Acceso con Prisma 7.

## Comandos

```bash
npm run db:up            # levanta postgres y redis
npm run prisma:migrate   # crea/aplica migraciones en desarrollo (prisma migrate dev)
npm run prisma:deploy    # aplica migraciones pendientes sin crear nuevas (prisma migrate deploy)
npm run prisma:generate  # regenera el cliente en src/generated/prisma
npm run prisma:studio    # explorador web de datos
```

## Migraciones

| Migración    | Contenido                                     |
| ------------ | --------------------------------------------- |
| `init_infra` | `CREATE EXTENSION IF NOT EXISTS citext;`      |

Las convenciones para los modelos futuros están en `../02-architecture/README.md`.

## Conexión manual

```bash
docker compose exec postgres psql -U cobros -d cobros
```
