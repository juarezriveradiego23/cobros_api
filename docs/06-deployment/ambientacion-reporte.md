# Reporte de ambientación

Fecha: 2026-12-16. Entorno: equipo Linux local (sin servidor). No se usó `sudo` en ningún paso automatizado.

Repositorios:

- Backend: `/var/www/html/cobros/cobros_api` (NestJS + Prisma + PostgreSQL + Redis/BullMQ), sin remoto.
- Frontend: `/var/www/html/cobros/cobros_front` (Flutter con `package:flutter/material.dart`), remoto `origin` = `https://github.com/juarezriveradiego23/cobros_front.git`.

Ambos repos usan formato de objetos **SHA-256** y la identidad local `juarezriveradiego23 <juarezriveradiego23@gmail.com>`.

## 1. Qué se instaló y generó

### Backend (`cobros_api`)

- Scaffold NestJS 12 en modo ESM (`npx -y @nestjs/cli@12.0.15 new ... --type esm`).
- Configuración base: variables de entorno validadas con zod, Prisma con `@prisma/adapter-pg`, cliente Redis (ioredis), BullMQ sin colas registradas, logs con pino (`nestjs-pino`, `pino-pretty` en desarrollo, redact de `authorization`/`cookie`/`set-cookie`), Swagger en `/api/docs`, helmet, CORS para `localhost`/`127.0.0.1` con puerto variable.
- Health check `GET /api/v1/health` (terminus) que revisa PostgreSQL y Redis; responde 200 o 503 sin exponer URLs ni credenciales.
- Prisma sin modelos de dominio; cliente generado en `src/generated/prisma` (ignorado en git). Migración inicial `prisma/migrations/20261216200434_init_infra/` que crea la extensión `citext`.
- `docker-compose.yml`: `postgres:18-alpine` en `127.0.0.1:5433` y `redis:8-alpine` en `127.0.0.1:6379`, volúmenes `cobros_pgdata` y `cobros_redisdata`. Perfil `api` con `Dockerfile` (no probado, ver pendientes).
- `.env.example` con valores `dev-only-change-me-...`; `.env` real ignorado.
- Pruebas unitarias y e2e con vitest, lint con oxlint, formato con prettier.
- CI en `.github/workflows/ci.yml`.
- Documentación en `docs/01-requirements` … `docs/07-user-manual`, `docker/README.md` y `README.md`.
- `.gitattributes` (LF por defecto, CRLF para bat/cmd/ps1) y `.editorconfig`.

### Frontend (`cobros_front`)

- Plataformas generadas con `flutter create --platforms=ios,windows,linux,macos` (ya existían `android/` y `web/`).
- Dependencias base; `material_ui` eliminado y reemplazado por `package:flutter/material.dart`, como pidió el usuario.
- Estructura `lib/app/`, `lib/core/`, `lib/features/`, `lib/shared/`. Única feature: `health`.
- Configuración por compilación con `--dart-define-from-file`: `config/dev.json` (`http://localhost:3000`) y `config/android-emulator.json` (`http://10.0.2.2:3000`).
- Base local Drift (`AppDatabase`) con código generado por `build_runner` versionado. Assets web de Drift `web/sqlite3.wasm` y `web/drift_worker.js` (release `drift-2.36.0`).
- Cliente HTTP Dio (`dio_factory.dart` en Dart puro, `dio_provider.dart` para Riverpod), pantalla de health y script `tool/check_health.dart`.
- Pruebas: unitarias, de widget y `integration_test/app_test.dart`.
- CI en `.github/workflows/ci.yml` (Flutter 3.50.3), `README.md` con instrucciones Linux y Windows.
- `.gitattributes` (además marca wasm, jar, keystore como `binary`) y `.editorconfig`.
- Android SDK configurado en `/home/diego/Android/Sdk`: build-tools 36.0.0, plataformas android-35, android-36, android-37.0, NDK 28.2.13676358 (descargado por Gradle). Licencias aceptadas.

## 2. Versiones

### Herramientas

| Componente | Versión |
| --- | --- |
| Flutter | 3.50.3 stable (framework 493b58a7f9, engine 9512202666) |
| Dart / DevTools | 3.14.3 / 2.61.0 |
| Java (Android Studio JBR) | OpenJDK 25.0.4.1 |
| Node / npm | v24.24.0 (nvm) / 11.21.3 |
| git | 2.34.1 |
| Docker engine / compose | 29.1.3 / 2.40.3 |
| Toolchain Linux | clang 14.0.0, cmake 3.22.1, ninja 1.10.1, pkg-config 0.29.2, libgtk-3-dev 3.24.33, libsecret-1-dev 0.20.5 |

### Imágenes Docker

| Imagen | Versión resuelta |
| --- | --- |
| `postgres:18-alpine` | PostgreSQL 18.7 (`postgres@sha256:5a7b763f3942…`) |
| `redis:8-alpine` | Redis 8.12.2 (`redis@sha256:7c001f908c1f…`) |

### Backend (package.json)

| Paquete | Versión |
| --- | --- |
| @nestjs/cli (scaffold) | 12.0.15 |
| @nestjs/core / common / platform-express | 12.7.2 |
| @nestjs/config | 12.1.1 |
| @nestjs/terminus | 12.2.1 |
| @nestjs/bullmq / bullmq | 12.0.2 / 6.7.15 |
| ioredis | 6.2.0 |
| @nestjs/swagger | 12.1.3 |
| nestjs-pino / pino / pino-http / pino-pretty | 5.3.2 / 10.4.0 / 11.0.0 / 13.2.0 |
| helmet | 9.0.0 |
| zod | 4.6.7 |
| class-validator / class-transformer | 0.15.1 / 0.5.1 |
| prisma / @prisma/client / @prisma/adapter-pg | 7.10.1 (fijado exacto, sin `^`) |
| typescript / vitest / oxlint | 6.0.3 / 4.1.12 / 1.98.0 |
| dotenv | 18.0.10 |

Prisma 8 está en RC (`latest` = `8.0.0-rc.43`) y no se usó a propósito.

### Frontend (pubspec.lock)

| Paquete | Versión |
| --- | --- |
| flutter_riverpod / riverpod | 3.5.0 / 3.5.0 |
| go_router | 18.2.1 |
| dio | 5.11.1 |
| drift / drift_dev | 2.36.0 / 2.36.0 |
| drift_flutter | 0.3.1 |
| sqlite3 | 3.9.3 |
| flutter_secure_storage | 11.2.0 |
| mobile_scanner | 7.5.1 |
| uuid / decimal / intl / path_provider | 4.7.0 / 3.2.7 / 0.20.3 / 2.1.6 |
| build_runner / flutter_lints | 2.17.2 / 6.0.0 |

## 3. Verificaciones

### Backend sin Docker

| Comando | Resultado |
| --- | --- |
| `npm ls --depth=0` | exit 0, sin errores de peers |
| `npx prisma --version` | prisma y @prisma/client 7.10.1 |
| `npm run prisma:generate` | cliente 7.10.1 generado en `./src/generated/prisma` |
| `npm run lint` (oxlint) | sin hallazgos |
| `npm run build` y `npx tsc --noEmit` | OK |
| `npm test` | 3 archivos, 11 pruebas OK |
| `npx prettier --check` | OK |
| `docker compose config -q` | exit 0 |
| `node dist/main.js` sin BD ni Redis | health 503 con `database` y `redis` down, `/api/docs` 200 |
| `npm audit` | 5 avisos "high" solo en herramientas de desarrollo (`effect` vía CLI de prisma, `minimatch` vía `@nestjs/cli`); no se aplicó el arreglo propuesto (bajar a prisma 6) |

### Backend con Docker

Los comandos docker se ejecutaron con `sg docker -c "..."` porque la sesión actual no tiene activo el grupo `docker`.

| Comando | Resultado |
| --- | --- |
| `docker compose up -d --wait` | `cobros-postgres-1` y `cobros-redis-1` healthy |
| `npx prisma migrate dev --create-only --name init_infra` | migración creada; `pg_extension` muestra `citext 1.8` |
| `npx prisma migrate status` | "Database schema is up to date!" |
| `npm run test:e2e` | 1 prueba OK (health 200 con database y redis up) |
| `curl /api/v1/health` | 200 `{"status":"ok",...}` |
| `docker compose stop redis` + health | 503 con `redis: down`; tras `start`, vuelve a 200 |
| Búsqueda de secretos en `/tmp/cobros_api.log` | 0 coincidencias |

El PostgreSQL 14 del host en `127.0.0.1:5432` no se tocó.

### Frontend

| Comando | Resultado |
| --- | --- |
| `flutter pub get` | OK |
| `dart run build_runner build --delete-conflicting-outputs` | OK, `.g.dart` al día |
| `flutter analyze` | No issues found |
| `flutter test` | 7/7 OK (2 Drift en memoria, 3 HealthApi con adaptador falso, 2 widget) |
| `flutter build web --dart-define-from-file=config/dev.json` | OK, incluye `sqlite3.wasm` y `drift_worker.js` |
| `flutter build linux --dart-define-from-file=config/dev.json` | OK, `build/linux/x64/release/bundle/cobros_front` |
| `flutter build apk --debug --dart-define-from-file=config/android-emulator.json` | OK al tercer intento con `JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true` (fallo de red IPv6 de Gradle) |
| `flutter doctor` | "No issues found!" |

### Integración front-back

| Prueba | Resultado |
| --- | --- |
| `dart run tool/check_health.dart http://localhost:3000` | `status: ok`, `database: up`, `redis: up`, exit 0 |
| Mismo script con Redis detenido | `status: error`, `redis: down`, exit 1 |
| Preflight CORS desde `http://localhost:8080`, `:54321`, `http://127.0.0.1:61234` | 204 con `Access-Control-Allow-Origin` del origen |
| Preflight CORS desde `http://evil.example` | 404 sin cabeceras CORS (el navegador lo bloquea) |
| Respuesta 503 | incluye `Access-Control-Allow-Origin`, Dio en web puede leer el cuerpo |
| Contrato JSON de health | coincide con lo que lee `health_status.dart` |
| Historial git de ambos repos | sin `.env`, `build/`, `node_modules/`, `.agents/`, keystores ni secretos |

## 4. Pendientes para el usuario

- **Grupo docker**: `diego` ya está en el grupo `docker`, pero la sesión actual no lo tiene activo. Cerrar sesión y volver a entrar (o reiniciar) para usar `docker` sin `sg docker -c`.
- **Paquetes apt y build Linux**: los paquetes `clang cmake ninja-build pkg-config libgtk-3-dev libsecret-1-dev` ya estaban instalados y `flutter build linux` funcionó. No hace falta nada en este equipo. En otro equipo Linux, instalarlos con `sudo apt install ...`.
- **Remoto del backend**: `cobros_api` no tiene `origin`. Crear el repositorio en GitHub y hacer push para poder clonarlo en el equipo Windows.
- **Equipo Windows**: Git for Windows 2.42 o superior (necesario para SHA-256), clonar con `git clone -c core.autocrlf=false <url>`, Flutter 3.50.3, Visual Studio 2022 con "Desktop development with C++", Android Studio con cmdline-tools, Chrome, Node 24, Docker Desktop. Seguir `docs/06-deployment/README.md` y el `README.md` del front.
- **Prueba visual en Chrome**: `flutter run -d chrome --web-port 8080 --dart-define-from-file=config/dev.json` con la API corriendo, para confirmar que Drift abre en web.
- **Prueba de integración**: ejecutar una vez `flutter test integration_test -d linux`.
- **applicationId**: cambiar `com.example.cobros_front` por el identificador real antes de publicar.
- **Swagger en producción**: hoy se monta siempre; limitarlo a desarrollo antes de exponer un servidor.
- **Perfil Docker `api`**: `npm run api:docker` no se probó; la imagen no aplica migraciones y CORS solo acepta los orígenes exactos de `CORS_ORIGINS`.
- **Assets web de Drift**: si se actualiza `drift`, volver a descargar `web/sqlite3.wasm` y `web/drift_worker.js` de la misma versión.
- **`flutter/material.dart` obsoleto**: Flutter 3.50 lo marca `@Deprecated` (sugiere `material_ui`). Se usa por pedido del usuario con `// ignore: deprecated_member_use`. Si Flutter lo elimina, habrá que migrar.
- **Disco**: `/` está al 99 % (~1.6 GB libres). `flutter clean` libera `build/`; Gradle (~2.3 GB) y el NDK (~2.1 GB) ocupan bastante.
- **Contenedores**: `cobros-postgres-1` y `cobros-redis-1` siguen corriendo. Detenerlos con `npm run db:down` o `docker compose stop` cuando no se usen.

## 5. Ramas y commits

En los dos repos `main` quedó intacta. `feature/ambientacion` se integra en `develop` con `git merge --no-ff` ("Merge feature/ambientacion into develop"). No se hizo push.

### cobros_api

- `main` y `develop` parten de `f03063f chore: creacion del proyecto (scaffold NestJS 12)`.
- `feature/ambientacion`:

```
docs: reporte de ambientacion (este archivo)
d235528 chore: migracion inicial init_infra (citext) y nombres de volumenes
f7f9371 docs: documentacion inicial
45f5bca chore: docker compose (postgres 18, redis 8), dockerfile y ci
1b0a4a6 feat: health check de postgres y redis
41dce07 feat: configuracion base (entorno validado, prisma, redis, bullmq, logs, swagger, cors)
2cdb607 chore: configuracion de prisma sin modelos de dominio
edcaf99 chore: dependencias base (config, terminus, swagger, bullmq, pino, prisma 7.10.1)
f03063f chore: creacion del proyecto (scaffold NestJS 12)
```

### cobros_front

- `main` y `develop` parten de `53f6fe6 creacion del proyecto` (igual a `origin/main`).
- `feature/ambientacion`:

```
f26c559 docs: readme y ci
8f82725 test: pruebas de health check, pantalla y base local
274113c feat: health check y app base
978248f feat: estructura base, configuracion y base de datos local
da80464 chore: dependencias base y reemplazo de material_ui por flutter/material
1b995a5 chore: generar plataformas ios, macos, linux y windows
46f89de chore: configuracion git multiplataforma
53f6fe6 creacion del proyecto
```
