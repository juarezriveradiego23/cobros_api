# 03 - API

## Documentos

- [Autenticación, usuarios, roles y sucursales](auth.md): login con usuario y PIN, refresh, cookie web,
  administración de usuarios y catálogo de `errorCode`.
- [Catálogo de productos](catalogo.md): productos, variantes, precios con IVA incluido e historial, códigos de
  barras, imágenes (subida multipart y lectura por la API), categorías, marcas, unidades, tipos de respuesta,
  `errorCode` del catálogo y ejemplos con curl.
- [Inventario](inventario.md): almacenes, existencias, buscador de variantes, kardex, mínimos, ajustes y
  transferencias; cantidades y costos como texto, costos ocultos, idempotencia con `Idempotency-Key`, `errorCode`
  del inventario y ejemplos con curl contra `demo-b`.
- [Ventas, pagos y caja](ventas-y-caja.md): POS (ajustes, formas de pago, búsqueda y cotización), ventas,
  cancelación, transferencias por verificar, cajas, sesiones, efectivo, cortes, datos del ticket, autorización de
  supervisor, idempotencia, `errorCode` y ejemplos con curl contra `demo-b`.
- [Compras y proveedores](compras.md): proveedores con contactos, órdenes de compra (borrador, autorizar, cerrar,
  cancelar), recepciones parciales y recepción directa, filtros de vencimiento, costos ocultos, idempotencia (200 y
  201 también en la repetición), `errorCode` y ejemplos con curl contra `demo-b`.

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
- CORS permite las cabeceras `Accept`, `Content-Type`, `Authorization`, `X-Cobros-Client` e
  `Idempotency-Key`, con credenciales, y expone `Retry-After` e `Idempotent-Replayed`.
- Rate limiting por IP (`@nestjs/throttler`): 429 `too_many_requests` con `Retry-After`. Límites en
  `../04-business-rules/pin-y-bloqueo.md`.
- Todas las rutas piden `Authorization: Bearer` salvo `health`, `auth/login`, `auth/refresh` y `auth/logout`.
- Logs estructurados con pino (`nestjs-pino`). En development se muestran con `pino-pretty`;
  en otros entornos, JSON. Las cabeceras `authorization`, `cookie` y `set-cookie` se ocultan, igual que
  los campos `pin`, `currentPin`, `newPin`, `temporaryPin`, `refreshToken` y `accessToken` de los cuerpos, el PIN
  del supervisor (`supervisor.pin`) y las referencias de pago (`payments[*].reference`, `reference`).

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
