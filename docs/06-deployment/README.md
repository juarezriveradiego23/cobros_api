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
npm run db:up          # postgres (5433) y redis (6379)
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

## API en Docker (opcional)

```bash
npm run api:docker    # construye la imagen (Dockerfile multi-etapa) y levanta postgres, redis y api
```

La imagen no aplica migraciones al arrancar; aplícalas antes con `npm run prisma:deploy`.

## Pendiente (cuando haya servidor)

- nginx como proxy inverso con HTTPS.
- Sentry para errores.
- Secretos reales fuera del repositorio (los de `.env.example` son solo de desarrollo).
