# cobros_api

API de la plataforma integral comercial **Cobros**. NestJS 12 + PostgreSQL 18 (Prisma 7) + Redis 8 (BullMQ).

El cliente Flutter está en el repositorio `cobros_front`.

## Requisitos

- **Node.js 24.7 o superior** (`.nvmrc`), también en Windows. El hash de los PIN usa
  `crypto.argon2` de Node, que no existe en versiones anteriores. Compruébalo con `node -v`.
  - Linux/macOS con nvm: `nvm install 24` y `nvm use 24`.
  - Windows con [nvm-windows](https://github.com/coreybutler/nvm-windows): `nvm install 24` y
    `nvm use 24` (en una terminal nueva después de instalarlo).
- Docker con Compose v2 y Git.

Guía completa para Linux y Windows en [`docs/06-deployment`](docs/06-deployment/README.md).

## Inicio rápido

```bash
cp .env.example .env        # en PowerShell: Copy-Item .env.example .env
npm install                 # instala dependencias y genera el cliente Prisma
npm run db:up               # postgres en 127.0.0.1:5433 y redis en 127.0.0.1:6379
npm run prisma:migrate      # aplica las migraciones
npm run db:seed             # organización demo, roles, permisos y usuario admin
npm run start:dev           # API en http://localhost:3000
```

- Health check: <http://localhost:3000/api/v1/health>
- Swagger: <http://localhost:3000/api/docs> (no se publica con `NODE_ENV=production`)

## Scripts

| Script                    | Qué hace                                                    |
| ------------------------- | ----------------------------------------------------------- |
| `npm run start:dev`       | API en modo desarrollo con recarga                          |
| `npm run build`           | compila a `dist/`                                           |
| `npm run start:prod`      | ejecuta `dist/main.js`                                      |
| `npm run lint`            | oxlint con reglas que usan tipos                            |
| `npm run format`          | prettier sobre `src/` y `test/`                             |
| `npm test`                | pruebas unitarias (Vitest)                                  |
| `npm run test:e2e`        | pruebas e2e (necesitan `npm run db:up`)                     |
| `npm run test:cov`        | cobertura                                                   |
| `npm run prisma:generate` | regenera el cliente Prisma                                  |
| `npm run prisma:migrate`  | `prisma migrate dev`                                        |
| `npm run prisma:deploy`   | `prisma migrate deploy`                                     |
| `npm run prisma:studio`   | explorador de datos                                         |
| `npm run db:seed`         | seed idempotente (admin con `SEED_ADMIN_PIN` de `.env`)     |
| `npm run db:up`           | levanta postgres y redis y espera a que estén sanos         |
| `npm run db:down`         | detiene los contenedores (los datos se conservan)           |
| `npm run db:logs`         | logs de los contenedores                                    |
| `npm run api:docker`      | construye y levanta también la API en Docker                |

## Documentación

| Carpeta                                          | Contenido                                 |
| ------------------------------------------------ | ----------------------------------------- |
| [`docs/01-requirements`](docs/01-requirements)   | requerimientos                            |
| [`docs/02-architecture`](docs/02-architecture)   | arquitectura, decisiones y convenciones   |
| [`docs/03-api`](docs/03-api)                     | rutas, CORS, logs y contrato del health   |
| [`docs/04-database`](docs/04-database)           | base de datos y migraciones               |
| [`docs/05-testing`](docs/05-testing)             | pruebas                                   |
| [`docs/06-deployment`](docs/06-deployment)       | entorno en Linux y Windows, Docker        |
| [`docs/07-user-manual`](docs/07-user-manual)     | manual de usuario                         |

## Ramas

- `main`: versión estable.
- `develop`: integración.
- `feature/*`: trabajo en curso; se integra a `develop` con `merge --no-ff`.
