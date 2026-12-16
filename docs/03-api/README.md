# 03 - API

## Rutas

- Todas las rutas empiezan con `/api` y llevan versión en la URI. La versión por defecto es `v1`:
  `GET /api/v1/...`.
- Documentación Swagger (OpenAPI): `http://localhost:3000/api/docs`
  (JSON en `http://localhost:3000/api/docs-json`).

## Comportamiento global

- `ValidationPipe` con `whitelist`, `forbidNonWhitelisted` y `transform`: los campos que no estén
  en el DTO producen 400.
- `helmet` con su configuración por defecto (cabeceras de seguridad y CSP).
  Nota: la CSP incluye `upgrade-insecure-requests`. Chrome y Firefox no lo aplican a `localhost`,
  pero si Swagger se abre por una IP de la red sobre HTTP, el navegador puede bloquear sus recursos.
- CORS: con `NODE_ENV=development` se permite cualquier `http://localhost:<puerto>` y
  `http://127.0.0.1:<puerto>`. Además se permiten los orígenes exactos de `CORS_ORIGINS`
  (separados por coma). Los demás orígenes no reciben `Access-Control-Allow-Origin`.
- Logs estructurados con pino (`nestjs-pino`). En development se muestran con `pino-pretty`;
  en otros entornos, JSON. Las cabeceras `authorization`, `cookie` y `set-cookie` se ocultan.

## Health check

`GET /api/v1/health` revisa PostgreSQL (`SELECT 1`) y Redis (`PING`), con 1.5 s de límite cada uno.

200 cuando todo responde:

```json
{
  "status": "ok",
  "info": { "database": { "status": "up" }, "redis": { "status": "up" } },
  "error": {},
  "details": { "database": { "status": "up" }, "redis": { "status": "up" } }
}
```

503 cuando algo falla. El servicio caído aparece en `error` y `details` con un mensaje genérico
(`unreachable`, `timeout`), nunca con URLs ni credenciales:

```json
{
  "status": "error",
  "info": { "database": { "status": "up" } },
  "error": { "redis": { "status": "down", "message": "unreachable" } },
  "details": {
    "database": { "status": "up" },
    "redis": { "status": "down", "message": "unreachable" }
  }
}
```

El cliente Flutter lee `status`, `details.database.status` y `details.redis.status`.
