# 05 - Pruebas

Se usa Vitest.

| Tipo     | Dónde                                         | Comando             | Necesita Docker |
| -------- | --------------------------------------------- | ------------------- | --------------- |
| Unitaria | `src/**/*.spec.ts`, `test/support/*.spec.ts`  | `npm test`          | No              |
| e2e      | `test/**/*.e2e-spec.ts`                       | `npm run test:e2e`  | Sí              |

- Las pruebas unitarias usan dobles (`vi.fn()`) en lugar de PostgreSQL, Redis y S3.
- Las e2e levantan `AppModule` con `configureApp()`, igual que `main.ts` (`createTestApp()` en
  `test/support/app.ts`), y llaman a la API con supertest. Antes de correrlas basta con `npm run db:up`
  (PostgreSQL, Redis y MinIO sanos): la base y el bucket de pruebas se preparan solos (abajo).
- Cobertura: `npm run test:cov`.
- CI (`.github/workflows/ci.yml`) corre lint, build y pruebas unitarias.

## Base de pruebas `cobros_test`

Las e2e nunca tocan la base de desarrollo `cobros`. Corren contra `cobros_test`, en el mismo contenedor de
PostgreSQL.

- La URL sale de `resolveTestDatabaseUrl()` (`test/support/test-database.ts`): `DATABASE_URL_TEST` si existe;
  si no, `DATABASE_URL` con la base cambiada a `<nombre>_test`. Si el nombre no termina en `_test`, falla.
- Si `.env` no tiene ni `DATABASE_URL` ni `DATABASE_URL_TEST`, las e2e no arrancan y muestran
  `Falta DATABASE_URL (o DATABASE_URL_TEST) en .env para las pruebas e2e`.
- `test/support/global-setup.ts` corre una vez antes de todas: crea `cobros_test` si no existe, vacía todas las
  tablas (`truncateAppTables`, menos `_prisma_migrations`), aplica las migraciones (`prisma migrate deploy`, sin
  shell), vuelve a vaciar y corre el seed con el PIN de prueba. Vaciar **antes** de migrar evita que una migración
  que agrega una CHECK falle con las filas de la corrida anterior (la de compras exige recepción en todo
  `purchase_receipt`).

### Migración fallida en `cobros_test` (P3009)

Si una corrida de `npm run test:e2e` dejó una migración marcada como fallida en `cobros_test` (por ejemplo, con un
`global-setup.ts` viejo que migraba antes de vaciar), las corridas siguientes responden P3009. Se recupera **solo**
sobre `cobros_test`, revisando antes que el nombre de la base en la URL sea `cobros_test`:

```bash
DATABASE_URL=<url de cobros_test> npx prisma migrate resolve --rolled-back <timestamp>_<nombre>
npm run test:e2e
```

Nunca sobre `cobros` (ni `migrate resolve` ni `migrate reset`): allí se revisa el error y se corrige la migración.
- Los archivos e2e corren uno a la vez (`fileParallelism: false`) porque comparten la base.

## Entorno fijo de las e2e

De `.env` solo se toma la conexión: `DATABASE_URL`, `DATABASE_URL_TEST`, `REDIS_HOST` y `REDIS_PORT` (con
`127.0.0.1` y `6379` si faltan), y para MinIO `S3_ENDPOINT` (`http://127.0.0.1:9000` si falta), `S3_REGION`,
`S3_ACCESS_KEY`/`S3_SECRET_KEY` (`unset`/`unset-secret` si faltan, para que las e2e sin MinIO arranquen),
`S3_BUCKET` y `S3_TEST_BUCKET`. Todo lo demás lo fija `test.env` en `vitest.config.e2e.ts`, para que las e2e
den el mismo resultado en Linux y en Windows con cualquier `.env`:

- `NODE_ENV=test` (así CORS y la comprobación de `Origin` solo aceptan `CORS_ORIGINS=http://localhost:8080`),
- `LOG_LEVEL=silent`, un `JWT_ACCESS_SECRET` de prueba y los TTL por defecto,
- límites de peticiones muy altos (`throttle.e2e-spec.ts` los baja a propósito),
- `AUTH_COOKIE_SECURE=true`,
- `S3_BUCKET` = el bucket de pruebas, `S3_FORCE_PATH_STYLE=true` e `IMAGE_MAX_BYTES=5242880`.

## Almacenamiento en las e2e

- **`InMemoryDisk` por defecto.** `createTestApp()` reemplaza el disco de imágenes por un `InMemoryDisk` nuevo
  de `@nestjs/storage`, así casi ninguna e2e toca MinIO. `memoryDisk(app)` lo devuelve para revisar las claves
  guardadas (`disk.keys()`); `storageDisk(app)` devuelve el disco que use la app.
- `createTestApp({ storage: 's3' })` usa la configuración real contra MinIO (solo `storage-s3.e2e-spec.ts`).
  También acepta opciones propias de `StorageModule`, por ejemplo un `S3Disk` hacia `http://127.0.0.1:1` para
  simular el almacenamiento caído.
- **Bucket de pruebas.** `resolveTestBucket()` (`test/support/test-storage.ts`): `S3_TEST_BUCKET` si existe; si
  no, `<S3_BUCKET>-test` (`cobros-test`). Si el nombre no termina en `-test` o es igual a `S3_BUCKET`, falla:
  las e2e nunca usan el bucket de desarrollo. MinIO lo crea en su healthcheck.
- `storage-s3.e2e-spec.ts` borra en `afterAll` los objetos que crea; después de `npm run test:e2e` el bucket
  queda vacío:
  ```bash
  docker exec cobros-minio-1 mc ls --recursive local/cobros-test   # sin salida
  ```

## Ayudas para las e2e

- `test/support/fixtures.ts`: `createOrganization()` (organización con sucursal, almacén, roles y su admin,
  igual que el seed), `createUser()` (usuario con empleado, roles y PIN conocido), `countAudit()` y
  `uniqueSuffix()`. Cada prueba crea sus propios usuarios con nombres únicos y no depende de otra.
- `test/support/auth.ts`: `postLogin()`, `loginNative()` y lectura de la cookie del refresh.
- `test/support/catalog.ts`: `tokenFor()`, `bearer()`, `createProduct()` (alta por HTTP que debe dar 201),
  `unitId()` (id de una unidad sembrada) y archivos de prueba `tinyJpeg()`, `tinyPng()`, `tinyWebp()` (firma
  válida, 64 bytes) y `bigFile(bytes)`.
- `createOrganization()` ya siembra las ocho unidades de medida, igual que el seed.
- `test/support/inventory.ts`: `createWarehouse(server, token, branchId, code, extra?)` (alta por HTTP que debe dar
  201), `createVariantFor(server, token, unitId)` (producto de una variante con esa unidad), `stockIn(server,
  token, warehouseId, items)` (ajuste `initial_stock` creado y aplicado por HTTP; una vez por variante y
  almacén), `onHand(prisma, org, variant, warehouse)` (`"5.000"` o `null` sin fila), `newKey()` (UUID para
  `Idempotency-Key`) y `expectReconciled(prisma, orgId)` (la conciliación no encuentra diferencias). Cada archivo
  e2e del inventario crea sus organizaciones y llama `expectReconciled` en `afterAll`.
- `test/support/sales.ts`: `createCashRegister(prisma, org, { warehouseId?, code?, name? })` (caja directa en la BD,
  con el almacén predeterminado si no se indica), `openSession(server, token, cashRegisterId, openingFloat?, key?)`
  (`POST /cash-sessions` que debe dar 201), `createSellable(server, token, unitId, { price?, taxProfile?, name?, sku?,
  barcodes? })` (producto de una variante con precio), `priceVariant()`, `saleBody(items, payments, expectedTotal,
  extra?)`, `confirmSale(server, token, body, key?)` (`POST /sales` sin comprobar la respuesta),
  `commerceCounts(prisma, orgId)` (ventas, partidas, pagos, eventos, movimientos de efectivo e inventario, claves y
  Σ de los folios, para comprobar que nada se guardó), `createPaymentMethods()` e `insertBareSale()` (venta mínima en
  la BD para llamar al ledger directo). `createOrganization()` ya siembra las formas de pago (como el seed) pero deja
  `allow_negative_stock` apagado: la prueba que lo necesita lo enciende con `prisma.organization.update`. Los
  supervisores son usuarios de `createUser`, nunca `admin` de `demo`. Cada archivo que mueve existencias llama
  `expectReconciled` en `afterAll`.
- `test/support/purchases.ts`: `uniqueRfc(kind)`, `createSupplier(server, token, overrides)`,
  `principalWarehouse(prisma, orgId)`, `orderBody(supplierId, warehouseId, items, extra?)`, `createDraft()`,
  `authorizeOrder(server, token, id, version, key?)`, `createAuthorizedOrder(server, token, body)`,
  `reasonCommand(server, token, id, 'close' | 'cancel', reason?, key?)`, `receiveOrder(server, token, id,
  [[itemId, qty]], extra?, key?)`, `receiveDirect(server, token, body, key?)`, `purchaseCounts(prisma, orgId)`
  (órdenes, partidas, eventos, recepciones, movimientos, claves y auditorías, para comprobar que nada se guardó) y
  `purchaseCases()` (lee `purchase-cases.json`). Cada archivo de compras llama `expectReconciled` en `afterAll`.
- **Logs capturados (`LOG_SINK`).** `createTestApp({ logSink: { stream, level: 'trace' } })` manda la salida
  real de pino a un `Writable` en memoria (`src/common/log-sink.ts`). Lo usa `logs.e2e-spec.ts` para comprobar
  que los logs no tienen PIN, tokens ni cookies. En ejecución normal el sink es `null` y nada cambia.

| Archivo | Qué cubre |
| --- | --- |
| `auth.e2e-spec.ts` | Login, bloqueo (también con 10 intentos en paralelo), refresh rotativo y reutilización, cookie web y CSRF, logout, cambio y restablecimiento de PIN |
| `users.e2e-spec.ts` | Permisos del Cajero, alta/edición/baja/reactivación/restablecimiento, anti-escalada, `last_admin`, 409 por restricción y 400 por id inválido |
| `tenancy.e2e-spec.ts` | Aislamiento entre dos organizaciones (404, 400 `invalid_role`/`invalid_branch`, roles y sucursales) |
| `seed.e2e-spec.ts` | El seed es idempotente (también con `demo-b`): mismos conteos (también de saldos, movimientos, ajustes, formas de pago y cajas), `max(updated_at)` del catálogo, de `inventories`, `payment_methods`, `cash_registers`, `permissions`, `organizations` y `branches` igual; formas de pago, `caja-1`, datos del ticket y `allow_negative_stock` en `demo` y `demo-b`; `seedPosSample` no pisa datos del ticket editados ni una `caja-1` existente; el admin de `demo` sin cambios, unidades y catálogo de ejemplo con su desglose, catálogos de `demo` y `demo-b` disjuntos, EAN-13 válidos, matriz de roles igual a `ROLE_MATRIX`, existencias de ejemplo por movimientos con una fila bajo mínimo en cada organización y conciliación vacía |
| `qa-users.e2e-spec.ts` | Usuarios QA de `demo-b` (con `qa-gerente`): dos corridas sin cambios, login de los cuatro, ejemplo del POS de `demo-b` sin cambios en la segunda corrida, restablecimiento de bloqueados y de PIN distinto, `demo` intacto y error con `'demo'`; existencias de ejemplo idempotentes (`DEMOB-SEM-1K` a 72.0000), un solo ajuste inicial tras `seed()` con `demo-b` y conciliación vacía |
| `catalog-permissions.e2e-spec.ts` | 401 sin token en todas las rutas del catálogo; Cajero solo lee (403 en escrituras, también subir imagen); Almacenista sin precio, perfil ni desactivar; Gerente edita a un Almacenista |
| `catalog-tenancy.e2e-spec.ts` | Aislamiento del catálogo entre organizaciones (404 en productos, variantes, códigos e imágenes; 400 `invalid_*`); mismo SKU y código en otra organización |
| `catalog-products.e2e-spec.ts` | Alta, variantes y orden, nombres por defecto, validación, listado y búsqueda, secuencias de SKU y códigos en paralelo |
| `catalog-prices.e2e-spec.ts` | Desglose por tasa, historial, dos cambios simultáneos, cambio de perfil de IVA y `updated_at` |
| `catalog-barcodes.e2e-spec.ts` | Unicidad de SKU y códigos, mayúsculas, principal, generación en paralelo, búsqueda por código |
| `catalog-taxonomy.e2e-spec.ts` | Categorías (niveles, ciclos, inactivas), marcas y unidades (precisión y CHECK) |
| `catalog-tx.e2e-spec.ts` | Interbloqueo real → 409 `concurrent_update` |
| `catalog-images.e2e-spec.ts` | Imágenes con `InMemoryDisk`: JPEG/PNG/WebP, 415, 413, 409 y 400 sin fila ni objeto, contenido con `ETag` y 304, reordenar, principal y quitar |
| `storage-s3.e2e-spec.ts` | MinIO real: ida y vuelta, GET anónimo 403, almacenamiento caído → 503 con el catálogo respondiendo, logs sin credenciales S3, firmas ni tokens |
| `logs.e2e-spec.ts` | Logs sin secretos, también al aplicar un ajuste y recibir una transferencia, y en una venta con supervisor y referencias de tarjeta y transferencia, un PIN de supervisor incorrecto y una cancelación con supervisor desde el navegador (sin PIN, tokens, cookie ni referencias completas) |
| `inventory-ledger.e2e-spec.ts` | `InventoryLedgerService` en una transacción ajena: rollback sin movimientos, confirmación, `lines: []`, una entrada con costo sin documento (`sale_return`) recalcula el promedio, `purchase_receipt` sin `goodsReceiptId` → `Error` y con una recepción → movimiento con `goods_receipt_id`, reservas, trigger del libro, ids en mayúsculas, N1/N10 con la resolución del costo y la cancelación sin entrada previa |
| `inventory-warehouses.e2e-spec.ts` | Almacenes: alta, código repetido, predeterminado, inactivos, desactivar con existencia/transferencias/predeterminado, reactivar, idempotencia |
| `inventory-adjustments.e2e-spec.ts` | Ajustes: costo promedio por la API, precisión, conteo, existencia inicial, estados y auditoría, negativos, idempotencia de aplicar, costo sin permiso |
| `inventory-transfers.e2e-spec.ts` | Transferencias: envío y recepción con faltante y su valor, recepción en 0, estados, origen = destino (también con mayúsculas), disponible con reservado |
| `inventory-queries.e2e-spec.ts` | Kardex paginado (asc y desc), filtros de fechas y tipos; existencias por nombre sin acentos, SKU, código, almacén, bajo mínimo y `nonZero`; `search=%`; por variante y por producto; buscador por almacén; mínimos (fila sin movimiento, `null` sin fila, precisión, 404 y 409) |
| `inventory-catalog-rules.e2e-spec.ts` | Unidad bloqueada con movimientos (`unit_change_blocked`, `unit_in_use`), cantidades guardadas con más decimales que la unidad vigente, `tracksLots` rechazado y ausente |
| `inventory-permissions.e2e-spec.ts` | 401 sin token en las 25 rutas; Cajero lee sin costos y 403 en escrituras; Almacenista opera ajustes, transferencias y costos sin almacenes; rol sin `inventory.read_costs` con `unitCost` → 403; Gerente edita a un Almacenista; preflight CORS con `Idempotency-Key` |
| `inventory-tenancy.e2e-spec.ts` | Aislamiento del inventario: 404 en documentos, kardex, existencias y almacenes de otra organización; mínimo cruzado sin fila nueva; 400 con ids ajenos en cuerpos; listados sin ids ajenos |
| `inventory-concurrency.e2e-spec.ts` | Dos salidas de 4 con existencia 5 (ajustes y envíos); idempotencia seguida y en paralelo en aplicar y recibir; orden inverso de partidas sin `concurrent_update`; cambio de predeterminado frente a un envío (sondeo de `pg_stat_activity`) |
| `cash-sessions.e2e-spec.ts` | Cajas (CRUD, código repetido, sucursal y almacén ajenos, desactivar con sesión, reactivar con el almacén inactivo, `warehouse_in_use`); abrir (aperturas simultáneas, mismo usuario en dos cajas, caja inactiva o ajena), movimientos, cierre propio y ajeno con y sin motivo, corte preliminar y definitivo, idempotencia de abrir, cerrar y movimientos; AC-008 con el ejemplo de RF-11 (esperado 600.00, diferencia −10.00) |
| `pos.e2e-spec.ts` | Ajustes del POS y formas de pago; búsqueda (sin precio, existencia del almacén de la sesión, paginación, 61 caracteres → 400); por código de barras y SKU, inactiva o fuera de formato → 404; sin sesión → 409; cotización del caso A sin filas escritas, variante ajena → 400 con `line`, sin fila de saldo → `onHand "0.000"` |
| `sales-confirm.e2e-spec.ts` | Caso A guardado (partidas, desglose, Σ = 252.40), `total_mismatch` sin nada guardado ni hueco de folio, pago combinado con cambio, errores de pago, kardex con la venta, idempotencia en serie y en paralelo, sin sesión, historia tras cambiar precio y nombres, forma de pago desactivada |
| `sales-discounts.e2e-spec.ts` | Límite y autorización (casos B, D, K), supervisor con PIN correcto e incorrecto, bloqueo tras 5 fallos (login 401), cajero como supervisor sin contar intento, Gerente con 30 % |
| `sales-negative-stock.e2e-spec.ts` | Venta sin existencia con el flag encendido (N1, `isNegative`, `negative=true`) y apagado (409), N3, N9, N10, existencia inicial tras vender, ajuste y envío sobre negativo → 409 |
| `sales-list.e2e-spec.ts` | Filtros de `GET /sales` y de `GET /payments/pending-transfers` (cada uno, combinados, orden, folio en minúsculas, inválidos → 400) |
| `sales-cancel.e2e-spec.ts` | Cancelar con Gerente y con supervisor, sin motivo, ya cancelada, sesión cerrada, efectos en efectivo, tarjeta y transferencias, idempotencia |
| `payments-verify.e2e-spec.ts` | Verificar y rechazar transferencias, filtro de pago rechazado, verificar dos veces → 409, eventos y auditoría |
| `inventory-cost-resolution.e2e-spec.ts` | Costo de lo vendido sin existencia, ejemplos A–F por HTTP: resolución FIFO por existencia inicial, ajuste con costo, recepción de transferencia y cancelación; entrada sin costo que deja pendiente; venta nunca costeada (`null`, no 0); kardex (`costResolution`, `resolves`), `costPending=true` y detalle (`costStatus`); sin `inventory.read_costs`; trigger de solo inserción y aislamiento; concurrencia (20 ventas en negativo contra una entrada y 5 pares de entradas sobre el mismo negativo) |
| `refunds.e2e-spec.ts` | Reembolsos: listado y filtros, completar con transferencia (pago `refunded`, evento, auditoría enmascarada, detalle de la venta), repetición con la misma clave, otra clave → 409, 10 pares de completar simultáneos, rechazar, validación, permisos (Cajero y Almacenista 403), aislamiento y el efectivo de la cancelación (sigue saliendo de la caja; completarlo → 409) |
| `ticket-settings.e2e-spec.ts` | Datos del ticket: edición, auditoría, límites, sucursal ajena, permisos y datos vigentes en el detalle y el corte |
| `sales-permissions.e2e-spec.ts` | 401 sin token en las 28 rutas nuevas; Almacenista 403 al abrir caja, vender, listar ventas y ver cortes; Cajero 403 al cancelar sin supervisor, verificar, cerrar o ver la sesión ajena y en cajas y ticket; Gerente 403 en cajas y ticket; Cajero no ve ventas ajenas (404) y el Gerente sí; `includeInactive` por rol |
| `sales-tenancy.e2e-spec.ts` | Aislamiento: 404 en venta, cancelación, sesión, corte, cierre, movimientos, caja, pago y sucursal del ticket de otra organización; 400 con variante, caja, sucursal o almacén ajenos en cuerpos; supervisor de otra organización → 403 sin contar intento; listados sin ids ajenos |
| `sales-concurrency.e2e-spec.ts` | 20 repeticiones de dos ventas contra el cierre de la sesión (cada venta en el esperado guardado o 409 sin guardar nada); dos cajas de la misma sucursal con folios consecutivos y una venta fallida sin hueco |
| `suppliers.e2e-spec.ts` | Proveedores: alta y edición completa (`PUT` con `contacts: []` y sin `tradeName` ni `creditDays`), RFC inválido y repetido, búsqueda sin acentos, con `%` y con "null", desactivar y reactivar idempotentes con una auditoría por cambio, filtro de estado, contactos por `position`, validación y 404 de un proveedor ajeno |
| `purchase-orders.e2e-spec.ts` | Borrador con P-A, costo con 5 decimales, folios, edición con versión + 1 y sin evento, autorizar con versión vieja (`purchase_order_changed`), variante o solo el producto desactivado al autorizar (409 con `line`, la orden en `draft`), proveedor inactivo, cerrar y cancelar con su historial y auditoría, ninguna existencia movida (AC-007), almacén nuevo con orden autorizada → `warehouse_has_open_purchase_orders` |
| `purchase-receipts.e2e-spec.ts` | Recepciones parciales y completa (AC-006), excedente → 409, C1 a C3 y C5 (venta en negativo resuelta por la recepción), idempotencia (200/200 al recibir, 201/201 en la directa, con `Idempotent-Replayed`), directa con un solo evento, factura repetida, contado y crédito con vencimiento y los filtros `overdue`/`due_soon`, variante desactivada después de autorizar, `creditDays` sin `paymentTerms` o con `cash` → 400, proveedor inactivo |
| `purchases-concurrency.e2e-spec.ts` | 10 repeticiones de dos recepciones que exceden lo pedido y de recepción contra cancelación; dos facturas iguales simultáneas; misma clave en paralelo al recibir y en la directa (una repetición); dos altas simultáneas con folios consecutivos |
| `purchases-permissions.e2e-spec.ts` | 401 en las 15 rutas; Cajero 403 en todo; Almacenista 403 en autorizar, cerrar, cancelar y proveedores y 200/201 en lo suyo; rol sin `inventory.read_costs` → 403 al crear y en la directa, 400 con `unitCost` al recibir y respuestas sin claves de costo |
| `purchases-tenancy.e2e-spec.ts` | Aislamiento: 404 en proveedores y órdenes de otra organización, 400 con ids ajenos en cuerpos, listados y kardex sin datos ajenos |
| `purchases-seed.e2e-spec.ts` | Proveedor de ejemplo y orden de `demo-b` en una organización `qa-<sufijo>`: dos corridas sin cambiar conteos ni `max(updated_at)`, orden `partially_received` 2 de 4 con tres eventos en orden y sus actores, `DEMOB-PIN-BL` en 8 a 310.0000, sin auditoría y conciliación vacía |
| `throttle.e2e-spec.ts` | 429 con `Retry-After` en login y refresh |
| `refresh-token-store.e2e-spec.ts` | Almacén de refresh sobre PostgreSQL (uso único, revocación) |
| `health.e2e-spec.ts` | Health check |

Después de `npm run test:e2e`, la base de desarrollo `cobros` no debe tener filas nuevas: se puede comprobar
contando `inventory_movements`, `stock_adjustments`, `sales`, `cash_sessions` y `purchase_orders` antes y después.

## Seed en desarrollo

`npm run db:seed` siembra la base de desarrollo (`cobros`) con la organización `demo`, el usuario `admin`, las
unidades de medida, un catálogo de ejemplo, sus existencias iniciales y un proveedor de ejemplo. Necesita `SEED_ADMIN_PIN` en `.env`.
Detalle en `../04-database/README.md`.

## Conciliación del inventario

```bash
npm run inventory:reconcile   # sobre la base de DATABASE_URL; 0 diferencias → código 0
DATABASE_URL=<url de cobros_test> npm run inventory:reconcile
```

Solo lee. Imprime el número de diferencias entre el libro de movimientos y los saldos (y las transferencias) y
las primeras 20; sale con 1 si hay diferencias o no hay conexión. `DATABASE_URL` de la línea de comandos gana a la
de `.env`.

## Prueba en vivo del inventario

Contra la base `cobros` con la API de la rama en otro puerto, sin detener la del 3000:

1. `npm run db:seed` (permisos, matriz y existencias de `demo`) y `npm run db:seed:qa` (usuarios QA y
   existencias de ejemplo de `demo-b`; sin este paso el `principal` de `demo-b` no tiene existencias).
2. `npm run build && PORT=3100 node dist/main.js` en segundo plano.
3. Con `qa-cajero`, `qa-almacen` y `qa-admin` de `demo-b` (tokens en variables, nunca impresos): 401 sin token;
   el cajero ve existencias sin costos y recibe 403 al crear documentos; ajuste de corrección aplicado y
   repetido con la misma clave (`Idempotent-Replayed: true`); conteo con diferencia −1; transferencia de 3 a
   `qa-tr` (se crea o reutiliza) con recepción de 2 y faltante 1; dos salidas de 4 en paralelo sobre una
   existencia de 5 (un 200 y un 409 con `available: "1"`); desactivar `principal` (409
   `warehouse_is_default`) y `qa-tr` con existencia (409 `warehouse_has_stock`); cambiar la unidad de un producto
   con movimientos (409 `unit_change_blocked`); existencias de una variante de `demo` con el token de `demo-b`
   (404).
4. `npm run inventory:reconcile` → 0 diferencias, y detener la API del 3100.

Los ejemplos con curl están en `../03-api/inventario.md`.

## Prueba en vivo de ventas y caja

Misma preparación que la del inventario (`db:seed`, `db:seed:qa` y la API de la rama en el 3100). El seed deja en
`demo-b` las formas de pago, la caja `caja-1` de `principal`, los datos del ticket y `allow_negative_stock`
encendido; `DEMOB-MAN-01` no tiene existencia sembrada.

1. Antes de empezar, con `qa-admin`, cerrar las sesiones de `demo-b` que hayan quedado abiertas
   (`GET /cash-sessions?status=open` y `POST /cash-sessions/:id/close` con `countedCash` igual al esperado y un
   `reason`).
2. Con `qa-cajero`, `qa-gerente` y `qa-admin` (tokens y PIN en variables, nunca impresos):
   - 401 sin token en `/sales`, `/cash-registers`, `/cash-sessions/current` y `/payment-methods`;
   - abrir `caja-1` con fondo `500.00` y repetir con la misma clave (`Idempotent-Replayed: true`);
   - venta de 1 `DEMOB-SEM-1K` + 0.500 `DEMOB-CLA-KG` (total `152.00`) con tarjeta y efectivo; repetirla con la
     misma clave y cuerpo (misma venta, la existencia baja una sola vez) y con otro cuerpo (409
     `idempotency_key_reused`);
   - venta de `DEMOB-MAN-01`: la cotización y el detalle traen `stockWarning: true`, el saldo queda negativo y
     aparece en `GET /inventory/stock?negative=true` con `isNegative`;
   - descuento global del 15 %: sin supervisor 403 `discount_authorization_required`; con `qa-gerente` 201 y una
     fila `sales.discount_authorized` en la auditoría;
   - cancelación: el cajero sin supervisor recibe 403 `cancel_authorization_required`; con `qa-gerente` la venta
     queda `cancelled`, la tarjeta `voided` y la existencia regresa; repetir con la misma clave da
     `Idempotent-Replayed: true` y con otra clave 409 `sale_already_cancelled`;
   - entrada y retiro de efectivo, y un retiro mayor que el esperado (409 `insufficient_cash`);
   - cierre con diferencia y corte (`GET /cash-sessions/:id/report`);
   - con el token de `demo-b`, recursos de `demo` → 404.
   - costo de lo vendido sin existencia: con `qa-cajero`, vender `DEMOB-MAN-01` en negativo; con `qa-almacen`, un
     ajuste `correction` de entrada con costo que cubra el negativo; el kardex muestra las ventas con
     `costResolution.status: resolved` y el ajuste como fuente, y `GET /sales/:id` trae `unitCost` resuelto;
   - reembolsos: venta con transferencia, `qa-gerente` la verifica y cancela la venta; `GET /refunds` la muestra;
     `qa-cajero` recibe 403 en `POST /refunds/:id/complete`; `qa-gerente` la completa con referencia (200), la
     repetición con la misma clave da `Idempotent-Replayed: true` y otra clave 409 `invalid_refund_state`.
3. Al terminar, aunque un paso falle, cerrar con `qa-admin` cualquier sesión abierta de `demo-b`.
4. `npm run inventory:reconcile` → 0 diferencias; revisar que el log de la API no tenga PIN, `Bearer `, la cookie
   de refresco ni referencias de pago completas, y detener la API del 3100.

Cada corrida deja ventas y movimientos nuevos en `demo-b` (folios `MATRIZ-…`) y baja la existencia de
`DEMOB-MAN-01`. La integración de la app (`integration_test/pos_test.dart`) se corre contra la misma API; los
comandos están en el `README.md` de `cobros_front`.

## Prueba en vivo de compras

Misma preparación (`db:seed`, `db:seed:qa` y la API de la rama en el 3100). `db:seed:qa` deja en `demo-b` el
proveedor "Mayorista del Norte" (RFC `FMN020202CD2`, 30 días) y la orden de ejemplo `OC-MATRIZ-000001`
(`partially_received`, 2 de 4 `DEMOB-PIN-BL`). La prueba usa `DEMOB-PIN-HU` para la orden y `DEMOB-MAN-01` para la
directa, y no toca `DEMOB-PIN-BL`, `DEMOB-SEM-1K` ni `DEMOB-CLA-KG` (las usan las integraciones). Lee la existencia y
el promedio antes y calcula lo esperado, sin suponer el estado previo.

1. Login de `qa-admin`, `qa-gerente`, `qa-cajero` y `qa-almacen` (PIN leídos de `.env` a un archivo temporal; tokens
   en archivos `0600` que curl lee con `-H @archivo`, nunca impresos).
2. `qa-gerente` da de alta un proveedor con un RFC derivado del timestamp de la corrida (así no choca con
   `supplier_rfc_taken` en corridas repetidas) y lo recibe en mayúsculas.
3. `qa-almacen` crea un borrador de 10 `DEMOB-PIN-HU` a 100.0000 `IVA_16` con 10 % de descuento: `inventoryUnitCost`
   90.0000 y total 1044.00.
4. `qa-almacen` recibe 403 al autorizar; `qa-gerente` autoriza con la versión del detalle (200).
5. `qa-almacen` recibe 4: la orden queda `partially_received`; repetir con la misma clave da 200 con
   `Idempotent-Replayed: true`, la misma recepción y los mismos movimientos. Recibe los 6 restantes: `received`.
6. `GET /inventory/stock`: existencia +10 y el promedio esperado (90.0000 si la existencia previa era ≤ 0). El
   kardex muestra dos `purchase_receipt` de la orden a 90.0000 (sin IVA) con el folio `RC-` y su orden.
7. `qa-almacen` hace una recepción directa de 2 `DEMOB-MAN-01` con la factura `F-LIVE-<timestamp>` a crédito: 201,
   `origin: direct`, `received`, sin `authorizedBy`, folios `OC-` y `RC-`, un solo evento `null → received`, y
   aparece en `GET /purchase-orders?origin=direct`.
8. `qa-cajero` recibe 403 en `GET /suppliers`, `GET /purchase-orders` y `POST /purchase-orders/direct`; sin token,
   401 en `/suppliers` y `/purchase-orders`.
9. `npm run inventory:reconcile` → 0 diferencias. El log de la API no debe tener los PIN, la cookie `cobros_rt`,
   JWT (`eyJ`) ni `Bearer ` seguido de un token. Los 401 registran la cabecera de respuesta
   `www-authenticate: Bearer realm="api"`, que es el desafío y no un token. Detener la API del 3100.

Cada corrida deja un proveedor, dos órdenes y tres recepciones en `demo-b`, y sube la existencia de `DEMOB-PIN-HU`
(10) y `DEMOB-MAN-01` (2). Los ejemplos con curl están en `../03-api/compras.md`; los casos de borde (versión vieja,
más de lo pendiente, factura repetida, cierre, aislamiento) los cubren las e2e de compras.

### Integración de compras en la app

`cobros_front/integration_test/purchases_test.dart` corre en Linux contra la misma API en el 3100 con `demo-b`:
`qa-almacen` crea una orden de 1 `DEMOB-PIN-BL` a 310.0000 con el proveedor "Mayorista del Norte" en `principal`,
`qa-gerente` la autoriza y `qa-almacen` la recibe completa; la existencia sube 1 y el kardex muestra arriba
"Recepción de compra" con `RC-… (OC-…)`. Necesita los dos seeds y cuatro `--dart-define` además de
`config/dev.json`:

| `--dart-define` | Valor |
| --- | --- |
| `API_BASE_URL` | `http://127.0.0.1:3100` (nunca el de `config/dev.json`) |
| `ORGANIZATION_CODE` | `demo-b` |
| `E2E_WAREHOUSE_PIN` | `QA_WAREHOUSE_PIN` de `.env` (PIN de `qa-almacen`) |
| `E2E_MANAGER_PIN` | `QA_GERENTE_PIN` de `.env` (PIN de `qa-gerente`) |

`E2E_WAREHOUSE_USERNAME` y `E2E_MANAGER_USERNAME` son opcionales (por defecto `qa-almacen` y `qa-gerente`). Desde
`cobros_front`:

```bash
QA_WAREHOUSE_PIN=$(grep '^QA_WAREHOUSE_PIN=' ../cobros_api/.env | cut -d= -f2)
QA_GERENTE_PIN=$(grep '^QA_GERENTE_PIN=' ../cobros_api/.env | cut -d= -f2)
DISPLAY=:1 flutter test integration_test/purchases_test.dart -d linux \
  --dart-define-from-file=config/dev.json \
  --dart-define=API_BASE_URL=http://127.0.0.1:3100 \
  --dart-define=ORGANIZATION_CODE=demo-b \
  --dart-define=E2E_WAREHOUSE_PIN=$QA_WAREHOUSE_PIN --dart-define=E2E_MANAGER_PIN=$QA_GERENTE_PIN
```

Para que los PIN no queden en la línea de comandos, se pueden poner en un JSON temporal con permisos `0600`
(`{"E2E_WAREHOUSE_PIN": "…", "E2E_MANAGER_PIN": "…"}`) y pasarlo con un segundo `--dart-define-from-file`. Cada
corrida sube 1 la existencia de `DEMOB-PIN-BL` en `principal` sin cambiar su promedio. El resto de las
integraciones (`auth_login_test`, `catalog_test`, `inventory_test`, `pos_test`) y su equivalente en Windows están
en el `README.md` de `cobros_front`.

## Credenciales de prueba

Las pruebas manuales, las pruebas en vivo con curl y la integración de Flutter usan usuarios de prueba de la
organización **`demo-b`**, nunca `admin` de `demo`.

| Usuario | Rol | Empleado | PIN (variable de `.env`) |
| --- | --- | --- | --- |
| `qa-admin` | Administrador (`admin`) | `QA-ADM` | `QA_ADMIN_PIN` |
| `qa-cajero` | Cajero (`cashier`) | `QA-CAJ` | `QA_CASHIER_PIN` |
| `qa-gerente` | Gerente (`manager`) | `QA-GER` | `QA_GERENTE_PIN` |
| `qa-almacen` | Almacenista (`warehouse_keeper`) | `QA-ALM` | `QA_WAREHOUSE_PIN` |

```bash
npm run db:seed:qa
```

- `db:seed:qa` (`jiti prisma/seed-qa.ts`) lee `DATABASE_URL`, `SEED_ADMIN_PIN` y las cuatro `QA_*_PIN` de `.env`
  (cada PIN debe cumplir la política) y **no corre con `NODE_ENV=production`**.
- En una transacción asegura los permisos, la organización `demo-b` (con su admin, roles y unidades), su
  catálogo, sus existencias de ejemplo (en `principal`, por movimientos; una segunda corrida no las duplica) y su
  ejemplo del POS (formas de pago, `caja-1`, datos del ticket y `allow_negative_stock`), luego los cuatro usuarios
  con `mustChangePin = false` y al final el proveedor y la orden de compra de ejemplo (ver
  `../04-database/README.md`, "Seed"):
  - si no existe, lo crea con el PIN de su variable;
  - si existe y no entra con ese PIN, o está bloqueado, inactivo, con intentos fallidos o con cambio de PIN
    pendiente, lo restablece (cambia el hash y suma 1 a `session_version` solo si el PIN no coincidía);
  - si está bien, no cambia nada.
- Es idempotente e imprime qué creó o restableció, nunca los PIN. Nunca toca la organización `demo`: si se le
  pide, falla.
- `.env.example` trae `QA_ADMIN_PIN=482916`, `QA_CASHIER_PIN=593027`, `QA_GERENTE_PIN=715283` y
  `QA_WAREHOUSE_PIN=604138`, solo para desarrollo. El `.env` local debe usar valores propios. `qa-gerente` es el
  supervisor de las pruebas en vivo (descuentos sobre el límite y cancelaciones del cajero).
- Se corre solo contra la base de desarrollo local (`cobros` del contenedor en `127.0.0.1:5433`). La e2e usa
  `cobros_test` por su cuenta. La guardia solo mira `NODE_ENV`: contra cualquier otra base (por ejemplo, con
  un `.env` copiado sin `NODE_ENV=production`) crearía `demo-b`, su catálogo y los cuatro usuarios con los PIN
  conocidos de `.env.example`. Revisa `DATABASE_URL` antes de correrlo.

Ejemplo de login:

```bash
curl -s http://localhost:3000/api/v1/auth/login -H 'Content-Type: application/json' \
  -d "{\"organizationCode\":\"demo-b\",\"username\":\"qa-admin\",\"pin\":\"$QA_ADMIN_PIN\"}"
```
